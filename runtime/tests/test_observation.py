import unittest
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from evolve_runtime.observation import ObservationIdentity, controller_token, install_observation


class ObservationTests(unittest.TestCase):
    def test_private_observation_binds_challenge_identity_and_health(self):
        app = FastAPI()
        pool = SimpleNamespace(clients=[object()], ready=lambda: True)
        identity = ObservationIdentity(revision="rev", binding_id="binding", image="image", pod_uid="pod")
        with patch("evolve_runtime.observation.version", side_effect=["0.0.0", "1.8.0"]):
            install_observation(app, identity=identity, password="test-password", pool=pool)
        with TestClient(app) as http:
            self.assertEqual(http.get("/internal/status").status_code, 403)
            headers = {"Authorization": "Bearer " + controller_token("test-password")}
            self.assertEqual(http.get("/internal/status", headers=headers).status_code, 400)
            headers["X-Evolve-Challenge"] = "a" * 64
            result = http.get("/internal/status", headers=headers)
            self.assertEqual(result.status_code, 200)
            data = result.json()
            self.assertEqual(data["challenge"], "a" * 64)
            self.assertEqual(data["pod_uid"], "pod")
            self.assertEqual(data["version"], "0.0.0")
            self.assertTrue(data["database_healthy"])
            self.assertFalse(data["scheduler_healthy"])
            self.assertEqual(result.headers["Cache-Control"], "no-store")
            pool.ready = lambda: False
            self.assertFalse(http.get("/internal/status", headers=headers).json()["database_healthy"])
            headers["Authorization"] = "Bearer " + controller_token("old-password")
            self.assertEqual(http.get("/internal/status", headers=headers).status_code, 403)
            self.assertNotIn("test-password", result.text)
