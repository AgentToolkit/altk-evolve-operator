import json
import time
import unittest
from contextlib import asynccontextmanager

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import APIRouter, Depends
from fastapi.testclient import TestClient

from evolve_runtime.auth import AuthenticationError, OIDCVerifier
from evolve_runtime.host import build_app


class AuthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.other = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def setUp(self):
        self.now = 100.0
        self.active_key = self.key
        self.kid = "key1"
        self.down = False
        self.calls = []
        self.verifier = OIDCVerifier("https://issuer.example", ["evolve"], "tenant-a",
                                     transport=httpx.MockTransport(self.respond), clock=lambda: self.now)
        self.addCleanup(self.verifier.close)

    def respond(self, request):
        self.calls.append(str(request.url))
        if self.down:
            return httpx.Response(503)
        if request.url.path.endswith("openid-configuration"):
            return httpx.Response(200, json={"issuer": "https://issuer.example", "jwks_uri": "https://issuer.example/keys"})
        jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(self.active_key.public_key()))
        return httpx.Response(200, json={"keys": [{**jwk, "kid": self.kid, "use": "sig", "alg": "RS256"}]})

    def token(self, changes=None, headers=None, key=None):
        claims = dict(iss="https://issuer.example", aud="evolve", sub="alice", exp=int(time.time())+120,
                      evolve_tenant="tenant-a", scope="evolve:read evolve:write")
        claims.update(changes or {})
        return jwt.encode(claims, key or self.key, algorithm="RS256", headers=headers or {"kid": "key1"})

    def test_claims_and_signature_fail_closed(self):
        self.assertEqual(self.verifier.verify(self.token(), "evolve:read").subject, "alice")
        for changes in ({"iss": "https://evil.example"}, {"aud": "other"}, {"exp": 1},
                        {"sub": ""}, {"sub": "default_user"}, {"evolve_tenant": "tenant-b"},
                        {"scope": "evolve:admin"}, {"scope": ["evolve:read"]}):
            with self.subTest(changes=changes), self.assertRaises(AuthenticationError):
                self.verifier.verify(self.token(changes), "evolve:read")
        with self.assertRaises(AuthenticationError):
            self.verifier.verify(self.token(key=self.other), "evolve:read")

    def test_no_token_url_fetch(self):
        with self.assertRaises(AuthenticationError):
            self.verifier.verify(self.token(headers={"kid": "key1", "jku": "https://evil.example"}), "evolve:read")
        self.assertEqual(self.calls, [])

    def test_rotation_and_bounded_outage_cache(self):
        self.verifier.verify(self.token(), "evolve:read")
        self.down = True
        self.verifier.verify(self.token(), "evolve:read")
        self.now += 301
        with self.assertRaises(AuthenticationError):
            self.verifier.verify(self.token(), "evolve:read")
        self.down = False
        self.now += 11
        self.active_key, self.kid = self.other, "key2"
        self.verifier.verify(self.token(key=self.other, headers={"kid": "key2"}), "evolve:read")
        with self.assertRaises(AuthenticationError):
            self.verifier.verify(self.token(), "evolve:read")

    def test_unknown_key_refresh_is_rate_limited(self):
        self.verifier.verify(self.token(), "evolve:read")
        count = len(self.calls)
        for _ in range(5):
            with self.assertRaises(AuthenticationError):
                self.verifier.verify(self.token(headers={"kid": "unknown"}), "evolve:read")
        self.assertEqual(len(self.calls), count)

    def test_host_scope_gate_and_no_legacy_routes(self):
        def builder(*, client_dependency, scope_dependency):
            router = APIRouter()
            @router.get("/memory/entities")
            def scope(scope=Depends(scope_dependency)):
                return scope
            @router.get("/manage/retention/policies")
            def admin(scope=Depends(scope_dependency)):
                return scope
            @router.post("/manage/retention/policies")
            def change(scope=Depends(scope_dependency)):
                return scope
            return router
        class Gate:
            available = True
            def ready(self): return self.available
        @asynccontextmanager
        async def lifespan(app): yield
        gate = Gate()
        app = build_app(client=object(), namespace="tenant-namespace", verifier=self.verifier,
                        gate=gate, lifespan=lifespan, router_builder=builder, scope_type=lambda **kw: kw)
        with TestClient(app) as client:
            headers = {"Authorization": "Bearer " + self.token(), "X-User-ID": "mallory"}
            response = client.get("/api/evolve/memory/entities", headers=headers)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["user_id"], "alice")
            self.assertEqual(response.json()["namespace_id"], "tenant-namespace")
            self.assertEqual(client.get("/api/evolve/memory/entities?user_id=mallory", headers=headers).status_code, 400)
            self.assertEqual(client.get("/api/evolve/manage/retention/policies", headers=headers).status_code, 403)
            for path in ("/mcp", "/docs", "/openapi.json", "/dashboard"):
                self.assertEqual(client.get(path).status_code, 404)
            gate.available = False
            self.assertEqual(client.get("/api/evolve/memory/entities", headers=headers).status_code, 503)

if __name__ == "__main__": unittest.main()
