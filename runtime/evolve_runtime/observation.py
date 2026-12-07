"""Private controller observation; separate from end-user OIDC authorization."""

import hashlib
import hmac
import re
from importlib.metadata import version

from fastapi import HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field


class ObservationIdentity(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    revision: str = Field(min_length=1)
    binding_id: str = Field(min_length=1)
    image: str = Field(min_length=1)
    pod_uid: str = Field(min_length=1)


def controller_token(password):
    return hmac.new(password.encode(), b"evolve-runtime-observation-v1", hashlib.sha256).hexdigest()


def install_observation(app, *, identity, password, pool, scheduler_healthy=lambda: False):
    # Compute once: mounted credentials must never change the identity of a
    # running process. Resume starts new pods with a different credential epoch.
    token = controller_token(password)
    runtime_version = version("altk-evolve-operator-runtime")
    evolve_version = version("altk-evolve-core")

    @app.get("/internal/status", include_in_schema=False)
    def observe(request: Request):
        supplied = request.headers.get("authorization", "")
        if not hmac.compare_digest(supplied.encode(), ("Bearer " + token).encode()):
            raise HTTPException(403, "Access denied")
        nonce = request.headers.get("x-evolve-challenge", "")
        if not re.fullmatch(r"[0-9a-f]{64}", nonce):
            raise HTTPException(400, "Invalid observation challenge")
        return JSONResponse(
            {
                **identity.model_dump(),
                "challenge": nonce,
                "version": runtime_version,
                "evolve_version": evolve_version,
                "initialized": bool(pool.clients),
                "database_healthy": pool.ready(),
                "scheduler_healthy": scheduler_healthy(),
            },
            headers={"Cache-Control": "no-store"},
        )
