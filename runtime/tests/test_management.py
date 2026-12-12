"""Scoped operations use the same authorization and argument validation on both transports."""

from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest
from evolve_runtime.auth import Principal
from evolve_runtime.learning import (
    LearningGateway,
    LearningSettings,
    install_learning_routes,
)
from evolve_runtime.management import ManagementGateway, install_management_routes
from evolve_runtime.mcp import build_mcp
from fastapi import FastAPI
from fastapi.testclient import TestClient
from test_learning_api import rpc

pytestmark = pytest.mark.unit


class Pool:
    def __init__(self):
        self.client = Mock()
        self.client.backend.conn.execute.return_value.fetchall.return_value = []

    def ready(self):
        return True

    @asynccontextmanager
    async def borrow(self):
        yield self.client


@pytest.fixture
def workspace():
    pool = Pool()
    principal = Principal("alice", frozenset({"evolve:read", "evolve:write"}))
    learning = LearningGateway(
        service=None,
        pool=pool,
        tenant="t",
        namespace="n",
        application_id="app",
        history_mode="external",
        auth_mode="Local",
        settings=LearningSettings(allowed_profiles=["shared"]),
    )
    manager = ManagementGateway(learning)
    learning.management = manager
    mcp, secured = build_mcp(
        namespace="n",
        verifier=None,
        pool=pool,
        local_principal=principal,
        learning=learning,
    )

    @asynccontextmanager
    async def lifespan(app):
        async with mcp.lifespan(mcp):
            yield

    async def identity():
        return principal

    app = FastAPI(lifespan=lifespan)
    install_learning_routes(app, gateway=learning, authenticate=identity)
    install_management_routes(app, manager, identity)
    app.mount("/mcp", secured)
    with TestClient(app) as http:
        yield http, manager, pool.client, principal


def test_discovery_and_direct_invocation_enforce_admin_on_both_transports(workspace):
    http, manager, client, principal = workspace
    tools = rpc(http, {}, "tools/list")["tools"]
    assert "read_processing_profile" in {t["name"] for t in tools}
    assert "run_retention" not in {t["name"] for t in tools}
    schema = http.get("/api/evolve/openapi.json").json()
    assert "/api/evolve/actions/run_retention" not in schema["paths"]
    assert (
        http.post(
            "/api/evolve/actions/run_retention", json={"policy_id": "p"}
        ).status_code
        == 403
    )
    response = rpc(
        http,
        {},
        "tools/call",
        {"name": "run_retention", "arguments": {"policy_id": "p"}},
    )
    assert response["isError"]
    client.retention.assert_not_called()


def test_profile_keys_scope_user_and_revision_conflicts(workspace):
    http, manager, client, alice = workspace
    bob = Principal("bob", alice.permissions)
    assert manager.profile_key(
        manager.learning.scope(alice), "mine"
    ) != manager.profile_key(manager.learning.scope(bob), "mine")
    client.processing.put.return_value = {"revision": 1}
    body = {
        "profile_id": "mine",
        "definition": {
            "processors": [{"id": "facts", "plugin": "evolve.facts", "config": {}}]
        },
        "expected_revision": 0,
    }
    assert (
        http.post("/api/evolve/actions/write_processing_profile", json=body).status_code
        == 200
    )
    key = client.processing.put.call_args.args[0]
    assert key == manager.profile_key(manager.learning.scope(alice), "mine")
    body["profile_id"] = "shared"
    assert (
        http.post("/api/evolve/actions/write_processing_profile", json=body).status_code
        == 403
    )
    from altk_evolve.processing import ProfileConflict

    client.processing.put.side_effect = ProfileConflict("private internals")
    body["profile_id"] = "mine"
    result = http.post("/api/evolve/actions/write_processing_profile", json=body)
    assert result.status_code == 409 and "private internals" not in result.text


def test_nested_scope_override_rejected_and_guideline_filter_is_trusted(workspace):
    http, manager, client, principal = workspace
    client.search_entities.return_value = [
        SimpleNamespace(
            id="a",
            type="guideline",
            content="mine",
            metadata={"user_id": "alice", "agent_id": "app", "memory_revision": "1"},
        ),
        SimpleNamespace(
            id="b",
            type="guideline",
            content="foreign secret",
            metadata={"user_id": "bob", "agent_id": "app"},
        ),
    ]
    result = http.post(
        "/api/evolve/actions/retrieve_guidelines", json={"query": "help"}
    )
    assert result.status_code == 200 and result.json()["entity_ids"] == ["a"]
    assert "foreign secret" not in result.text
    assert client.search_entities.call_args.kwargs["filters"] == {
        "type": "guideline",
        "metadata.user_id": "alice",
        "metadata.agent_id": "app",
    }
    assert (
        http.post(
            "/api/evolve/actions/retrieve_guidelines",
            json={"query": "help", "user_id": "bob"},
        ).status_code
        == 422
    )
    client.record_access.assert_not_called()


def test_retention_scope_and_audit_projection(workspace):
    _, manager, client, _ = workspace
    admin = Principal("admin", frozenset({"evolve:admin"}))
    from evolve_runtime.management import RetentionRun, SchedulePut

    client.retention.return_value.run.return_value = {
        "run_id": "r",
        "flagged": [
            {
                "entity_id": "e",
                "content_preview": "private",
                "metadata": {"secret": "no"},
            }
        ],
    }
    result = manager.run(
        client, admin, "run_retention", RetentionRun(policy_id="policy")
    )
    assert "private" not in str(result)
    client.retention.assert_called_with("n", agent_id="app")
    manager.run(
        client,
        admin,
        "write_retention_schedule",
        SchedulePut(schedule_id="s", policy_id="p", spec={"schedule": "@daily"}),
    )
    assert (
        client.retention.return_value.put_schedule.call_args.kwargs["definition"][
            "agent_id"
        ]
        == "app"
    )


def test_http_cli_is_explicit_local_only(tmp_path):
    import json

    from evolve_runtime.__main__ import main

    config = tmp_path / "config.json"
    base = {
        "namespace": "n",
        "instance_id": "t",
        "postgres_secret": "unused",
        "issuer": "https://issuer.test",
        "audiences": ["evolve"],
    }
    config.write_text(json.dumps(base))
    with (
        patch("sys.argv", ["evolve-runtime", "--config", str(config), "--http"]),
        patch("evolve_runtime.__main__.load_application") as load,
        pytest.raises(SystemExit),
    ):
        main()
    load.assert_not_called()
    base.update(auth_mode="Local", local_user_id="person")
    config.write_text(json.dumps(base))
    with (
        patch("sys.argv", ["evolve-runtime", "--config", str(config), "--http"]),
        patch("evolve_runtime.__main__.load_application"),
        patch("uvicorn.run") as run,
    ):
        main()
    assert run.call_args.kwargs["ssl_certfile"] is None


def test_all_background_clients_initialize_before_any_work(monkeypatch):
    from evolve_runtime import application
    from test_learning_api import Service

    events = []

    class FakePool(Pool):
        failed = False

        def __init__(self, *args, **kwargs):
            super().__init__()

        async def start(self):
            events.append("request-initialize")

        async def monitor(self, stopped):
            await stopped.wait()

        async def close(self):
            pass

        def stop_admission(self):
            pass

        def live(self):
            return True

    class Scheduler:
        def __init__(self, *args, **kwargs):
            pass

        async def initialize(self):
            events.append("scheduler-initialize")

        async def start(self):
            assert events.count("worker-initialize") == 2
            events.append("scheduler-work")

        async def monitor(self, pool, stopped):
            await stopped.wait()

        async def close(self):
            pass

    class Worker:
        def __init__(self, *args, **kwargs):
            pass

        async def initialize(self):
            events.append("worker-initialize")

        async def start(self, pool):
            assert events.count("worker-initialize") == 2
            events.append("worker-work")

        async def close(self):
            pass

    monkeypatch.setattr(application, "ClientPool", FakePool)
    monkeypatch.setattr(application, "SchedulerService", Scheduler)
    monkeypatch.setattr(application, "LearningWorker", Worker)
    app = application.create_application(
        config=SimpleNamespace(
            backend="postgres",
            settings=SimpleNamespace(auto_create_db=False),
            retention_scheduler_enabled=True,
            retention_poll_seconds=1,
        ),
        namespace="n",
        instance_id="t",
        issuer="",
        audiences=[],
        auth_mode="Local",
        local_user_id="person",
        learning_settings=LearningSettings(enabled=True, allowed_profiles=["allowed"]),
        learning_service=Service(),
        evidence_service=Mock(),
    )
    with TestClient(app):
        assert events[:4] == [
            "request-initialize",
            "scheduler-initialize",
            "worker-initialize",
            "worker-initialize",
        ]


def test_admin_inventory_redacts_content_and_rejects_foreign_scope(workspace):
    from datetime import datetime, timezone
    from evolve_runtime.admin import AdminInventory

    http, manager, client, alice = workspace
    assert (
        http.post("/api/evolve/actions/admin_list_memories", json={}).status_code == 403
    )
    admin = Principal("operator", frozenset({"evolve:read", "evolve:admin"}))
    client.scan_entities.return_value = [
        SimpleNamespace(
            id=str(i),
            type="fact",
            created_at=datetime.now(timezone.utc),
            content="secret",
            metadata={
                "agent_id": app,
                "user_id": owner,
                "title": "secret title",
                "source": "secret source",
            },
        )
        for i, (app, owner) in enumerate(
            [("app", "alice"), ("app", "bob"), ("foreign", "alice")]
        )
    ]
    result = manager.run(
        client, admin, "admin_list_memories", AdminInventory(owner="alice")
    )
    assert result["total"] == 1 and result["items"][0]["owner"] == "alice"
    assert "secret" not in str(result)
    assert result["summary"]["by_type"] == {"fact": 1}
    assert result["summary"]["by_state"] == {"verified": 1}
    assert sum(result["summary"]["created_by_day"].values()) == 1
    whole = manager.run(client, admin, "admin_list_memories", AdminInventory(limit=1))
    assert len(whole["items"]) == 1
    assert whole["summary"]["by_type"] == {"fact": 2}

    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        AdminInventory(namespace_id="foreign")


def test_retention_admin_operations_keep_application_and_initiator(workspace):
    from evolve_runtime.admin import CollectionAction, Recovery

    http, manager, client, alice = workspace
    for op, body in [
        ("mark_retention", {"policy_id": "p"}),
        ("sweep_retention", {"policy_id": "p"}),
        ("recover_retention_job", {"job_id": "j", "worker_stopped": True}),
        (
            "write_instance_memory_preferences",
            {"enabled": False, "expected_revision": 0},
        ),
    ]:
        assert http.post("/api/evolve/actions/" + op, json=body).status_code == 403
    admin = Principal("operator", frozenset({"evolve:admin"}))
    manager.run(client, admin, "mark_retention", CollectionAction(policy_id="review"))
    client.retention.assert_called_with("n", agent_id="app")
    client.retention.return_value.mark.assert_called_once_with(
        "review", limit=1000, initiated_by="operator"
    )
    manager.run(
        client,
        admin,
        "recover_retention_job",
        Recovery(job_id="job", worker_stopped=False),
    )
    client.retention.return_value.recover_job.assert_called_once_with(
        "job", worker_stopped=False
    )


@pytest.mark.parametrize(
    "operation",
    [
        "ask_evolve",
        "edit_memory_metadata",
        "add_memory_support",
        "consolidate_memory_support",
        "submit_memory_correction",
    ],
)
def test_disabled_memory_blocks_assistance_and_writes(workspace, operation):
    from altk_evolve.preferences import MemoryDisabled

    _, manager, client, principal = workspace
    with patch("evolve_runtime.admin.preferences") as preferences:
        preferences.return_value.require_enabled.side_effect = MemoryDisabled(
            "Memory is disabled"
        )
        with pytest.raises(MemoryDisabled):
            manager.run(client, principal, operation, Mock(model_dump=lambda **_: {}))
        preferences.return_value.require_enabled.assert_called_once()


def test_scored_guidelines_expose_only_authorized_scores(workspace):
    http, _, client, _ = workspace
    client.search_entities_scored.return_value = [
        SimpleNamespace(
            entity=SimpleNamespace(
                id=identity,
                type="guideline",
                content=user,
                metadata={"user_id": user, "agent_id": "app"},
            ),
            similarity=0.8,
        )
        for identity, user in [("a", "alice"), ("b", "bob")]
    ]
    result = http.post(
        "/api/evolve/actions/retrieve_guidelines",
        json={"query": "help", "include_scores": True, "min_similarity": 0.7},
    )
    assert result.status_code == 200
    assert result.json()["entity_scores"] == {"a": 0.8}
    assert result.json()["entity_ids"] == ["a"]
    client.search_entities.assert_not_called()
    assert client.search_entities_scored.call_args.kwargs["min_similarity"] == 0.7
    assert (
        client.search_entities_scored.call_args.kwargs["filters"]["metadata.user_id"]
        == "alice"
    )
    result = rpc(
        http,
        {},
        "tools/call",
        {
            "name": "retrieve_guidelines",
            "arguments": {"query": "help", "include_scores": True},
        },
    )
    assert not result.get("isError")
    assert (
        http.post(
            "/api/evolve/actions/retrieve_guidelines",
            json={"query": "help", "min_similarity": 1.1},
        ).status_code
        == 422
    )


def test_policy_toggle_payload_preserves_description():
    from evolve_runtime.management import PolicyPut

    payload = PolicyPut.model_validate(
        {
            "policy_id": "unused",
            "name": "Unused memories",
            "description": "Shared cleanup",
            "policy": {"rules": [{"max_unused_days": 90, "action": "delete"}]},
            "enabled": False,
        }
    )
    assert payload.model_dump()["description"] == "Shared cleanup"
    assert payload.model_dump()["enabled"] is False
    with pytest.raises(ValueError):
        PolicyPut.model_validate({**payload.model_dump(), "unexpected": True})


def test_cleanup_warning_summaries_hide_backend_identifiers():
    from evolve_runtime.management import cleanup_warning_summaries

    messages = cleanup_warning_summaries(
        [
            "3 of 13 entities carry no metadata.last_accessed in secret-namespace",
            "scan hit the fetch limit of 500 in secret-namespace",
            "private backend detail",
        ]
    )
    assert messages == [
        "Some memories have no recorded last-use time.",
        "Only part of the memory store was checked. These results are incomplete.",
        "A cleanup check reported a warning. Ask your application maintainer to inspect the run.",
    ]


def test_deployment_profile_is_read_only_even_for_administrator(workspace):
    import asyncio
    from fastapi import HTTPException

    _, manager, client, _ = workspace
    admin = Principal(
        "admin", frozenset({"evolve:read", "evolve:write", "evolve:admin"})
    )
    body = {
        "profile_id": "shared",
        "expected_revision": 1,
        "definition": {"processors": [{"id": "facts", "plugin": "evolve.facts"}]},
    }
    with pytest.raises(HTTPException) as error:
        asyncio.run(manager.invoke(admin, "write_processing_profile", body))
    assert error.value.status_code == 403
    client.processing.put.assert_not_called()


def test_personal_profile_cannot_disable_required_fact_learning(workspace):
    http, _, client, _ = workspace
    result = http.post(
        "/api/evolve/actions/write_processing_profile",
        json={
            "profile_id": "mine",
            "expected_revision": 0,
            "definition": {
                "processors": [{"id": "guidelines", "plugin": "evolve.guidelines"}]
            },
        },
    )
    assert result.status_code == 422
    client.processing.put.assert_not_called()
