"""Container bootstrap, then replace this process with the serving runtime."""

import json
import os
from supervise import supervise
from pathlib import Path

os.environ.update(json.loads(Path("/local/inference.json").read_text()))

from altk_evolve.config.evolve import EvolveConfig
from altk_evolve.config.postgres import PostgresDBSettings
from evolve_runtime.client import build_postgres_client

database = PostgresDBSettings(
    _env_file=None,
    auto_create_db=False,
    embedding_model="BAAI/bge-small-en-v1.5",
    **json.loads(Path("/local/connection.json").read_text()),
)
client = build_postgres_client(
    EvolveConfig(
        _env_file=None,
        backend="postgres",
        settings=database,
        namespace_id="local-memory",
        retention_scheduler_enabled=False,
    )
)
try:
    client.ensure_namespace("local-memory")
    client.processing.ensure(
        "standard",
        {
            "processors": [
                {
                    "id": "facts",
                    "plugin": "evolve.facts",
                    "config": {"use_categorization": False},
                },
                {
                    "id": "guidelines",
                    "plugin": "evolve.guidelines",
                    "config": {"guidelines_mode": "standard"},
                },
            ]
        },
    )
finally:
    client.backend.close()
# The bootstrap client is closed before launching a fresh runtime interpreter.
# Compose does not restart unhealthy containers by itself; supervise liveness.
raise SystemExit(
    supervise(
        [
            "evolve-runtime",
            "--config=/local/runtime.json",
            "--host=0.0.0.0",
            "--port=8080",
            "--http",
        ]
    )
)
