"""Transport/auth contract tests use actual core schemas and a scoped fake service."""

import json
from contextlib import asynccontextmanager
from dataclasses import asdict
from datetime import UTC, datetime
from uuid import uuid4

import pytest
import test_auth
from evolve_runtime.auth import Principal
from evolve_runtime.learning import (
    LearningGateway,
    LearningSettings,
    install_learning_routes,
    request_identity,
)
from evolve_runtime.mcp import build_mcp
from evolve_runtime.pool import ClientPool
from fastapi import FastAPI
from fastapi.testclient import TestClient

pytestmark = pytest.mark.unit


def submission(identity="event-1"):
    return {
        "submission_id": identity,
        "trajectory": {
            "messages": [{"role": "user", "content": "synthetic secret preference"}],
            "batch": {
                "source": "fixture",
                "conversation_id": "conversation",
                "batch_id": identity,
            },
        },
        "processing_profile": {"id": "allowed"},
        "evidence": {
            "source_id": "fixture",
            "conversation_id": "conversation",
            "event_ids": [identity],
            "source_revision": "1",
            "content_digest": "a" * 64,
            "source_ref": "fixture:conversation",
        },
    }


class Client:
    def __init__(self):
        self.backend = self

    def ensure_namespace(self, namespace):
        pass

    def ready(self):
        return True

    def close(self):
        pass


class Service:
    def __init__(self):
        self.jobs, self.receipts, self.scopes = {}, {}, []

    def submit(self, scope, submission, *, client):
        from altk_evolve.learning import LearningConflict, LearningForbidden

        self.scopes.append(scope)
        if submission.processing_profile.id != "allowed":
            raise LearningForbidden()
        key = (scope.key, submission.submission_id)
        data = submission.model_dump(mode="json")
        if key in self.receipts:
            job_id, original = self.receipts[key]
            if data != original:
                raise LearningConflict()
            return {**self.jobs[(scope.key, job_id)], "deduplicated": True}
        job_id = str(uuid4())
        stamp = datetime.now(UTC).isoformat()
        view = {
            "job_id": job_id,
            "status": "queued",
            "accepted_at": stamp,
            "profile_id": "allowed",
            "profile_revision": 1,
            "batch": data["trajectory"]["batch"],
            "input_expires_at": stamp,
            "deduplicated": False,
            "revision": 1,
            "attempts": 0,
            "max_attempts": 3,
            "completed_processors": [],
            "result_refs": [],
            "error_code": None,
            "finished_at": None,
            "payload": "must never leave core",
            "worker_id": "private-worker",
        }
        self.jobs[(scope.key, job_id)] = view
        self.receipts[key] = job_id, data
        return view

    def get(self, scope, job_id):
        from altk_evolve.learning import LearningNotFound

        try:
            return self.jobs[(scope.key, job_id)]
        except KeyError:
            raise LearningNotFound() from None

    def list(self, scope, *, limit, offset):
        return [job for (key, _), job in self.jobs.items() if key == scope.key][
            offset : offset + limit
        ]

    def cancel(self, scope, job_id, expected_revision):
        from altk_evolve.learning import LearningConflict

        job = self.get(scope, job_id)
        if expected_revision != job["revision"]:
            raise LearningConflict()
        job.update(status="cancelled", revision=job["revision"] + 1)
        return job

    def retry(self, scope, job_id, expected_revision):
        from altk_evolve.learning import LearningConflict

        job = self.get(scope, job_id)
        if expected_revision != job["revision"]:
            raise LearningConflict()
        job.update(status="queued", revision=job["revision"] + 1)
        return job


@pytest.fixture
def host(request):
    auth_mode, history_mode = getattr(request, "param", ("OIDC", "external"))
    test_auth.AuthTests.setUpClass()
    auth = test_auth.AuthTests()
    auth.setUp()
    pool = ClientPool(Client, "namespace", size=2)
    service = Service()
    local = (
        Principal("local-person", frozenset({"evolve:read", "evolve:write"}))
        if auth_mode == "Local"
        else None
    )
    gateway = LearningGateway(
        service=service,
        pool=pool,
        tenant="tenant-a",
        namespace="namespace",
        application_id="configured-app",
        history_mode=history_mode,
        auth_mode=auth_mode,
        settings=LearningSettings(
            enabled=history_mode == "external", allowed_profiles=["allowed"]
        ),
    )
    mcp_app, secured = build_mcp(
        namespace="namespace",
        verifier=auth.verifier,
        pool=pool,
        local_principal=local,
        learning=gateway,
    )

    @asynccontextmanager
    async def lifespan(app):
        await pool.start()
        try:
            async with mcp_app.lifespan(mcp_app):
                yield
        finally:
            await pool.close()
            auth.doCleanups()

    app = FastAPI(lifespan=lifespan, docs_url=None, openapi_url=None)
    install_learning_routes(
        app,
        gateway=gateway,
        authenticate=request_identity(
            verifier=auth.verifier, local_principal=local, gate=pool
        ),
    )
    app.mount("/mcp", secured)
    with TestClient(app) as http:
        yield http, auth, gateway, service


def headers(auth, subject="alice", permissions="evolve:read evolve:write"):
    return {
        "Authorization": "Bearer " + auth.token({"sub": subject, "scope": permissions})
    }


def rpc(http, hdr, method, params=None):
    response = http.post(
        "/mcp/",
        headers={"Accept": "application/json, text/event-stream", **hdr},
        json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
    )
    assert response.status_code == 200, response.text
    return response.json()["result"]


def test_rest_scope_retry_cancel_and_no_payload_leak(host):
    http, auth, _gateway, service = host
    hdr = headers(auth)
    response = http.post("/api/evolve/learning-jobs", headers=hdr, json=submission())
    assert response.status_code == 202, response.text
    job = response.json()
    assert "payload" not in job and "worker_id" not in job
    assert "synthetic secret" not in response.text
    assert asdict(service.scopes[0]) == {
        "tenant_id": "tenant-a",
        "namespace_id": "namespace",
        "subject_id": "alice",
        "application_id": "configured-app",
    }
    assert http.post(
        "/api/evolve/learning-jobs", headers=hdr, json=submission()
    ).json()["deduplicated"]
    changed = submission()
    changed["trajectory"]["messages"][0]["content"] = "changed"
    assert (
        http.post("/api/evolve/learning-jobs", headers=hdr, json=changed).status_code
        == 409
    )
    url = job["status_url"]
    for suffix in ("", "/cancel", "/retry"):
        response = (
            http.get(url, headers=headers(auth, "bob"))
            if not suffix
            else http.post(
                url + suffix,
                headers=headers(auth, "bob"),
                json={"expected_revision": 1},
            )
        )
        assert response.status_code == 404
    assert (
        http.get("/api/evolve/learning-jobs", headers=headers(auth, "bob")).json()[
            "items"
        ]
        == []
    )
    assert (
        http.post(
            url + "/cancel", headers=hdr, json={"expected_revision": 999}
        ).status_code
        == 409
    )
    assert (
        http.post(url + "/cancel", headers=hdr, json={"expected_revision": 1}).json()[
            "status"
        ]
        == "cancelled"
    )
    assert (
        http.post(url + "/retry", headers=hdr, json={"expected_revision": 2}).json()[
            "status"
        ]
        == "queued"
    )


def test_mcp_and_rest_share_identity_and_permissions(host):
    http, auth, _, _ = host
    result = rpc(
        http,
        headers(auth),
        "tools/call",
        {"name": "learn_from_trajectory", "arguments": {"submission": submission()}},
    )
    assert not result.get("isError"), result
    job = json.loads(result["content"][0]["text"])
    assert (
        http.get(job["status_url"], headers=headers(auth)).json()["job_id"]
        == job["job_id"]
    )
    foreign = rpc(
        http,
        headers(auth, "bob"),
        "tools/call",
        {"name": "read_job", "arguments": {"job_id": job["job_id"]}},
    )
    assert foreign.get("isError")
    read_only = headers(auth, permissions="evolve:read")
    tools = rpc(http, read_only, "tools/list")["tools"]
    assert "learn_from_trajectory" not in {tool["name"] for tool in tools}
    assert "store_user_facts" not in {tool["name"] for tool in tools}
    denied = rpc(
        http,
        read_only,
        "tools/call",
        {
            "name": "learn_from_trajectory",
            "arguments": {"submission": submission("event-2")},
        },
    )
    assert denied.get("isError")
    assert (
        http.post(
            "/api/evolve/learning-jobs", headers=read_only, json=submission("event-2")
        ).status_code
        == 403
    )


@pytest.mark.parametrize(
    "host",
    [(a, h) for a in ("OIDC", "Local") for h in ("external", "managed")],
    indirect=True,
)
def test_mode_discovery_and_direct_enforcement(host):
    http, auth, gateway, _ = host
    hdr = headers(auth) if gateway.auth_mode == "OIDC" else {}
    capabilities = http.get("/api/evolve/capabilities", headers=hdr).json()
    tools = {tool["name"] for tool in rpc(http, hdr, "tools/list")["tools"]}
    schema = http.get("/api/evolve/openapi.json", headers=hdr).json()
    assert ("security" in schema) == (gateway.auth_mode == "OIDC")
    enabled = gateway.history_mode == "external"
    assert ("learn_from_trajectory" in tools) == enabled
    assert ("learn_from_trajectory" in capabilities["operations"]) == enabled
    assert ("/api/evolve/learning-jobs" in schema["paths"]) == enabled
    assert "save_trajectory" not in tools
    direct = http.post("/api/evolve/learning-jobs", headers=hdr, json=submission())
    assert direct.status_code == (202 if enabled else 404)
    if not enabled:
        assert rpc(
            http,
            hdr,
            "tools/call",
            {
                "name": "learn_from_trajectory",
                "arguments": {"submission": submission()},
            },
        ).get("isError")
    if gateway.auth_mode == "Local":
        assert (
            http.get("/api/evolve/capabilities", headers=headers(auth)).status_code
            == 400
        )
    else:
        assert http.get("/api/evolve/capabilities").status_code == 401


def test_identity_profile_input_limits_and_sanitized_validation(host):
    http, auth, _, _ = host
    for key in ("user_id", "application_id", "namespace_id"):
        body = submission()
        body[key] = "mallory"
        response = http.post(
            "/api/evolve/learning-jobs", headers=headers(auth), json=body
        )
        assert response.status_code == 422
        assert "synthetic secret" not in response.text
    assert (
        http.get(
            "/api/evolve/learning-jobs?namespace_id=foreign", headers=headers(auth)
        ).status_code
        == 400
    )
    body = submission()
    body["trajectory"]["metadata"] = {"user_id": "mallory"}
    assert (
        http.post(
            "/api/evolve/learning-jobs", headers=headers(auth), json=body
        ).status_code
        == 422
    )
    body = submission()
    body["processing_profile"]["id"] = "foreign-profile"
    assert (
        http.post(
            "/api/evolve/learning-jobs", headers=headers(auth), json=body
        ).status_code
        == 403
    )
    assert (
        http.post(
            "/api/evolve/learning-jobs", headers=headers(auth), content=b"x" * 1048577
        ).status_code
        == 413
    )
    assert (
        http.get(
            "/api/evolve/learning-jobs?cursor=-1", headers=headers(auth)
        ).status_code
        == 422
    )
