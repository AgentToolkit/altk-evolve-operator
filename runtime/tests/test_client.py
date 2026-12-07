"""Opt-in integration with the current upstream checkout and disposable pgvector."""

import os
import unittest
import uuid
from unittest.mock import patch


@unittest.skipUnless(os.environ.get("EVOLVE_TEST_SCHEDULE_POSTGRES_DSN"), "requires disposable pgvector and upstream dependencies")
class ClientTests(unittest.TestCase):
    def test_shared_metadata_selected_by_operator_host(self):
        import numpy as np
        from psycopg.conninfo import conninfo_to_dict
        from altk_evolve.config.evolve import EvolveConfig
        from altk_evolve.config.postgres import PostgresDBSettings
        from evolve_runtime.client import build_postgres_client

        class Embeddings:
            def get_sentence_embedding_dimension(self):
                return 3

            def encode(self, text):
                return np.array([1.0, 0.0, 0.0])

        settings = PostgresDBSettings(**conninfo_to_dict(os.environ["EVOLVE_TEST_SCHEDULE_POSTGRES_DSN"]))
        config = EvolveConfig(backend="postgres", settings=settings)
        namespace = "operator_client_" + uuid.uuid4().hex
        with patch("altk_evolve.backend.postgres.get_embedding_model", return_value=Embeddings()):
            first = build_postgres_client(config)
            second = build_postgres_client(config)
            try:
                first.ensure_namespace(namespace)
                self.assertEqual(second.get_namespace_details(namespace).id, namespace)
                with self.assertRaises(ValueError):
                    build_postgres_client(EvolveConfig())
            finally:
                first.delete_namespace(namespace)
                first.backend.close()
                second.backend.close()
