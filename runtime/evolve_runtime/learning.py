"""One scoped service boundary shared by REST and MCP learning operations."""

from functools import partial
from typing import Annotated

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field

from .auth import AuthenticationError
from altk_evolve.preferences import MemoryDisabled


class LearningSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    enabled: bool = False
    allowed_profiles: list[Annotated[str, Field(min_length=1, pattern=r"\S")]] = Field(
        default_factory=list
    )
    input_ttl_seconds: int = Field(default=86400, ge=60, le=604800)
    max_attempts: int = Field(default=3, ge=1, le=10)
    lease_seconds: int = Field(default=60, ge=10, le=600)
    max_input_bytes: int = Field(default=1048576, ge=16384, le=4194304)
    poll_seconds: float = Field(default=1, ge=0.1, le=60)


class RevisionAction(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    expected_revision: int = Field(ge=1)


class LearningGateway:
    def __init__(
        self,
        *,
        service,
        pool,
        tenant,
        namespace,
        application_id,
        history_mode,
        auth_mode,
        settings,
        history=None,
        evidence=None,
    ):
        self.service, self.pool = service, pool
        self.history, self.evidence = history, evidence
        self.tenant, self.namespace, self.application_id = (
            tenant,
            namespace,
            application_id,
        )
        self.history_mode, self.auth_mode, self.settings = (
            history_mode,
            auth_mode,
            settings,
        )
        if not application_id.strip():
            raise ValueError("application_id is required")

    @property
    def supported(self):
        return (
            self.settings.enabled
            and (self.history_mode == "external" or self.history is not None)
            and self.service is not None
        )

    def capabilities(self, principal):
        operations = ["capabilities", "retrieve_user_facts"]
        if "evolve:write" in principal.permissions:
            operations.append("store_user_facts")
        if self.supported:
            operations += ["read_job", "list_jobs"]
            if "evolve:write" in principal.permissions:
                operations += [
                    "save_trajectory"
                    if self.history_mode == "managed"
                    else "learn_from_trajectory",
                    "cancel_job",
                    "retry_job",
                ]
        if hasattr(self, "management"):
            operations += self.management.available(principal)
        return {
            "history_mode": self.history_mode,
            "auth_mode": self.auth_mode,
            "operations": operations,
            "processing": {
                "durable_jobs": self.supported,
                "managed_history": self.history_mode == "managed"
                and self.history is not None,
            },
            "input_retention": {
                "max_age_seconds": self.settings.input_ttl_seconds,
                "storage": "postgresql",
                "purges_payload": self.supported,
                "encryption": "database_operator_responsibility",
            },
            "configured_profiles": self.settings.allowed_profiles,
            "openapi_url": "/api/evolve/openapi.json",
        }

    def scope(self, principal):
        from altk_evolve.learning import LearningScope

        return LearningScope(
            tenant_id=self.tenant,
            namespace_id=self.namespace,
            subject_id=principal.subject,
            application_id=self.application_id,
        )

    async def invoke(self, principal, operation, **arguments):
        if not self.supported:
            raise HTTPException(404, "Learning operation unavailable")
        required = "evolve:read" if operation in {"get", "list"} else "evolve:write"
        if required not in principal.permissions:
            raise HTTPException(403, "Access denied")
        scope = self.scope(principal)
        from altk_evolve.learning import (
            LearningConflict,
            LearningForbidden,
            LearningNotFound,
            LearningSubmission,
            LearningValidationError,
        )

        try:
            if operation == "submit":
                # The core owns identity validation and profile authorization.
                arguments["submission"] = LearningSubmission.model_validate(
                    arguments["submission"]
                )
            async with self.pool.borrow() as client:
                target = self.service
                method = operation
                if operation == "submit":
                    arguments["client"] = client
                    if hasattr(self, "management"):
                        submission = arguments["submission"]
                        submission = submission.model_copy(deep=True)
                        submission.processing_profile = (
                            submission.processing_profile.model_copy(
                                update={
                                    "id": self.management.profile_key(
                                        scope, submission.processing_profile.id
                                    )
                                }
                            )
                        )
                        arguments["submission"] = submission
                    if self.history_mode == "managed":
                        target, method = self.history, "save"
                result = await anyio.to_thread.run_sync(
                    partial(getattr(target, method), scope, **arguments),
                    abandon_on_cancel=False,
                )
        except MemoryDisabled:
            raise HTTPException(409, "Memory is disabled") from None
        except LearningNotFound:
            raise HTTPException(404, "Learning job not found") from None
        except LearningForbidden:
            raise HTTPException(403, "Access denied") from None
        except LearningConflict:
            raise HTTPException(
                409, "Learning operation conflicts with current state"
            ) from None
        except (LearningValidationError, ValueError):
            raise HTTPException(422, "Invalid learning request") from None
        if operation == "list":
            return [self.project(item) for item in result]
        return self.project(result)

    async def save(self, principal, request):
        if self.history_mode != "managed" or self.history is None:
            raise HTTPException(404, "Managed history unavailable")
        from .history import ManagedSave

        try:
            submission = ManagedSave.model_validate(request).submission(
                self.settings.allowed_profiles[0]
            )
        except (ValueError, IndexError):
            raise HTTPException(422, "Invalid managed history request") from None
        return await self.invoke(principal, "submit", submission=submission)

    @staticmethod
    def project(result):
        payload = (
            result.model_dump(mode="json")
            if hasattr(result, "model_dump")
            else dict(result)
        )
        # Never return transient input, provider errors or worker credentials,
        # even if a future core version adds fields to its internal result model.
        fields = {
            "job_id",
            "status",
            "accepted_at",
            "profile_id",
            "profile_revision",
            "batch",
            "input_expires_at",
            "deduplicated",
            "revision",
            "attempts",
            "max_attempts",
            "completed_processors",
            "result_refs",
            "result_status",
            "result_states",
            "evidence",
            "error_code",
            "finished_at",
        }
        view = {key: value for key, value in payload.items() if key in fields}
        view["status_url"] = "/api/evolve/learning-jobs/" + view["job_id"]
        return view


def request_identity(*, verifier, local_principal, gate):
    async def authenticate(request: Request):
        if {
            "tenant_id",
            "namespace_id",
            "user_id",
            "subject_id",
            "application_id",
            "agent_id",
        }.intersection(request.query_params):
            raise HTTPException(400, "Identity selectors are unsupported")
        authorization = request.headers.get("authorization", "")
        if local_principal is not None:
            if authorization:
                raise HTTPException(400, "Credentials unsupported in Local mode")
            principal = local_principal
        else:
            if not authorization.startswith("Bearer "):
                raise HTTPException(401, "Authentication required")
            try:
                principal = await anyio.to_thread.run_sync(
                    verifier.verify, authorization[7:], "evolve:read"
                )
            except AuthenticationError:
                raise HTTPException(403, "Access denied") from None
        if not gate.ready():
            raise HTTPException(503, "Runtime unavailable")
        return principal

    return authenticate


def install_learning_routes(app, *, gateway, authenticate):
    from fastapi.exceptions import RequestValidationError
    from starlette.responses import JSONResponse

    from .request_limits import LearningBodyLimit

    @app.exception_handler(RequestValidationError)
    async def invalid_request(request, exc):
        return JSONResponse({"detail": "Invalid request"}, status_code=422)

    app.add_middleware(LearningBodyLimit, max_bytes=gateway.settings.max_input_bytes)
    router = APIRouter(prefix="/api/evolve")
    principal_dependency = Depends(authenticate)

    @router.get("/capabilities")
    async def capabilities(principal=principal_dependency):
        return gateway.capabilities(principal)

    if gateway.supported:
        from altk_evolve.learning import LearningSubmission

        if gateway.history_mode == "managed":
            from .history import ManagedSave

            @router.post("/history/trajectories", status_code=202)
            async def save_trajectory(
                body: ManagedSave, principal=principal_dependency
            ):
                return await gateway.save(principal, body)
        else:

            @router.post("/learning-jobs", status_code=202)
            async def submit(body: LearningSubmission, principal=principal_dependency):
                return await gateway.invoke(principal, "submit", submission=body)

        @router.get("/learning-jobs")
        async def list_jobs(
            limit: int = 50, cursor: str | None = None, principal=principal_dependency
        ):
            if not 1 <= limit <= 100 or (
                cursor is not None and (not cursor.isdigit() or len(cursor) > 10)
            ):
                raise HTTPException(422, "Invalid pagination")
            offset = int(cursor or "0")
            items = await gateway.invoke(principal, "list", limit=limit, offset=offset)
            return {
                "items": items,
                "next_cursor": str(offset + limit) if len(items) == limit else None,
            }

        @router.get("/learning-jobs/{job_id}")
        async def read_job(job_id: str, principal=principal_dependency):
            return await gateway.invoke(principal, "get", job_id=job_id)

        @router.post("/learning-jobs/{job_id}/cancel")
        async def cancel_job(
            job_id: str, body: RevisionAction, principal=principal_dependency
        ):
            return await gateway.invoke(
                principal,
                "cancel",
                job_id=job_id,
                expected_revision=body.expected_revision,
            )

        @router.post("/learning-jobs/{job_id}/retry", status_code=202)
        async def retry_job(
            job_id: str, body: RevisionAction, principal=principal_dependency
        ):
            return await gateway.invoke(
                principal,
                "retry",
                job_id=job_id,
                expected_revision=body.expected_revision,
            )

    app.include_router(router)

    @app.get("/api/evolve/openapi.json", include_in_schema=False)
    async def deployment_openapi(principal=principal_dependency):
        from copy import deepcopy

        schema = deepcopy(app.openapi())
        # Existing management writes are intentionally closed in this host.
        for path, methods in list(schema["paths"].items()):
            if (
                path.startswith("/api/evolve/manage/")
                and "evolve:admin" not in principal.permissions
            ):
                del schema["paths"][path]
                continue
            if path.startswith("/api/evolve/actions/"):
                operation = getattr(gateway, "management", None)
                name = path.rsplit("/", 1)[-1]
                if operation is not None and name not in operation.available(principal):
                    del schema["paths"][path]
                continue
            if "evolve:write" not in principal.permissions:
                for method in list(methods):
                    if method not in {"get", "head", "parameters"}:
                        del methods[method]
            if path.startswith("/api/evolve/manage/"):
                for method in list(methods):
                    if method not in {"get", "head", "parameters"}:
                        del methods[method]
        if gateway.auth_mode == "OIDC":
            schema.setdefault("components", {}).setdefault("securitySchemes", {})[
                "BearerAuth"
            ] = {"type": "http", "scheme": "bearer", "bearerFormat": "JWT"}
            schema["security"] = [{"BearerAuth": []}]
        return schema
