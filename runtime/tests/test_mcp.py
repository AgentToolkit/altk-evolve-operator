"""Signed OIDC and real native MCP handlers over streamable HTTP.

Filesystem persistence and deterministic extraction keep this suite offline;
PostgreSQL/model acceptance is a separate deployment gate.
"""
import json
import os
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import test_auth
from evolve_runtime.mcp import build_mcp
from evolve_runtime.pool import ClientPool

pytestmark = pytest.mark.unit


@pytest.fixture
def service(tmp_path, monkeypatch, request):
    from altk_evolve.config.evolve import EvolveConfig
    from altk_evolve.config.filesystem import FilesystemSettings
    from altk_evolve.frontend.client.evolve_client import EvolveClient
    from altk_evolve.frontend.mcp import mcp_server

    test_auth.AuthTests.setUpClass()
    auth = test_auth.AuthTests()
    auth.setUp()
    monkeypatch.setattr(mcp_server, "extract_facts_from_messages", lambda messages: [messages[0]["content"]])
    config = EvolveConfig(backend="filesystem", settings=FilesystemSettings(data_dir=str(tmp_path)))
    namespace = "private"
    factory = lambda: EvolveClient(config)
    cleanup = None
    if getattr(request, "param", None) == "Postgres":
        dsn = os.environ.get("EVOLVE_TEST_SCHEDULE_POSTGRES_DSN")
        if not dsn:
            pytest.skip("requires disposable pgvector")
        import numpy as np
        from psycopg.conninfo import conninfo_to_dict
        from altk_evolve.config.postgres import PostgresDBSettings
        from evolve_runtime.client import build_postgres_client

        class Embeddings:
            def get_sentence_embedding_dimension(self):
                return 3

            def encode(self, text):
                return np.array([1.0, 0.0, 0.0])

        monkeypatch.setattr("altk_evolve.backend.postgres.get_embedding_model", lambda *args, **kwargs: Embeddings())
        config = EvolveConfig(backend="postgres", settings=PostgresDBSettings(**conninfo_to_dict(dsn)))
        namespace = "mcp_" + uuid.uuid4().hex
        factory = lambda: build_postgres_client(config)
        cleanup = factory()
    pool = ClientPool(factory, namespace, size=2)
    from evolve_runtime.auth import Principal
    local = Principal("local-person", frozenset({"evolve:read", "evolve:write"})) if getattr(request, "param", None) == "Local" else None
    mcp_app, secured = build_mcp(namespace=namespace, verifier=auth.verifier, pool=pool, local_principal=local)

    @asynccontextmanager
    async def lifespan(app):
        await pool.start()
        try:
            async with mcp_app.lifespan(mcp_app):
                yield
        finally:
            await pool.close()
            auth.doCleanups()
            if cleanup is not None:
                cleanup.delete_namespace(namespace)
                cleanup.backend.close()

    app = FastAPI(lifespan=lifespan)
    app.mount("/mcp", secured)
    with TestClient(app) as http:
        yield http, auth, pool
    assert not pool.clients
    assert not pool.ready()


def rpc(http, auth, method, params=None, claims=None, **headers):
    return http.post("/mcp/", json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
                     headers={"Authorization": "Bearer " + auth.token(claims),
                              "Accept": "application/json, text/event-stream", **headers})


def call(http, auth, tool, arguments, claims=None):
    response = rpc(http, auth, "tools/call", {"name": tool, "arguments": arguments}, claims)
    assert response.status_code == 200, response.text
    return response.json()["result"]


def payload(result):
    assert not result.get("isError"), result
    return json.loads(result["content"][0]["text"])


def test_discovery_authentication_and_identity_rejection(service):
    http, auth, pool = service
    assert http.post("/mcp/", json={}).status_code == 401
    for claims in ({"evolve_tenant": "other"}, {"aud": "other"}, {"exp": 1}):
        assert rpc(http, auth, "tools/list", claims=claims).status_code == 403
    initialized = rpc(http, auth, "initialize", {"protocolVersion": "2025-03-26", "capabilities": {},
                                                 "clientInfo": {"name": "test", "version": "1"}})
    assert initialized.status_code == 200, initialized.text
    tools = rpc(http, auth, "tools/list").json()["result"]["tools"]
    assert {tool["name"] for tool in tools} == {"store_user_facts", "retrieve_user_facts"}
    for tool in tools:
        assert not {"user_id", "namespace_id", "metadata", "agent_id"} & tool["inputSchema"]["properties"].keys()
    for key in ("user_id", "namespace_id", "agent_id", "metadata"):
        result = call(http, auth, "store_user_facts", {"message": "private", key: "bob"})
        assert result.get("isError"), result
    assert call(http, auth, "store_user_facts", {"message": "private"}, {"scope": "evolve:read"}).get("isError")
    assert payload(call(http, auth, "retrieve_user_facts", {}))["matched_count"] == 0
    pool.stop_admission()
    assert rpc(http, auth, "tools/list").status_code == 503


def test_save_recall_concurrent_users_and_no_default_fallback(service):
    http, auth, _ = service
    for user in ("alice", "bob"):
        result = call(http, auth, "store_user_facts", {"message": f"{user} prefers green tea"}, {"sub": user})
        assert payload(result)["stored_count"] == 1

    def read(user):
        response = rpc(http, auth, "tools/call", {"name": "retrieve_user_facts", "arguments": {}},
                       {"sub": user}, **{"X-User-ID": "bob", "X-Namespace-ID": "other"})
        return payload(response.json()["result"])

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(read, ("alice", "bob")))
    for user, result in zip(("alice", "bob"), results):
        assert result["user_id"] == user
        assert result["matched_count"] == 1
        assert result["categories"]["misc"][0]["content"] == f"{user} prefers green tea"
    assert read("charlie")["matched_count"] == 0


@pytest.mark.parametrize("service", ["Local"], indirect=True)
def test_explicit_local_mode_uses_only_configured_identity(service):
    http, auth, _ = service
    def local_call(name, arguments):
        response = http.post("/mcp/", json={"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                            "params": {"name": name, "arguments": arguments}},
                            headers={"Accept": "application/json, text/event-stream", "X-User-ID": "mallory"})
        assert response.status_code == 200, response.text
        return response.json()["result"]
    assert payload(local_call("store_user_facts", {"message": "Local person prefers tea"}))["stored_count"] == 1
    result = payload(local_call("retrieve_user_facts", {}))
    assert result["user_id"] == "local-person"
    assert result["matched_count"] == 1
    assert local_call("retrieve_user_facts", {"user_id": "mallory"}).get("isError")
    assert rpc(http, auth, "tools/list").status_code == 400


def test_runtime_auth_configuration_has_no_implicit_local_fallback():
    from evolve_runtime.__main__ import RuntimeSettings
    base = {"namespace": "memory", "instance_id": "instance", "postgres_secret": "/unused"}
    with pytest.raises(ValueError):
        RuntimeSettings(**base)
    with pytest.raises(ValueError):
        RuntimeSettings(**base, auth_mode="Local")
    assert RuntimeSettings(**base, auth_mode="Local", local_user_id="person").auth_mode == "Local"
    assert RuntimeSettings(**base, issuer="https://issuer.example", audiences=["memory"]).auth_mode == "OIDC"


@pytest.mark.integration
@pytest.mark.parametrize("service", ["Postgres"], indirect=True)
def test_postgres_mcp_save_recall_two_users(service):
    test_save_recall_concurrent_users_and_no_default_fallback(service)
