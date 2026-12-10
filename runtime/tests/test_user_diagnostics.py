"""Administrator diagnostics exercise real PostgreSQL receipts and preferences."""

import json
import os
import uuid
from dataclasses import replace

import pytest

from evolve_runtime.admin import UserDiagnostics, UserLookup, run
from test_management import workspace  # noqa: F401
from test_learning_api import rpc


@pytest.mark.unit
def test_admin_diagnostics_require_admin_on_rest_and_mcp(workspace):  # noqa: F811
    http, manager, client, principal = workspace
    for name, body in [
        ("admin_list_users", {}),
        ("admin_read_user_diagnostics", {"user_id": "bob"}),
    ]:
        assert name not in manager.available(principal)
        assert http.post("/api/evolve/actions/" + name, json=body).status_code == 403
        assert rpc(http, {}, "tools/call", {"name": name, "arguments": body})["isError"]
    client.scan_entities.assert_not_called()


@pytest.mark.integration
def test_real_scoped_user_discovery_and_diagnostics(monkeypatch):
    dsn = os.environ.get("EVOLVE_LEARNING_TEST_DSN")
    if not dsn:
        pytest.skip("requires disposable PostgreSQL")
    import numpy as np
    import psycopg
    from psycopg import sql
    from psycopg.conninfo import conninfo_to_dict, make_conninfo
    from altk_evolve.config.evolve import EvolveConfig
    from altk_evolve.config.postgres import PostgresDBSettings
    from altk_evolve.learning import LearningScope, LearningSubmission
    from altk_evolve.learning.store import PostgresLearningStore
    from altk_evolve.preferences import MemoryPreferences
    from altk_evolve.schema.core import Entity
    from evolve_runtime.application import build_postgres_client
    from test_learning_api import submission

    database = "diagnostics_" + uuid.uuid4().hex
    with psycopg.connect(dsn, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
    target = make_conninfo(dsn, dbname=database)

    class Embeddings:
        def get_sentence_embedding_dimension(self):
            return 3

        def encode(self, text):
            return np.array([1.0, 0.0, 0.0])

    monkeypatch.setattr(
        "altk_evolve.backend.postgres.get_embedding_model", lambda _: Embeddings()
    )
    client = None
    try:
        config = EvolveConfig(
            _env_file=None,
            backend="postgres",
            settings=PostgresDBSettings(_env_file=None, **conninfo_to_dict(target)),
        )
        client = build_postgres_client(config)
        client.ensure_namespace("n")
        client.update_entities(
            "n",
            [
                Entity(
                    type="fact",
                    content="private memory content",
                    metadata={"agent_id": "app", "user_id": "memory-only"},
                )
            ],
            enable_conflict_resolution=False,
        )
        client.update_entities(
            "n",
            [
                Entity(
                    type="fact",
                    content="hidden app content",
                    metadata={"agent_id": "other", "user_id": "hidden-memory"},
                )
            ],
            enable_conflict_resolution=False,
        )
        scope = LearningScope(
            tenant_id="t", namespace_id="n", application_id="app", subject_id="admin"
        )
        store = PostgresLearningStore(lambda: psycopg.connect(target))
        prefs = MemoryPreferences(client.backend.conn)
        prefs.put(
            "n",
            "app",
            "preference-only",
            enabled=False,
            expected_revision=0,
            actor="preference-only",
        )
        prefs.put(
            "n",
            "other",
            "hidden-pref",
            enabled=False,
            expected_revision=0,
            actor="hidden-pref",
        )

        client.update_entities(
            "n",
            [
                Entity(
                    type="fact",
                    content="result later deleted",
                    metadata={"agent_id": "app", "user_id": "deleted-user"},
                )
            ],
            enable_conflict_resolution=False,
        )
        deleted_id = client.scan_entities(
            "n", filters={"metadata.user_id": "deleted-user"}, limit=1
        )[0].id

        def accept(subject, status="queued", results=False, changed=None):
            selected = replace(scope, subject_id=subject, **(changed or {}))
            data = LearningSubmission.model_validate(submission())
            receipt = store.accept(
                selected,
                data,
                "digest",
                "contribution",
                "digest",
                {},
                1,
                ttl_seconds=3600,
                max_attempts=3,
            )
            client.backend.conn.execute(
                "UPDATE evolve_learning_jobs SET status=%s,error_code=%s,progress=%s::jsonb,evidence_results=%s::jsonb WHERE job_id=%s",
                (
                    status,
                    "processing_failed" if status == "failed" else None,
                    json.dumps(
                        {"facts": [{"entity_id": deleted_id, "processor_id": "facts"}]}
                        if results
                        else {}
                    ),
                    json.dumps({deleted_id: "verified"} if results else {}),
                    receipt.job_id,
                ),
            )
            return receipt

        failed = accept("failed-user", "failed")
        accept("empty-user", "succeeded")
        deleted_receipt = accept("deleted-user", "succeeded", True)
        client.delete_entity_by_id("n", deleted_id)
        accept("queued-user")
        accept("running-user", "running")
        accept("cancelled-user", "cancelled")
        accept("hidden-app", changed={"application_id": "other"})
        accept("hidden-tenant", changed={"tenant_id": "other"})
        accept("hidden-namespace", changed={"namespace_id": "other"})
        lookup = run(client, scope, "admin_list_users", UserLookup())
        users = {item["user_id"]: item for item in lookup["items"]}
        assert users["failed-user"] == {
            "user_id": "failed-user",
            "memory_count": 0,
            "learning_job_count": 1,
        }
        assert "preference-only" in users
        assert users["memory-only"]["memory_count"] == 1
        assert users["memory-only"]["learning_job_count"] == 0
        assert "private memory content" not in json.dumps(lookup)
        first_page = run(client, scope, "admin_list_users", UserLookup(limit=1))
        second_page = run(
            client,
            scope,
            "admin_list_users",
            UserLookup(limit=1, cursor=first_page["next_cursor"]),
        )
        assert first_page["items"][0]["user_id"] != second_page["items"][0]["user_id"]
        assert not any(key.startswith("hidden") for key in users)
        assert (
            run(client, scope, "admin_list_users", UserLookup(query="FAILED"))["items"][
                0
            ]["user_id"]
            == "failed-user"
        )
        conversation = submission()["evidence"]["conversation_id"]
        assert (
            len(
                run(client, scope, "admin_list_users", UserLookup(query=conversation))[
                    "items"
                ]
            )
            == 6
        )
        assert all(
            item["matched_conversation_id"] == conversation
            for item in run(
                client, scope, "admin_list_users", UserLookup(query=conversation)
            )["items"]
        )
        assert not run(
            client, scope, "admin_list_users", UserLookup(query="not-received")
        )["items"]

        def diagnose(subject, **kwargs):
            return run(
                client,
                scope,
                "admin_read_user_diagnostics",
                UserDiagnostics(user_id=subject, **kwargs),
            )

        report = diagnose("failed-user")
        assert report["jobs"][0]["job_id"] == failed.job_id
        assert report["jobs"][0]["error_code"] == "processing_failed"
        assert report["findings"][0]["code"] == "failed"
        assert (
            diagnose("empty-user")["findings"][0]["code"] == "completed_without_results"
        )
        deleted = diagnose("deleted-user")
        assert deleted["memory_count"] == 0 and deleted["jobs"][0]["result_count"] == 1
        assert deleted["findings"][0]["code"] == "results_missing"
        assert deleted["jobs"][0]["present_result_count"] == 0
        assert deleted["jobs"][0]["missing_result_count"] == 1
        assert diagnose("preference-only")["findings"][0]["code"] == "user_memory_off"
        stored_id = client.scan_entities(
            "n", filters={"metadata.user_id": "memory-only"}, limit=1
        )[0].id
        present_receipt = accept("memory-only", "succeeded")
        client.backend.conn.execute(
            "UPDATE evolve_learning_jobs SET progress=%s::jsonb,evidence_results='{}'::jsonb WHERE job_id=%s",
            (
                json.dumps(
                    {"facts": [{"entity_id": stored_id, "processor_id": "facts"}]}
                ),
                present_receipt.job_id,
            ),
        )
        present = diagnose("memory-only")
        assert present["jobs"][0]["present_result_count"] == 1
        assert present["jobs"][0]["missing_result_count"] == 0
        assert present["jobs"][0]["pending_result_count"] == 1
        assert "results_pending_evidence" in {f["code"] for f in present["findings"]}
        client.backend.conn.execute(
            "UPDATE evolve_learning_jobs SET evidence_results=%s::jsonb WHERE job_id=%s",
            (json.dumps({stored_id: "unsupported"}), present_receipt.job_id),
        )
        withdrawn = diagnose("memory-only")
        assert withdrawn["jobs"][0]["withdrawn_result_count"] == 1
        assert "results_withdrawn" in {f["code"] for f in withdrawn["findings"]}
        # A result ID owned by another user is not present in this user's inventory.
        client.backend.conn.execute(
            "UPDATE evolve_learning_jobs SET progress=%s::jsonb WHERE job_id=%s",
            (
                json.dumps(
                    {"facts": [{"entity_id": stored_id, "processor_id": "facts"}]}
                ),
                deleted_receipt.job_id,
            ),
        )
        assert diagnose("deleted-user")["jobs"][0]["missing_result_count"] == 1
        client.backend.conn.execute(
            "UPDATE evolve_learning_jobs SET progress=%s::jsonb WHERE job_id=%s",
            (
                json.dumps(
                    {"facts": [{"entity_id": deleted_id, "processor_id": "facts"}]}
                ),
                deleted_receipt.job_id,
            ),
        )
        diagnose("deleted-user")
        # A bounded inventory must not turn unobserved IDs into missing results.
        with monkeypatch.context() as bounded:
            bounded.setattr("evolve_runtime.user_diagnostics.MAX_MEMORIES", 1)
            incomplete = diagnose("deleted-user")
        assert incomplete["jobs"][0]["missing_result_count"] is None
        assert incomplete["jobs"][0]["present_result_count"] is None
        assert incomplete["findings"][0]["code"] == "result_presence_unknown"
        for subject, code in [
            ("queued-user", "queued"),
            ("running-user", "processing"),
            ("cancelled-user", "cancelled"),
            ("unknown-user", "no_submissions"),
        ]:
            assert diagnose(subject)["findings"][0]["code"] == code
        assert (
            diagnose("failed-user", conversation_id="not-received")[
                "learning_job_count"
            ]
            == 0
        )
        assert diagnose("hidden-tenant")["learning_job_count"] == 0
        assert diagnose("hidden-app")["learning_job_count"] == 0
        assert diagnose("hidden-namespace")["learning_job_count"] == 0
        prefs.put(
            "n",
            "app",
            "admin",
            enabled=False,
            expected_revision=0,
            actor="admin",
            instance=True,
        )
        off = diagnose("preference-only")
        assert not off["preferences"]["effective_enabled"]
        assert {f["code"] for f in off["findings"]} == {
            "application_memory_off",
            "user_memory_off",
            "no_submissions",
        }
        failed_off = diagnose("failed-user")
        assert "submission_memory_disabled" not in {
            f["code"] for f in failed_off["findings"]
        }
        client.backend.conn.execute(
            "UPDATE evolve_learning_jobs SET error_code='secret-exception-payload' WHERE job_id=%s",
            (failed.job_id,),
        )
        redacted = diagnose("failed-user")
        assert redacted["jobs"][0]["error_code"] == "unclassified"
        serialized = json.dumps(redacted)
        for secret in (
            "synthetic secret",
            "source_ref",
            "content_digest",
            "event_ids",
            "secret-exception-payload",
            "payload",
            "manifest",
        ):
            assert secret not in serialized
    finally:
        if client:
            client.backend.close()
        with psycopg.connect(dsn, autocommit=True) as admin:
            admin.execute(
                sql.SQL("DROP DATABASE {} WITH (FORCE)").format(
                    sql.Identifier(database)
                )
            )
