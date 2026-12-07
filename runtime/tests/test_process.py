"""TLS entrypoint startup and graceful process exit with real database sessions."""

import datetime
import json
import os
from pathlib import Path
import socket
import ssl
import subprocess
import tempfile
import time
import unittest
import uuid

import httpx


@unittest.skipUnless(os.environ.get("EVOLVE_TEST_SCHEDULE_POSTGRES_DSN"), "requires disposable pgvector")
class ProcessTests(unittest.TestCase):
    def test_tls_entrypoint_and_sigterm_close_database_sessions(self):
        import psycopg
        from psycopg import sql
        from psycopg.conninfo import conninfo_to_dict
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        from cryptography.x509.oid import NameOID

        dsn = os.environ["EVOLVE_TEST_SCHEDULE_POSTGRES_DSN"]
        from types import SimpleNamespace
        from altk_evolve.retention.schedule import CronJobSpec, ScheduleDefinition
        from altk_evolve.retention.schedule_store import ScheduleStore

        namespace = "process_" + uuid.uuid4().hex
        application_name = namespace
        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "localhost")])
        now = datetime.datetime.now(datetime.UTC)
        cert = (
            x509.CertificateBuilder()
            .subject_name(name)
            .issuer_name(name)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(minutes=1))
            .not_valid_after(now + datetime.timedelta(hours=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName("localhost")]), critical=False)
            .sign(key, hashes.SHA256())
        )
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "tls.crt").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
            (root / "tls.key").write_bytes(
                key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
            )
            (root / "credentials.json").write_text(json.dumps(conninfo_to_dict(dsn)))
            (root / "runtime.json").write_text(
                json.dumps(
                    dict(
                        namespace=namespace,
                        instance_id=namespace,
                        issuer="https://issuer.example",
                        audiences=["evolve"],
                        postgres_secret=str(root / "credentials.json"),
                        concurrency=2,
                        observation=dict(revision="process-revision", binding_id="process-binding", image="process-image"),
                    )
                )
            )
            # Queue real durable work before the host starts. The process must
            # claim and finish it through the retention service, not a mock.
            with psycopg.connect(dsn, autocommit=True) as connection:
                store = ScheduleStore(SimpleNamespace(config=SimpleNamespace(backend="postgres"), backend=SimpleNamespace(conn=connection)))
                store.create_policy(namespace, "policy", "Process policy")
                store.edit_rule(namespace, "policy", "old", "add", {"max_age_days": 0, "action": "delete"})
                start = datetime.datetime.now(datetime.UTC) - datetime.timedelta(minutes=2)
                store.put(
                    namespace,
                    "schedule",
                    ScheduleDefinition(policy_id="policy", dry_run=True, spec=CronJobSpec(schedule="* * * * *", suspend=False)),
                    "test-user",
                    expected_revision=0,
                    now=start,
                )
                job_id = store.dispatch(namespace, "schedule", datetime.datetime.now(datetime.UTC))
                self.assertIsNotNone(job_id)
            with socket.socket() as listener:
                listener.bind(("127.0.0.1", 0))
                port = listener.getsockname()[1]
            # Only embeddings are substituted; actual CLI, TLS server, database,
            # signal handling and router execute in an independent process.
            program = """
import numpy as np
from unittest.mock import patch
class Embeddings:
    def get_sentence_embedding_dimension(self): return 3
    def encode(self, text): return np.array([1.0, 0.0, 0.0])
with patch('altk_evolve.backend.postgres.get_embedding_model', return_value=Embeddings()):
    from evolve_runtime.__main__ import main
    main()
"""
            with (root / "server.log").open("w+") as log:
                process = subprocess.Popen(
                    [
                        "uv",
                        "run",
                        "--no-sync",
                        "python",
                        "-c",
                        program,
                        "--config",
                        str(root / "runtime.json"),
                        "--host",
                        "127.0.0.1",
                        "--port",
                        str(port),
                        "--tls-cert",
                        str(root / "tls.crt"),
                        "--tls-key",
                        str(root / "tls.key"),
                    ],
                    env={**os.environ, "PGAPPNAME": application_name, "EVOLVE_POD_UID": "process-pod"},
                    stdout=log,
                    stderr=log,
                )
                try:
                    deadline = time.monotonic() + 30
                    with httpx.Client(
                        base_url=f"https://localhost:{port}",
                        verify=ssl.create_default_context(cafile=str(root / "tls.crt")),
                        timeout=1,
                        trust_env=False,
                    ) as client:
                        while True:
                            try:
                                response = client.get("/readyz")
                                if response.status_code == 200:
                                    break
                            except httpx.TransportError:
                                pass
                            if process.poll() is not None or time.monotonic() >= deadline:
                                log.seek(0)
                                self.fail("TLS runtime failed startup: " + log.read())
                            time.sleep(0.05)
                        from evolve_runtime.observation import controller_token

                        self.assertEqual(client.get("/internal/status").status_code, 403)
                        observed = client.get(
                            "/internal/status",
                            headers={
                                "Authorization": "Bearer " + controller_token(conninfo_to_dict(dsn)["password"]),
                                "X-Evolve-Challenge": "b" * 64,
                            },
                        )
                        self.assertEqual(observed.status_code, 200, observed.text)
                        self.assertEqual(observed.json()["pod_uid"], "process-pod")
                        self.assertEqual(observed.json()["revision"], "process-revision")
                        self.assertTrue(observed.json()["database_healthy"])
                        self.assertTrue(observed.json()["scheduler_healthy"])
                        self.assertEqual(client.get("/livez").status_code, 200)
                        self.assertEqual(client.get("/api/evolve/memory/entities").status_code, 401)
                        self.assertEqual(client.get("/mcp").status_code, 404)
                    with psycopg.connect(dsn, autocommit=True) as connection:
                        deadline = time.monotonic() + 10
                        while True:
                            status = connection.execute(
                                "SELECT status FROM evolve_retention_jobs WHERE namespace_id=%s AND job_id=%s", (namespace, job_id)
                            ).fetchone()[0]
                            if status == "completed":
                                break
                            if status in {"failed", "cancelled"} or time.monotonic() >= deadline:
                                self.fail("Runtime did not complete durable retention job: " + status)
                            time.sleep(0.05)
                        count = connection.execute(
                            "SELECT count(*) FROM pg_stat_activity WHERE application_name=%s", (application_name,)
                        ).fetchone()[0]
                        self.assertEqual(count, 3)
                    process.terminate()
                    process.wait(timeout=15)
                    # Uvicorn re-raises the received signal after graceful
                    # shutdown; uv reports the POSIX 128 + SIGTERM status.
                    self.assertEqual(process.returncode, 143)
                    log.seek(0)
                    self.assertIn("Application shutdown complete", log.read())
                    with psycopg.connect(dsn, autocommit=True) as connection:
                        count = connection.execute(
                            "SELECT count(*) FROM pg_stat_activity WHERE application_name=%s", (application_name,)
                        ).fetchone()[0]
                        self.assertEqual(count, 0)
                finally:
                    if process.poll() is None:
                        process.kill()
                        process.wait(timeout=5)
                    with psycopg.connect(dsn, autocommit=True) as connection:
                        connection.execute(sql.SQL("DROP TABLE IF EXISTS {}").format(sql.Identifier("ns_" + namespace)))
                        connection.execute("DELETE FROM evolve_namespaces WHERE id=%s", (namespace,))
