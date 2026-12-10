"""Investigation cannot expand identity, cite invented evidence, or mutate memories."""

import json
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from evolve_runtime.auth import Principal
from evolve_runtime.investigator import collect_evidence, investigate, submit_correction
from evolve_runtime.management import (
    AskEvolve,
    Correction,
    ManagementGateway,
    install_management_routes,
)
from evolve_runtime.manual import content_revision
from fastapi import FastAPI
from fastapi.testclient import TestClient

pytestmark = pytest.mark.unit


def memory(user="alice", **metadata):
    from datetime import UTC, datetime

    from altk_evolve.schema.core import RecordedEntity

    return RecordedEntity(
        id="m1",
        type="fact",
        content="Prefers tea",
        created_at=datetime.now(UTC),
        metadata={"user_id": user, "agent_id": "app", **metadata},
    )


@pytest.fixture
def env():
    client = Mock()
    client.backend.scan_entities.return_value = [memory()]
    scope = SimpleNamespace(namespace_id="n", application_id="app", subject_id="alice")

    class Pool:
        @asynccontextmanager
        async def borrow(self):
            yield client

    learning = SimpleNamespace(
        scope=lambda principal: scope,
        pool=Pool(),
        evidence=None,
        history_mode="external",
    )
    gateway = ManagementGateway(learning)
    principal = Principal("alice", frozenset({"evolve:read", "evolve:write"}))
    return gateway, client, principal, scope


def answer():
    return {
        "status": "finding",
        "summary": "A preference is recorded",
        "findings": [{"claim": "Prefers tea", "evidence_ids": ["memory:m1"]}],
        "memory_assessments": [],
        "hypotheses": [],
        "proposed_actions": [],
        "clarifying_question": None,
        "limitations": [],
    }


def test_real_provider_configuration_and_hooks_used_without_mutation(env, monkeypatch):
    gateway, client, principal, _ = env
    from altk_evolve.config.llm import llm_settings

    monkeypatch.setattr(llm_settings, "guidelines_model", "configured-model")
    monkeypatch.setattr(llm_settings, "custom_llm_provider", "configured-provider")
    hook = Mock(side_effect=lambda messages, **kwargs: messages)
    completion = Mock(
        return_value=SimpleNamespace(
            choices=[
                SimpleNamespace(message=SimpleNamespace(content=json.dumps(answer())))
            ]
        )
    )
    monkeypatch.setattr("altk_evolve.hooks.manager.dispatch_llm_pre_call", hook)
    monkeypatch.setattr("altk_evolve.telemetry.model_completion", completion)
    result = investigate(
        gateway,
        client,
        principal,
        AskEvolve(question="What is known?", entity_ids=["m1"]),
    )
    assert result["evidence"][0]["data"]["content"] == "Prefers tea"
    assert completion.call_args.kwargs["model"] == "configured-model"
    assert completion.call_args.kwargs["custom_llm_provider"] == "configured-provider"
    assert completion.call_args.kwargs["num_retries"] == 0
    assert hook.call_args.kwargs["purpose"] == "memory_investigation"
    client.update_entities.assert_not_called()
    client.record_access.assert_not_called()
    client.backend.prepare_updates.assert_not_called()


def test_foreign_memory_rejected_before_model_or_source_read(env):
    gateway, client, principal, _ = env
    client.backend.scan_entities.return_value = [memory("bob")]
    with pytest.raises(Exception) as caught:
        collect_evidence(
            gateway, client, principal, AskEvolve(question="Read", entity_ids=["m1"])
        )
    assert caught.value.status_code == 404


@pytest.mark.parametrize(
    "question,summary",
    [
        ("What supports this preference?", 'You said, "I prefer tea".'),
        (
            "Did this preference cause the answer?",
            (
                "The source supports your tea preference, but I cannot tell whether it "
                "affected the answer because that conversation is not available here."
            ),
        ),
    ],
)
def test_question_first_generation_preserves_answer_and_audit_limits(
    env, monkeypatch, question, summary
):
    gateway, client, principal, _ = env
    from evolve_runtime.investigation_contract import SYSTEM

    records = [
        {"id": "memory:m1", "kind": "memory", "data": {"content": "Prefers tea"}},
        {"id": "source:m1:0", "kind": "source", "data": {"quote": "I prefer tea"}},
    ]
    limitations = ["No conversation output was inspected."]
    response = answer()
    response["summary"] = summary
    response["findings"] = [
        {"claim": 'The source says "I prefer tea".', "evidence_ids": ["source:m1:0"]}
    ]
    monkeypatch.setattr(
        "evolve_runtime.investigator.collect_evidence",
        lambda *args: (records, limitations),
    )
    monkeypatch.setattr(
        "altk_evolve.hooks.manager.dispatch_llm_pre_call",
        lambda messages, **kw: messages,
    )
    completion = Mock(
        return_value=SimpleNamespace(
            choices=[
                SimpleNamespace(message=SimpleNamespace(content=json.dumps(response)))
            ]
        )
    )
    monkeypatch.setattr("altk_evolve.telemetry.model_completion", completion)

    result = investigate(
        gateway, client, principal, AskEvolve(question=question, entity_ids=["m1"])
    )

    completion.assert_called_once()
    messages = completion.call_args.kwargs["messages"]
    assert messages[0] == {"role": "system", "content": SYSTEM}
    assert "The summary is the answer" in messages[0]["content"]
    assert json.loads(messages[1]["content"]) == {
        "question": question,
        "records": records,
        "coverage_limitations": limitations,
    }
    # The one generation supplies the prose and citations. Auditing coverage
    # must not append boilerplate to it or manufacture an action/hypothesis.
    assert result["answer"] == {**response, "limitations": limitations}
    assert result["evidence"] == records


def test_invented_citations_and_provider_errors_fail_closed(env, monkeypatch):
    gateway, client, principal, _ = env
    bad = answer()
    bad["findings"][0]["evidence_ids"] = ["foreign"]
    monkeypatch.setattr(
        "altk_evolve.hooks.manager.dispatch_llm_pre_call",
        lambda messages, **kw: messages,
    )
    monkeypatch.setattr(
        "altk_evolve.telemetry.model_completion",
        lambda **kw: SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=json.dumps(bad)))]
        ),
    )
    with pytest.raises(Exception) as caught:
        investigate(
            gateway, client, principal, AskEvolve(question="Read", entity_ids=["m1"])
        )
    assert caught.value.status_code == 502
    assert "foreign" not in caught.value.detail


def test_http_rejects_browser_records_and_requires_read_permission(env):
    gateway, client, principal, _ = env
    app = FastAPI()
    current = [principal]
    install_management_routes(app, gateway, lambda: current[0])
    with TestClient(app) as http:
        assert (
            http.post(
                "/api/evolve/actions/ask_evolve",
                json={"question": "Read", "records": []},
            ).status_code
            == 422
        )
        current[0] = Principal("alice", frozenset({"evolve:write"}))
        assert (
            http.post(
                "/api/evolve/actions/ask_evolve", json={"question": "Read"}
            ).status_code
            == 403
        )
    client.backend.scan_entities.assert_not_called()


def managed_correction(env):
    gateway, client, _, scope = env
    entity = memory(
        owner_id="alice", learning={"verification": "verified", "job_id": "j"}
    )
    client.backend.scan_entities.return_value = [entity]
    gateway.learning.history_mode = "managed"
    gateway.learning.history = Mock()
    gateway.learning.evidence = Mock()
    gateway.learning.settings = SimpleNamespace(allowed_profiles=["configured-profile"])
    gateway.learning.project = lambda result: result
    gateway.learning.history.save.return_value = {
        "job_id": "real-job",
        "status": "queued",
    }
    body = Correction(
        request_id="stable-request",
        entity_id="m1",
        expected_revision=content_revision(entity),
        clarification="I prefer coffee now",
    )
    return gateway, client, scope, entity, body


def test_correction_archives_source_in_real_scoped_learning_pipeline(env):
    gateway, client, scope, entity, body = managed_correction(env)
    result = submit_correction(gateway, client, scope, body)
    call = gateway.learning.history.save.call_args
    assert call.args[0] is scope
    submission = call.args[1]
    assert submission.trajectory.messages == [
        {"role": "user", "content": body.clarification}
    ]
    assert entity.content in submission.trajectory.context_messages[0]["content"]
    assert submission.processing_profile.id == "configured-profile"
    assert call.kwargs == {"client": client}
    assert result["job"] == {"job_id": "real-job", "status": "queued"}
    gateway.learning.evidence._entity.assert_called_once_with(scope, "m1", client)
    client.backend.prepare_updates.assert_not_called()
    submit_correction(gateway, client, scope, body)
    assert gateway.learning.history.save.call_args.args[1] == submission


def test_correction_stale_revision_never_enqueues(env):
    gateway, client, scope, _, body = managed_correction(env)
    body.expected_revision = "stale"
    with pytest.raises(Exception) as caught:
        submit_correction(gateway, client, scope, body)
    assert caught.value.status_code == 409
    gateway.learning.history.save.assert_not_called()


def test_correction_foreign_and_manual_targets_never_enqueue(env):
    gateway, client, scope, _, body = managed_correction(env)
    for entity, status in [(memory("bob"), 404), (memory(), 409)]:
        client.backend.scan_entities.return_value = [entity]
        body.expected_revision = content_revision(entity)
        with pytest.raises(Exception) as caught:
            submit_correction(gateway, client, scope, body)
        assert caught.value.status_code == status
    gateway.learning.history.save.assert_not_called()


def test_selected_conversation_uses_authenticated_scope_and_bounds_history(env):
    gateway, client, principal, scope = env
    gateway.learning.history_mode = "managed"
    gateway.learning.history = Mock()
    gateway.learning.history.get.return_value = [
        {"events": [{"message": {"role": "assistant", "content": "x" * 9000}}]}
    ] * 6
    records, limitations = collect_evidence(
        gateway,
        client,
        principal,
        AskEvolve(
            question="Why this response?",
            entity_ids=["m1"],
            conversation_id="conversation-a",
        ),
    )
    gateway.learning.history.get.assert_called_once_with(
        scope, conversation_id="conversation-a"
    )
    interactions = [r for r in records if r["kind"] == "interaction"]
    assert len(interactions) == 4
    assert all(r["data"]["truncated"] for r in interactions)
    assert not any("No conversation output" in text for text in limitations)


def test_correction_requires_inaccuracy_with_external_evidence():
    from evolve_runtime.investigation_contract import validate_answer

    value = answer()
    value["memory_assessments"] = [
        {
            "memory_id": "memory:m1",
            "assessment": "inaccurate",
            "reason": "User dislikes answer",
            "evidence_ids": ["memory:m1"],
        }
    ]
    with pytest.raises(ValueError, match="beyond stored memories"):
        validate_answer(
            value, {"records": [{"id": "memory:m1", "kind": "memory"}]}, {"memory:m1"}
        )


def test_explicit_assessment_memory_reference_is_canonicalized(env, monkeypatch):
    gateway, client, principal, _ = env
    response = answer()
    response["memory_assessments"] = [
        {
            "memory_id": "memory:m1",
            "assessment": "valid",
            "reason": "Source confirms preference",
            "evidence_ids": ["source:m1:0"],
        }
    ]
    records = [
        {"id": "memory:m1", "kind": "memory", "data": {"content": "Prefers tea"}},
        {"id": "source:m1:0", "kind": "source", "data": {"quote": "I prefer tea"}},
    ]
    monkeypatch.setattr(
        "evolve_runtime.investigator.collect_evidence", lambda *args: (records, [])
    )
    monkeypatch.setattr(
        "altk_evolve.hooks.manager.dispatch_llm_pre_call",
        lambda messages, **kw: messages,
    )
    completion = Mock(
        return_value=SimpleNamespace(
            choices=[
                SimpleNamespace(message=SimpleNamespace(content=json.dumps(response)))
            ]
        )
    )
    monkeypatch.setattr("altk_evolve.telemetry.model_completion", completion)
    result = investigate(
        gateway, client, principal, AskEvolve(question="Evidence?", entity_ids=["m1"])
    )
    assert result["answer"]["memory_assessments"][0]["evidence_ids"] == [
        "memory:m1",
        "source:m1:0",
    ]
    assert completion.call_count == 1


@pytest.mark.parametrize(
    "memory_id,evidence_ids,assessment",
    [
        ("unknown", ["memory:m1"], "valid"),
        ("memory:m1", ["unknown-source"], "valid"),
        ("memory:m1", [], "inaccurate"),
    ],
)
def test_citation_canonicalization_never_repairs_missing_or_unknown_support(
    memory_id, evidence_ids, assessment
):
    from evolve_runtime.investigation_contract import (
        canonicalize_assessment_references,
        validate_answer,
    )

    response = answer()
    response["memory_assessments"] = [
        {
            "memory_id": memory_id,
            "assessment": assessment,
            "reason": "Assessment",
            "evidence_ids": evidence_ids,
        }
    ]
    records = [{"id": "memory:m1", "kind": "memory", "data": {}}]
    canonicalize_assessment_references(response, records)
    with pytest.raises(ValueError):
        validate_answer(response, {"records": records}, {"memory:m1"})
