"""Application aggregate counts use actual isolated PostgreSQL receipts."""

import json
import os
import uuid
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from evolve_runtime.admin import LearningStatus, run
from pydantic import ValidationError
from test_learning_api import rpc, submission
from test_management import workspace  # noqa: F401


@pytest.mark.unit
def test_status_permissions_rest_and_mcp(workspace):  # noqa: F811
    http, manager, client, principal = workspace
    name = "admin_learning_status"
    assert name not in manager.available(principal)
    assert http.post("/api/evolve/actions/" + name, json={}).status_code == 403
    assert rpc(http, {}, "tools/call", {"name": name, "arguments": {}})["isError"]
    client.backend.conn.execute.assert_not_called()


@pytest.mark.unit
@pytest.mark.parametrize(
    "body",
    [
        {"hours": 48},
        {"error_code": "private exception"},
        {"error_code": "unclassified", "state": "failed"},
        {"error_code": "memory_disabled", "bucket_start": "2026-12-11T00:00:00Z"},
        {"limit": 101},
        {"offset": -1},
        {"tenant_id": "other"},
        {"bucket_start": "2026-12-11T00:00:00"},
        {"state": "failed", "bucket_start": "2026-12-11T00:00:00Z"},
    ],
)
def test_status_validates_bounds_and_selectors(body):
    with pytest.raises(ValidationError):
        LearningStatus(**body)


@pytest.mark.integration
def test_real_aggregate_status(monkeypatch):
    dsn = os.environ.get("EVOLVE_LEARNING_TEST_DSN")
    if not dsn:
        pytest.skip("requires disposable PostgreSQL admin database")
    import psycopg
    from altk_evolve.learning import LearningScope, LearningSubmission
    from altk_evolve.learning.store import PostgresLearningStore
    from psycopg import sql
    from psycopg.conninfo import make_conninfo

    database = "learning_status_" + uuid.uuid4().hex
    with psycopg.connect(dsn, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
    target = make_conninfo(dsn, dbname=database)
    observed = datetime(2026, 12, 11, 12, 30, tzinfo=timezone.utc)
    monkeypatch.setattr("evolve_runtime.learning_status._utcnow", lambda: observed)
    scope = LearningScope(
        tenant_id="t", namespace_id="n", application_id="app", subject_id="admin"
    )
    try:
        with psycopg.connect(target, autocommit=True) as conn:
            client = SimpleNamespace(backend=SimpleNamespace(conn=conn))

            def status(**kwargs):
                return run(
                    client, scope, "admin_learning_status", LearningStatus(**kwargs)
                )

            missing = status()
            assert (
                not missing["available"]
                and missing["totals"] is None
                and missing["now"] is None
            )
            store = PostgresLearningStore(lambda: psycopg.connect(target))
            empty = status(hours=24)
            assert empty["available"] and empty["totals"]["succeeded"] == 0
            start = datetime.fromisoformat(empty["window_start"])

            def add(state, finished=None, changed=None, error=None, accepted=None):
                selected = replace(
                    scope, subject_id="user-" + uuid.uuid4().hex, **(changed or {})
                )
                receipt = store.accept(
                    selected,
                    LearningSubmission.model_validate(submission()),
                    "digest",
                    "contribution",
                    "digest",
                    {},
                    1,
                    ttl_seconds=3600,
                    max_attempts=3,
                )
                conn.execute(
                    "UPDATE evolve_learning_jobs SET status=%s,finished_at=%s,accepted_at=%s,error_code=%s,lease_until=%s,progress=%s::jsonb WHERE job_id=%s",
                    (
                        state,
                        finished,
                        accepted or observed - timedelta(minutes=10),
                        error,
                        observed - timedelta(seconds=1),
                        json.dumps(
                            {
                                "facts": [
                                    {"entity_id": "one"},
                                    {"entity_id": "one"},
                                    {"entity_id": "two"},
                                ]
                            }
                        ),
                        receipt.job_id,
                    ),
                )
                return receipt.job_id

            add("succeeded", start)
            add("failed", start + timedelta(hours=1), error="private exception message")
            add("cancelled", observed - timedelta(minutes=1), error="memory_disabled")
            add("expired", start - timedelta(microseconds=1))
            add("succeeded", observed)
            for key in ("tenant_id", "namespace_id", "application_id"):
                add("failed", start, changed={key: "hidden"})
            for _ in range(105):
                add("succeeded", observed - timedelta(minutes=2))
            queued = add("queued", accepted=start - timedelta(days=20))
            add("running")
            add("retry_wait", error="transient_failure")
            report = status(hours=24, limit=1)
            assert report["totals"] == {
                "succeeded": 106,
                "failed": 1,
                "cancelled": 1,
                "expired": 0,
            }
            assert (
                report["details"]["total"] == 108
                and len(report["details"]["items"]) == 1
            )
            assert (
                report["now"]["queued"]
                == report["now"]["running"]
                == report["now"]["retry_wait"]
                == report["now"]["lease_expired"]
                == 1
            )
            assert report["now"]["oldest_wait_seconds"] > 20 * 86400
            assert report["buckets"][0]["succeeded"] == 1
            assert (
                report["buckets"][0]["failed"] == 0
                and report["buckets"][1]["failed"] == 1
            )
            next_page = status(hours=24, limit=1, offset=1)
            assert (
                next_page["details"]["items"][0]["job_id"]
                != report["details"]["items"][0]["job_id"]
            )
            assert next_page["details"]["items"][0]["result_count"] == 2
            bucket = status(hours=24, bucket_start=start + timedelta(hours=1))
            assert (
                bucket["details"]["total"] == 1
                and bucket["details"]["items"][0]["error_code"] == "unclassified"
            )
            assert (
                status(hours=24, state="queued")["details"]["items"][0]["job_id"]
                == queued
            )
            assert status(hours=24, state="failed")["details"]["total"] == 1
            for group in report["attention"]:
                filtered = status(hours=24, error_code=group["error_code"])
                assert filtered["details"]["total"] == group["count"]
                assert filtered["totals"] == report["totals"]
                assert (
                    filtered["details"]["items"][0]["error_code"] == group["error_code"]
                )
                assert "private exception message" not in json.dumps(filtered)
            assert (
                status(hours=24, error_code="transient_failure")["details"]["total"]
                == 0
            )
            assert status(hours=24, offset=1000)["details"]["items"] == []
            weekly = status()
            assert len(weekly["buckets"]) == 7 and weekly["bucket_seconds"] == 86400
            assert weekly["totals"]["expired"] == 1
            monkeypatch.setattr(
                "evolve_runtime.learning_status._utcnow",
                lambda: observed + timedelta(seconds=30),
            )
            assert (
                status(hours=24, bucket_start=start + timedelta(hours=1))["details"][
                    "total"
                ]
                == 1
            )
            encoded = json.dumps(report)
            for secret in (
                "private exception message",
                "synthetic secret",
                "payload",
                "manifest",
                "source_ref",
                "content_digest",
            ):
                assert secret not in encoded
            assert {item["error_code"] for item in report["attention"]} == {
                "memory_disabled",
                "unclassified",
            }
    finally:
        with psycopg.connect(dsn, autocommit=True) as admin:
            admin.execute(
                sql.SQL("DROP DATABASE {} WITH (FORCE)").format(
                    sql.Identifier(database)
                )
            )
