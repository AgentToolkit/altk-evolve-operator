"""Real authenticated router + PostgreSQL; no LLM/model download required."""

import os
import unittest
import uuid
import time
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from fastapi.testclient import TestClient
import test_auth
import pytest

pytestmark = pytest.mark.integration


@unittest.skipUnless(os.environ.get("EVOLVE_TEST_SCHEDULE_POSTGRES_DSN"), "requires disposable pgvector")
class ApplicationTests(unittest.TestCase):
    def test_real_router_isolates_users_across_concurrent_requests(self):
        import numpy as np
        from psycopg.conninfo import conninfo_to_dict
        from altk_evolve.config.evolve import EvolveConfig
        from altk_evolve.config.postgres import PostgresDBSettings
        from altk_evolve.schema.core import Entity
        from evolve_runtime.application import create_application
        from evolve_runtime.client import build_postgres_client

        class Embeddings:
            def get_sentence_embedding_dimension(self):
                return 3

            def encode(self, text):
                return np.array([1.0, 0.0, 0.0])

        test_auth.AuthTests.setUpClass()
        auth = test_auth.AuthTests()
        auth.setUp()
        self.addCleanup(auth.doCleanups)
        settings = PostgresDBSettings(**conninfo_to_dict(os.environ["EVOLVE_TEST_SCHEDULE_POSTGRES_DSN"]))
        config = EvolveConfig(backend="postgres", settings=settings)
        namespace = "runtime_" + uuid.uuid4().hex
        with patch("altk_evolve.backend.postgres.get_embedding_model", return_value=Embeddings()):
            # Complete all initialization before requests; hooks are process-global.
            seed = build_postgres_client(config)
            try:
                seed.ensure_namespace(namespace)
                seed.update_entities(
                    namespace,
                    [
                        Entity(type="fact", content="Alice private", metadata={"owner_id": "alice", "agent_id": "defaultapplication"}),
                        Entity(type="fact", content="Bob private", metadata={"owner_id": "bob", "agent_id": "defaultapplication"}),
                    ],
                    enable_conflict_resolution=False,
                )
                app = create_application(
                    config=config,
                    namespace=namespace,
                    issuer="https://issuer.example",
                    audiences=["evolve"],
                    instance_id="tenant-a",
                    concurrency=2,
                    verifier=auth.verifier,
                )
                with TestClient(app) as http:
                    self.assertEqual(http.get("/readyz").status_code, 200)
                    self.assertEqual(http.get("/api/evolve/memory/entities").status_code, 401)

                    def read(user):
                        return http.get(
                            "/api/evolve/memory/entities",
                            headers={
                                "Authorization": "Bearer " + auth.token({"sub": user}),
                                "X-User-ID": "mallory",
                            },
                        )

                    with ThreadPoolExecutor(max_workers=2) as executor:
                        alice, bob = list(executor.map(read, ["alice", "bob"]))
                    self.assertEqual(alice.status_code, 200, alice.text)
                    self.assertEqual(bob.status_code, 200, bob.text)
                    self.assertEqual([x["content"] for x in alice.json()["items"]], ["Alice private"])
                    self.assertEqual([x["content"] for x in bob.json()["items"]], ["Bob private"])
                    clients = list(app.state.client_pool.clients)
                    # Kill a real idle backend session: the pod must stop
                    # advertising readiness and request process replacement.
                    seed.backend.conn.execute("SELECT pg_terminate_backend(%s)", (clients[0].backend.conn.info.backend_pid,))
                    deadline = time.monotonic() + 8
                    while http.get("/readyz").status_code == 200 and time.monotonic() < deadline:
                        time.sleep(0.05)
                    self.assertEqual(http.get("/readyz").status_code, 503)
                    self.assertEqual(http.get("/livez").status_code, 503)
                    self.assertEqual(read("alice").status_code, 503)
                self.assertFalse(app.state.client_pool.ready())
                self.assertTrue(all(client.backend.conn.closed for client in clients))
            finally:
                seed.delete_namespace(namespace)
                seed.backend.close()
