import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from pydantic import ValidationError
from evolve_runtime.__main__ import DatabaseCredentials, RuntimeSettings, load_application


class ConfigurationTests(unittest.TestCase):
    def test_credentials_require_explicit_database_and_reject_provisioning_options(self):
        credentials = dict(host="db", dbname="memory", user="runtime", password="not-a-real-password")
        self.assertNotIn(credentials["password"], repr(DatabaseCredentials(**credentials)))
        with self.assertRaises(ValidationError):
            DatabaseCredentials(**credentials, auto_create_db=True)
        with self.assertRaises(ValidationError):
            DatabaseCredentials(host="db", user="runtime", password="secret")

    def test_settings_bound_concurrency(self):
        config = dict(
            namespace="memory",
            instance_id="instance",
            issuer="https://issuer.example",
            audiences=["evolve"],
            postgres_secret="/run/secrets/postgres.json",
        )
        self.assertEqual(RuntimeSettings(**config).concurrency, 4)
        for concurrency in (0, 33):
            with self.assertRaises(ValidationError):
                RuntimeSettings(**config, concurrency=concurrency)

    def test_loader_selects_provisioned_postgres_and_preserves_secret(self):
        with TemporaryDirectory() as directory:
            secret = Path(directory) / "credentials.json"
            secret.write_text(json.dumps(dict(host="db", dbname="memory", user="runtime", password=" a secret\n")))
            config = Path(directory) / "runtime.json"
            config.write_text(
                json.dumps(
                    dict(
                        namespace="memory",
                        instance_id="instance",
                        issuer="https://issuer.example",
                        audiences=["evolve"],
                        postgres_secret=str(secret),
                    )
                )
            )
            with patch("evolve_runtime.application.create_application") as factory:
                load_application(config)
            kwargs = factory.call_args.kwargs
            self.assertEqual(kwargs["config"].backend, "postgres")
            self.assertFalse(kwargs["config"].settings.auto_create_db)
            self.assertEqual(kwargs["config"].settings.password, " a secret\n")
