"""Opt-in real native processing through the authenticated hosted MCP/API."""

import json
import os
import time
import uuid

import pytest
import test_auth
from fastapi.testclient import TestClient
from pydantic import BaseModel
from test_learning_api import headers, rpc, submission

pytestmark = pytest.mark.integration


class EchoConfig(BaseModel):
    pass


class Echo:
    id, version, api_version, config_model = "tests.runtime.echo", "1", 1, EchoConfig

    @classmethod
    def from_config(cls, config):
        return cls()

    def process(self, trajectory, *, context):
        from altk_evolve.processing import ProcessorResult
        from altk_evolve.schema.core import Entity

        return ProcessorResult(
            entities=[Entity(type="fact", content="derived test preference")]
        )


def test_real_processing_job_through_mcp_and_rest(monkeypatch):
    dsn = os.environ.get("EVOLVE_LEARNING_TEST_DSN")
    if not dsn:
        pytest.skip("requires disposable PostgreSQL admin database")
    import numpy as np
    import psycopg
    from altk_evolve.config.evolve import EvolveConfig
    from altk_evolve.config.postgres import PostgresDBSettings
    from altk_evolve.processing import ProcessingManager, ProcessorRegistry
    from evolve_runtime import application
    from evolve_runtime.learning import LearningSettings
    from psycopg import sql
    from psycopg.conninfo import conninfo_to_dict, make_conninfo

    database = "runtime_learning_" + uuid.uuid4().hex
    with psycopg.connect(dsn, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(database)))
    target = make_conninfo(dsn, dbname=database)
    config = EvolveConfig(
        _env_file=None,
        backend="postgres",
        settings=PostgresDBSettings(_env_file=None, **conninfo_to_dict(target)),
        retention_scheduler_enabled=True,
        retention_poll_seconds=1,
    )
    namespace = "memory"
    clients = []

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
        registry = ProcessorRegistry()
        registry.register(Echo)
        client._processing = ProcessingManager(
            registry=registry, repository=client.backend.profile_repository()
        )
        clients.append(client)
        return client

    monkeypatch.setattr(application, "build_postgres_client", factory)
    test_auth.AuthTests.setUpClass()
    auth = test_auth.AuthTests()
    auth.setUp()
    try:
        seed = factory(config)
        seed.ensure_namespace(namespace)
        seed.processing.put(
            "allowed",
            {"processors": [{"id": "facts", "plugin": Echo.id, "config": {}}]},
            expected_revision=0,
        )
        app = application.create_application(
            config=config,
            namespace=namespace,
            issuer="https://issuer.example",
            audiences=["evolve"],
            instance_id="tenant-a",
            verifier=auth.verifier,
            concurrency=2,
            application_id="test-app",
            learning_settings=LearningSettings(
                enabled=True, allowed_profiles=["allowed"], poll_seconds=0.1
            ),
        )
        with TestClient(app) as http:
            constructed = len(clients)
            result = rpc(
                http,
                headers(auth),
                "tools/call",
                {
                    "name": "learn_from_trajectory",
                    "arguments": {"submission": submission()},
                },
            )
            assert not result.get("isError"), result
            receipt = json.loads(result["content"][0]["text"])
            assert (
                http.get(
                    receipt["status_url"], headers=headers(auth, "bob")
                ).status_code
                == 404
            )
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                job = http.get(receipt["status_url"], headers=headers(auth)).json()
                if job["status"] in {"succeeded", "failed"}:
                    break
                time.sleep(0.05)
            assert job["status"] == "succeeded", job
            assert job["result_status"] == "pending_evidence"
            assert (
                job["completed_processors"] == ["facts"]
                and len(job["result_refs"]) == 1
            )
            assert "synthetic secret" not in json.dumps(job)
            assert seed.search_entities(namespace, filters={"type": "fact"}) == []
            assert job["evidence"]["event_ids"] == ["event-1"]
            inventory = http.get(
                "/api/evolve/memory/entities", headers=headers(auth)
            ).json()
            assert inventory["items"] == [] and inventory["total"] == 0
            entity_id = job["result_refs"][0]["entity_id"]
            assert (
                http.get(
                    f"/api/evolve/memory/entities/{entity_id}", headers=headers(auth)
                ).status_code
                == 404
            )
            # The explicit administrative seam remains available to later
            # authorized review; normal personal reads must not expose candidates.
            assert len(seed.scan_entities(namespace, filters={"type": "fact"})) == 1
            from altk_evolve.schema.core import Entity

            seed.update_entities(
                namespace,
                [
                    Entity(
                        type="fact",
                        content="ordinary served fact",
                        metadata={"user_id": "alice", "agent_id": "test-app"},
                    )
                ],
                enable_conflict_resolution=False,
            )
            visible = http.get(
                "/api/evolve/memory/entities", headers=headers(auth)
            ).json()
            assert [item["content"] for item in visible["items"]] == [
                "ordinary served fact"
            ]
            visible_id = visible["items"][0]["id"]
            assert (
                http.get(
                    f"/api/evolve/memory/entities/{visible_id}", headers=headers(auth)
                ).status_code
                == 200
            )
            assert (
                http.get(
                    "/api/evolve/memory/entities", headers=headers(auth, "bob")
                ).json()["items"]
                == []
            )
            duplicate = http.post(
                "/api/evolve/learning-jobs", headers=headers(auth), json=submission()
            ).json()
            assert (
                duplicate["job_id"] == receipt["job_id"] and duplicate["deduplicated"]
            )
            assert len(clients) == constructed, (
                "No client/hook reconstruction while serving"
            )
        assert all(client.backend.conn.closed for client in clients[1:])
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
