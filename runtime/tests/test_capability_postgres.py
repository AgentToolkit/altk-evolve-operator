"""Real hosted mode matrix: native processing, evidence publication and withdrawal."""

import json
import os
import time
import uuid

import pytest
from fastapi.testclient import TestClient
from test_learning_api import headers, rpc, submission
from test_learning_postgres import Echo

pytestmark = pytest.mark.integration


@pytest.mark.parametrize("auth_mode", ["Local", "OIDC"])
@pytest.mark.parametrize("history_mode", ["managed", "external"])
def test_native_modes_publish_inspect_edit_and_withdraw(
    monkeypatch, auth_mode, history_mode
):
    dsn = os.environ.get("EVOLVE_LEARNING_TEST_DSN")
    if not dsn:
        pytest.skip("requires disposable PostgreSQL")
    import numpy as np
    import psycopg
    import test_auth
    from altk_evolve.config.evolve import EvolveConfig
    from altk_evolve.config.postgres import PostgresDBSettings
    from altk_evolve.learning.evidence import (
        SourceEvent,
        SourceRegistry,
        SourceSnapshot,
    )
    from altk_evolve.learning.verification import EvidenceQuote, SupportDecision
    from altk_evolve.processing import ProcessingManager, ProcessorRegistry
    from evolve_runtime import application
    from evolve_runtime.learning import LearningSettings
    from evolve_runtime.manual import content_revision
    from psycopg import sql
    from psycopg.conninfo import conninfo_to_dict, make_conninfo

    database = "capability_" + uuid.uuid4().hex
    with psycopg.connect(dsn, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
    target = make_conninfo(dsn, dbname=database)
    clients = []
    test_auth.AuthTests.setUpClass()
    auth = test_auth.AuthTests()
    auth.setUp()

    class Embeddings:
        def get_sentence_embedding_dimension(self):
            return 3

        def encode(self, text):
            return np.array([1.0, 0.0, 0.0])

    monkeypatch.setattr(
        "altk_evolve.backend.postgres.get_embedding_model", lambda _: Embeddings()
    )
    original = application.build_postgres_client

    def factory(config):
        client = original(config)
        registry = ProcessorRegistry.discover()
        registry.register(Echo)
        client._processing = ProcessingManager(
            registry=registry, repository=client.backend.profile_repository()
        )
        clients.append(client)
        return client

    monkeypatch.setattr(application, "build_postgres_client", factory)

    def assess(self, *, claim, entity_type, snapshot):
        event = snapshot.events[0]
        return SupportDecision(
            supported=claim == event.message["content"],
            classification="direct",
            quotes=[EvidenceQuote(event_id=event.id, quote=event.message["content"])],
        )

    monkeypatch.setattr(
        "altk_evolve.learning.verification.ModelSupportJudge.assess", assess
    )
    snapshot = SourceSnapshot(
        status="available",
        source_id="fixture",
        conversation_id="conversation",
        revision="1",
        events=[
            SourceEvent(
                id="event-1",
                message={"role": "user", "content": "derived test preference"},
            )
        ],
    )

    class Source:
        def fetch(self, scope, reference):
            assert scope.subject_id == "alice" and scope.application_id == "app"
            return snapshot.model_copy(
                update={"conversation_id": reference.conversation_id}
            )

    registry = SourceRegistry()
    registry.register("fixture", Source())
    config = EvolveConfig(
        _env_file=None,
        backend="postgres",
        settings=PostgresDBSettings(_env_file=None, **conninfo_to_dict(target)),
        retention_scheduler_enabled=True,
        retention_poll_seconds=1,
    )
    try:
        seed = factory(config)
        seed.ensure_namespace("n")
        seed.processing.put(
            "allowed",
            {"processors": [{"id": "facts", "plugin": Echo.id, "config": {}}]},
            expected_revision=0,
        )
        app = application.create_application(
            config=config,
            namespace="n",
            issuer="https://issuer.example",
            audiences=["evolve"],
            instance_id="tenant-a",
            auth_mode=auth_mode,
            local_user_id="alice" if auth_mode == "Local" else None,
            verifier=auth.verifier if auth_mode == "OIDC" else None,
            application_id="app",
            history_mode=history_mode,
            learning_settings=LearningSettings(
                enabled=True, allowed_profiles=["allowed"], poll_seconds=0.1
            ),
            source_registry=registry,
        )
        hdr = {} if auth_mode == "Local" else headers(auth)
        with TestClient(app) as http:
            count = len(clients)
            tools = {tool["name"] for tool in rpc(http, hdr, "tools/list")["tools"]}
            selected = (
                "save_trajectory"
                if history_mode == "managed"
                else "learn_from_trajectory"
            )
            forbidden = (
                "learn_from_trajectory"
                if history_mode == "managed"
                else "save_trajectory"
            )
            assert selected in tools and forbidden not in tools
            body = submission()
            body["trajectory"]["messages"][0]["content"] = "derived test preference"
            body["evidence"]["content_digest"] = snapshot.content_digest
            path = (
                "/api/evolve/history/trajectories"
                if history_mode == "managed"
                else "/api/evolve/learning-jobs"
            )
            if history_mode == "managed":
                body = {
                    "conversation_id": "conversation",
                    "request_id": "request-1",
                    "messages": body["trajectory"]["messages"],
                    "event_ids": ["event-1"],
                }
            mcp_result = rpc(
                http,
                hdr,
                "tools/call",
                {
                    "name": selected,
                    "arguments": body
                    if history_mode == "managed"
                    else {"submission": body},
                },
            )
            assert not mcp_result.get("isError"), mcp_result
            mcp_receipt = json.loads(mcp_result["content"][0]["text"])
            result = http.post(path, headers=hdr, json=body)
            assert result.status_code == 202, result.text
            receipt = result.json()
            assert (
                receipt["job_id"] == mcp_receipt["job_id"] and receipt["deduplicated"]
            )
            deadline = time.monotonic() + 10
            while time.monotonic() < deadline:
                job = http.get(receipt["status_url"], headers=hdr).json()
                if job["status"] == "succeeded":
                    break
                time.sleep(0.05)
            assert job["status"] == "succeeded", job
            entity_id = job["result_refs"][0]["entity_id"]

            def action(name, body):
                return http.post("/api/evolve/actions/" + name, headers=hdr, json=body)

            verification = action("verify_memory", {"entity_id": entity_id})
            assert verification.status_code == 200, verification.text
            assert verification.json()["verification"] == "verified"
            evidence = action(
                "inspect_memory_evidence", {"entity_id": entity_id}
            ).json()
            assert evidence["quotes"][0]["quote"] == "derived test preference"
            visible = action("list_memories", {}).json()
            assert visible["items"][0]["id"] == entity_id
            recalled = rpc(
                http,
                hdr,
                "tools/call",
                {
                    "name": "retrieve_user_facts",
                    "arguments": {"query": "preference", "limit": 5},
                },
            )
            assert not recalled.get("isError"), recalled
            assert entity_id in str(recalled)
            fact_payload = json.loads(recalled["content"][0]["text"])
            assert fact_payload["entity_revisions"][entity_id] == content_revision(
                seed.get_entity_by_id("n", entity_id)
            )
            guidelines = action("retrieve_guidelines", {"query": "preference"})
            assert guidelines.status_code == 200, guidelines.text
            attribution = {
                "entity_ids": [entity_id],
                "entity_revisions": {
                    entity_id: content_revision(seed.get_entity_by_id("n", entity_id))
                },
                "event_id": "usage-1",
                "conversation_id": "agent-conversation",
                "turn_id": "turn-2",
            }
            first = action("record_memory_attribution", attribution)
            assert first.status_code == 200, first.text
            assert (
                action("record_memory_attribution", attribution).json() == first.json()
            )
            assert (
                action("list_memory_attribution", {}).json()["items"][0]["event"]
                == "supplied_to_model"
            )
            if auth_mode == "OIDC":
                assert (
                    http.post(
                        "/api/evolve/actions/inspect_memory_evidence",
                        headers=headers(auth, "bob"),
                        json={"entity_id": entity_id},
                    ).status_code
                    == 404
                )
            else:
                assert (
                    http.get(
                        "/api/evolve/capabilities", headers=headers(auth)
                    ).status_code
                    == 400
                )
            admin_hdr = (
                {}
                if auth_mode == "Local"
                else headers(auth, "admin", "evolve:read evolve:write evolve:admin")
            )

            def admin_action(name, body):
                response = http.post(
                    "/api/evolve/actions/" + name, headers=admin_hdr, json=body
                )
                assert response.status_code == 200, response.text
                return response.json()

            inventory = admin_action("admin_list_memories", {"owner": "alice"})
            assert inventory["total"] == 1 and inventory["items"][0]["owner"] == "alice"
            assert "derived test preference" not in str(inventory)
            assert "content" not in inventory["items"][0]
            if auth_mode == "OIDC":
                assert action("admin_list_memories", {}).status_code == 403
                assert (
                    action(
                        "write_instance_memory_preferences",
                        {"enabled": False, "expected_revision": 0},
                    ).status_code
                    == 403
                )
            prefs = action(
                "write_memory_preferences", {"enabled": False, "expected_revision": 0}
            )
            assert prefs.status_code == 200 and not prefs.json()["effective_enabled"]
            disabled = rpc(
                http,
                hdr,
                "tools/call",
                {"name": "retrieve_user_facts", "arguments": {}},
            )
            assert json.loads(disabled["content"][0]["text"])["memory_disabled"] is True
            assert action("list_memories", {}).json()[
                "items"
            ]  # inspection remains available
            disabled_body = dict(body)
            if history_mode == "managed":
                disabled_body["request_id"] = "disabled-turn"
                disabled_body["event_ids"] = ["disabled-event"]
            else:
                disabled_body["submission_id"] = "disabled-turn"
                disabled_body["trajectory"] = {
                    **body["trajectory"],
                    "batch": {
                        **body["trajectory"]["batch"],
                        "batch_id": "disabled-event",
                    },
                }
            disabled_save = http.post(path, headers=hdr, json=disabled_body)
            if history_mode == "managed":
                assert disabled_save.status_code == 202, disabled_save.text
                assert disabled_save.json()["error_code"] == "memory_disabled"
                assert disabled_save.json()["status"] == "cancelled"
            else:
                assert disabled_save.status_code == 409, disabled_save.text
            assert (
                action(
                    "write_memory_preferences",
                    {"enabled": True, "expected_revision": 0},
                ).status_code
                == 409
            )
            assert (
                action(
                    "write_memory_preferences",
                    {"enabled": True, "expected_revision": 1},
                ).status_code
                == 200
            )
            admin_action(
                "write_retention_policy",
                {
                    "policy_id": "review-test",
                    "name": "Review",
                    "policy": {
                        "rules": [{"name": "age", "max_age_days": 0, "action": "flag"}]
                    },
                },
            )
            admin_action("mark_retention", {"policy_id": "review-test"})
            assert isinstance(
                admin_action("list_retention_candidates", {})["items"], list
            )
            admin_action("sweep_retention", {"policy_id": "review-test"})
            admin_action(
                "write_retention_policy",
                {
                    "policy_id": "review-test",
                    "name": "Review edited",
                    "enabled": False,
                    "policy": {"rules": []},
                },
            )
            assert any(
                not p["enabled"]
                for p in admin_action("list_retention_policies", {})["items"]
            )
            admin_action("delete_retention_policy", {"policy_id": "review-test"})
            evidence = action(
                "inspect_memory_evidence", {"entity_id": entity_id}
            ).json()
            edited = action(
                "edit_memory_content",
                {
                    "entity_id": entity_id,
                    "content": "unsupported different claim",
                    "expected_revision": evidence["revision"],
                },
            )
            assert edited.status_code == 200, edited.text
            assert action("list_memories", {}).json()["items"] == []
            assert (
                action("verify_memory", {"entity_id": entity_id}).json()["verification"]
                == "unsupported"
            )
            if history_mode == "managed":
                for operation, arguments in [
                    ("list_conversations", {}),
                    ("read_conversation", {"conversation_id": "conversation"}),
                ]:
                    history_result = rpc(
                        http,
                        hdr,
                        "tools/call",
                        {"name": operation, "arguments": arguments},
                    )
                    assert not history_result.get("isError"), history_result
                    assert json.loads(history_result["content"][0]["text"])["items"]
                assert (
                    action(
                        "read_conversation", {"conversation_id": "conversation"}
                    ).status_code
                    == 200
                )
                assert (
                    action(
                        "delete_conversation", {"conversation_id": "conversation"}
                    ).status_code
                    == 200
                )
                assert (
                    action(
                        "read_conversation", {"conversation_id": "conversation"}
                    ).status_code
                    == 404
                )
            else:
                assert (
                    action(
                        "read_conversation", {"conversation_id": "conversation"}
                    ).status_code
                    == 404
                )
            # A personal profile is actually executable, not a disconnected CRUD surface.
            profile = action(
                "write_processing_profile",
                {
                    "profile_id": "personal",
                    "definition": {
                        "processors": [
                            {"id": "facts", "plugin": "evolve.facts", "config": {}}
                        ]
                    },
                    "expected_revision": 0,
                },
            )
            assert profile.status_code == 200, profile.text
            assert profile.json()["ownership"] == "personal"
            profiles = action("list_processing_profiles", {}).json()["items"]
            assert {p["profile_id"] for p in profiles} == {"allowed", "personal"}
            if history_mode == "managed":
                personal = {
                    "conversation_id": "second",
                    "request_id": "personal-delivery",
                    "messages": [{"role": "assistant", "content": "second input"}],
                    "processing_profile": "personal",
                }
            else:
                personal = submission(identity="second")
                personal["processing_profile"] = {"id": "personal"}
                personal["trajectory"]["messages"] = [
                    {"role": "assistant", "content": "second input"}
                ]
            accepted = http.post(path, headers=hdr, json=personal)
            assert accepted.status_code == 202, accepted.text
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                personal_job = http.get(
                    accepted.json()["status_url"], headers=hdr
                ).json()
                if personal_job["status"] in {"succeeded", "failed"}:
                    break
                time.sleep(0.05)
            assert personal_job["status"] == "succeeded", personal_job
            # Explicit manual memories remain user assertions, without invented evidence.
            from altk_evolve.schema.core import Entity
            from evolve_runtime.host import PersonalMemoryClient

            PersonalMemoryClient(seed, "app").update_entities(
                "n",
                [
                    Entity(
                        type="fact",
                        content="manual original",
                        metadata={"user_id": "alice", "agent_id": "app"},
                    )
                ],
                enable_conflict_resolution=False,
            )
            manual_id = next(
                e.id for e in seed.scan_entities("n") if e.content == "manual original"
            )
            manual = action("inspect_memory_evidence", {"entity_id": manual_id}).json()
            assert manual["verification"] == "user_asserted" and not manual["quotes"]
            changed = action(
                "edit_memory_content",
                {
                    "entity_id": manual_id,
                    "content": "manual corrected",
                    "expected_revision": manual["revision"],
                },
            )
            assert changed.status_code == 200, changed.text
            assert changed.json()["verification"] == "user_asserted"
            admin_headers = (
                hdr
                if auth_mode == "Local"
                else headers(auth, permissions="evolve:read evolve:write evolve:admin")
            )

            def admin_action(name, body):
                return http.post(
                    "/api/evolve/actions/" + name, headers=admin_headers, json=body
                )

            assert (
                admin_action(
                    "set_legal_hold", {"entity_id": manual_id, "enabled": True}
                ).status_code
                == 200
            )
            assert action("delete_memory", {"entity_id": manual_id}).status_code == 409
            policy = admin_action(
                "write_retention_policy",
                {
                    "policy_id": "review",
                    "name": "Review",
                    "policy": {
                        "rules": [{"name": "old", "max_age_days": 0, "action": "flag"}]
                    },
                },
            )
            assert policy.status_code == 200, policy.text
            dryrun = admin_action(
                "run_retention", {"policy_id": "review", "dry_run": True}
            )
            assert dryrun.status_code == 200, dryrun.text
            assert "manual corrected" not in dryrun.text
            schedule = admin_action(
                "write_retention_schedule",
                {
                    "schedule_id": "daily",
                    "policy_id": "review",
                    "spec": {"schedule": "@daily", "suspend": True},
                },
            )
            assert schedule.status_code == 200, schedule.text
            assert (
                admin_action("list_retention_schedules", {}).json()["items"][0][
                    "definition"
                ]["agent_id"]
                == "app"
            )
            assert (
                admin_action(
                    "set_legal_hold", {"entity_id": manual_id, "enabled": False}
                ).status_code
                == 200
            )
            assert action("delete_memory", {"entity_id": manual_id}).status_code == 200
            # Both ordinary REST deletion and the MCP operation update publication receipts.
            if history_mode == "managed":
                deletion_input = {
                    "conversation_id": "delete-conversation",
                    "request_id": "delete-delivery",
                    "messages": [
                        {"role": "user", "content": "derived test preference"}
                    ],
                    "event_ids": ["event-1"],
                }
            else:
                deletion_input = submission(identity="delete-delivery")
                deletion_input["trajectory"]["messages"][0]["content"] = (
                    "derived test preference"
                )
                deletion_input["trajectory"]["batch"]["conversation_id"] = (
                    "delete-conversation"
                )
                deletion_input["evidence"].update(
                    conversation_id="delete-conversation",
                    event_ids=["event-1"],
                    content_digest=snapshot.content_digest,
                )
            deletion_job = http.post(path, headers=hdr, json=deletion_input)
            assert deletion_job.status_code == 202, deletion_job.text
            deletion_status = deletion_job.json()["status_url"]
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                state = http.get(deletion_status, headers=hdr).json()
                if state["status"] == "succeeded":
                    break
                time.sleep(0.05)
            deleted_id = state["result_refs"][0]["entity_id"]
            assert (
                action("verify_memory", {"entity_id": deleted_id}).json()[
                    "verification"
                ]
                == "verified"
            )
            if history_mode == "managed":
                assert (
                    http.delete(
                        "/api/evolve/memory/entities/" + deleted_id, headers=hdr
                    ).status_code
                    == 200
                )
            else:
                removed = rpc(
                    http,
                    hdr,
                    "tools/call",
                    {"name": "delete_memory", "arguments": {"entity_id": deleted_id}},
                )
                assert not removed.get("isError"), removed
            publication = http.get(deletion_status, headers=hdr).json()
            assert publication["result_states"][deleted_id] == "deleted"
            assert publication["result_status"] == "withdrawn"
            assert len(clients) == count
    finally:
        auth.doCleanups()
        for client in clients:
            client.backend.close()
        with psycopg.connect(dsn, autocommit=True) as admin:
            admin.execute(
                sql.SQL("DROP DATABASE {} WITH (FORCE)").format(
                    sql.Identifier(database)
                )
            )
