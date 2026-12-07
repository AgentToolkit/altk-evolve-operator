"""Read/write only the disposable database supplied explicitly by the caller."""

import json
import os
import tempfile
import uuid
from pathlib import Path
from unittest.mock import patch

import numpy as np
from psycopg.conninfo import conninfo_to_dict
from altk_evolve.config.evolve import EvolveConfig
from altk_evolve.config.postgres import PostgresDBSettings
from altk_evolve.frontend.client.evolve_client import EvolveClient


class Embedding:
    def get_sentence_embedding_dimension(self):
        return 3

    def encode(self, value):
        return np.array([1.0, 0.0, 0.0])


namespace = "replica_probe_" + uuid.uuid4().hex
settings = PostgresDBSettings(**conninfo_to_dict(os.environ["EVOLVE_TEST_SCHEDULE_POSTGRES_DSN"]))
with tempfile.TemporaryDirectory() as tmp, patch("altk_evolve.backend.postgres.get_embedding_model", return_value=Embedding()):
    first_path = str(Path(tmp) / "replica-a.sqlite")
    second_path = str(Path(tmp) / "replica-b.sqlite")
    os.environ["EVOLVE_SQLITE_PATH"] = first_path
    first = EvolveClient(EvolveConfig(backend="postgres", settings=settings))
    first.create_namespace(namespace)
    second = EvolveClient(EvolveConfig(backend="postgres", settings=settings))
    try:
        os.environ["EVOLVE_SQLITE_PATH"] = second_path
        try:
            second.get_namespace_details(namespace)
            visible = True
        except Exception as exc:
            visible = False
            failure = type(exc).__name__
        print(
            json.dumps(
                {
                    "postgres_table_exists": second.backend._table_exists(namespace),
                    "independent_replica_namespace_visible": visible,
                    "failure_type": None if visible else failure,
                }
            )
        )
    finally:
        os.environ["EVOLVE_SQLITE_PATH"] = first_path
        first.delete_namespace(namespace)
        first.backend.close()
        second.backend.close()
