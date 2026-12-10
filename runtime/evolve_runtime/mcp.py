"""Restricted ALTK-Evolve MCP tools with host-owned identity and client lifetime."""

from functools import partial

import anyio
from fastapi import HTTPException
from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from fastmcp.server.dependencies import get_http_request
from fastmcp.server.middleware import Middleware
from starlette.responses import JSONResponse

from .auth import AuthenticationError


class AuthenticatedMCP:
    """Authenticate every HTTP request, including initialization and discovery.

    Stateless transport prevents a session established by one principal from
    being reused by another. Tool scopes are checked again before pool admission.
    """

    def __init__(self, app, verifier, pool, local_principal=None):
        self.app, self.verifier, self.pool = app, verifier, pool
        self.local_principal = local_principal

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope["headers"])
        token = headers.get(b"authorization", b"").decode("latin1")
        if self.local_principal is not None:
            if token:
                return await JSONResponse(
                    {"detail": "Credentials unsupported in Local mode"}, status_code=400
                )(scope, receive, send)
            principal = self.local_principal
        else:
            if not token.startswith("Bearer "):
                return await JSONResponse(
                    {"detail": "Authentication required"}, status_code=401
                )(scope, receive, send)
            try:
                principal = await anyio.to_thread.run_sync(
                    self.verifier.verify, token[7:], "evolve:read"
                )
            except AuthenticationError:
                return await JSONResponse({"detail": "Access denied"}, status_code=403)(
                    scope, receive, send
                )
        if not self.pool.ready():
            return await JSONResponse(
                {"detail": "Runtime unavailable"}, status_code=503
            )(scope, receive, send)
        scope.setdefault("state", {})["evolve_principal"] = principal
        await self.app(scope, receive, send)


def build_mcp(*, namespace, verifier, pool, local_principal=None, learning=None):
    server = FastMCP("ALTK-Evolve memory", strict_input_validation=True)
    write_tools = {
        "store_user_facts",
        "learn_from_trajectory",
        "save_trajectory",
        "cancel_job",
        "retry_job",
    }

    class AuthorizedDiscovery(Middleware):
        async def on_list_tools(self, context, call_next):
            available = await call_next(context)
            principal = get_http_request().state.evolve_principal
            return [
                tool
                for tool in available
                if (
                    tool.name not in write_tools
                    or "evolve:write" in principal.permissions
                )
                and (
                    learning is None
                    or not hasattr(learning, "management")
                    or tool.name not in learning.management.operations
                    or tool.name in learning.management.available(principal)
                )
            ]

    server.add_middleware(AuthorizedDiscovery())

    async def invoke(name, permission, **arguments):
        principal = get_http_request().state.evolve_principal
        if permission not in principal.permissions:
            raise ToolError("Access denied")

        def run(client):
            # Reuse the native MCP handlers, including extraction, hooks and
            # exact-user retrieval. Never initialize the upstream singleton.
            from altk_evolve.frontend.mcp import mcp_server
            from altk_evolve.frontend.services.context import injected_client

            from .host import PersonalMemoryClient

            if learning:
                from .admin import preferences
                from altk_evolve.preferences import MemoryDisabled

                try:
                    preferences(client).require_enabled(learning.scope(principal))
                except MemoryDisabled:
                    if name == "retrieve_user_facts":
                        import json

                        return json.dumps(
                            {"text": "", "entity_ids": [], "memory_disabled": True}
                        )
                    raise ToolError("Memory is disabled") from None

            scoped = (
                PersonalMemoryClient(client, learning.application_id)
                if learning
                else client
            )
            token = injected_client.set(scoped)
            try:
                handler = getattr(mcp_server, name)
                return handler(
                    user_id=principal.subject, namespace_id=namespace, **arguments
                )
            finally:
                injected_client.reset(token)

        async with pool.borrow() as client:
            # Do not abandon the worker on cancellation: a borrowed database
            # connection must not return to the pool while still being used.
            return await anyio.to_thread.run_sync(
                partial(run, client), abandon_on_cancel=False
            )

    @server.tool()
    async def store_user_facts(
        message: str, enable_conflict_resolution: bool = False
    ) -> str:
        """Extract and save personal facts for the authenticated user."""
        if not message.strip() or len(message) > 100_000:
            raise ToolError("message must contain 1 to 100000 characters")
        import json

        metadata = (
            json.dumps({"agent_id": learning.application_id}) if learning else None
        )
        return await invoke(
            "store_user_facts",
            "evolve:write",
            message=message,
            metadata=metadata,
            enable_conflict_resolution=enable_conflict_resolution,
        )

    @server.tool()
    async def retrieve_user_facts(
        query: str | None = None,
        limit: int = 5,
        include_scores: bool = False,
        min_similarity: float | None = None,
    ) -> str:
        """Recall personal facts belonging only to the authenticated user.

        Supply a task-specific query. include_scores returns cosine similarity,
        not confidence; min_similarity rejects weaker matches with no fallback.
        Scored options require a query. limit is a maximum, not a target count.
        """
        if not 1 <= limit <= 100 or (query is not None and len(query) > 10_000):
            raise ToolError("limit must be 1 to 100 and query at most 10000 characters")
        options = {}
        if include_scores or min_similarity is not None:
            import math

            if not query or not query.strip():
                raise ToolError("Scored retrieval requires a nonblank query")
            if min_similarity is not None and (
                not math.isfinite(min_similarity) or not -1 <= min_similarity <= 1
            ):
                raise ToolError("min_similarity must be finite and between -1 and 1")
            options = {
                "include_scores": include_scores,
                "min_similarity": min_similarity,
            }
        return await invoke(
            "retrieve_user_facts", "evolve:read", query=query, limit=limit, **options
        )

    if learning is not None:

        @server.tool()
        async def capabilities() -> dict:
            """Describe this deployment's supported, authorized memory operations."""
            return learning.capabilities(get_http_request().state.evolve_principal)

        if learning.supported:
            from altk_evolve.learning import LearningSubmission

            async def learning_call(operation, **arguments):
                try:
                    return await learning.invoke(
                        get_http_request().state.evolve_principal,
                        operation,
                        **arguments,
                    )
                except HTTPException as exc:
                    raise ToolError(exc.detail) from None

            if learning.history_mode == "managed":

                @server.tool()
                async def save_trajectory(
                    conversation_id: str,
                    request_id: str,
                    messages: list[dict],
                    event_ids: list[str] | None = None,
                    context_messages: list[dict] | None = None,
                    context_event_ids: list[str] | None = None,
                    batch_id: str | None = None,
                    processing_profile: str | None = None,
                    profile_revision: int | None = None,
                    outcome: dict | None = None,
                    tools: list[dict] | None = None,
                    conversation_url: str | None = None,
                ) -> dict:
                    """Store conversation history in Evolve and accept durable learning. Reuse request_id for retries; event IDs and outcome are optional. Evolve derives evidence identity and never infers success."""
                    arguments = dict(
                        conversation_id=conversation_id,
                        conversation_url=conversation_url,
                        request_id=request_id,
                        messages=messages,
                        event_ids=event_ids,
                        context_messages=context_messages or [],
                        context_event_ids=context_event_ids,
                        batch_id=batch_id,
                        processing_profile=processing_profile,
                        profile_revision=profile_revision,
                        outcome=outcome,
                        tools=tools,
                    )
                    try:
                        return await learning.save(
                            get_http_request().state.evolve_principal, arguments
                        )
                    except HTTPException as exc:
                        raise ToolError(exc.detail) from None
            else:

                @server.tool()
                async def learn_from_trajectory(submission: LearningSubmission) -> dict:
                    """Accept external-history learning with bounded temporary input; no permanent archive."""
                    return await learning_call("submit", submission=submission)

            @server.tool()
            async def read_job(job_id: str) -> dict:
                """Read an authorized learning job receipt without raw conversation input."""
                return await learning_call("get", job_id=job_id)

            @server.tool()
            async def list_jobs(limit: int = 50, cursor: str | None = None) -> dict:
                """List only this principal's learning jobs."""
                if not 1 <= limit <= 100 or (
                    cursor is not None and (not cursor.isdigit() or len(cursor) > 10)
                ):
                    raise ToolError("Invalid pagination")
                offset = int(cursor or "0")
                items = await learning_call("list", limit=limit, offset=offset)
                return {
                    "items": items,
                    "next_cursor": str(offset + limit) if len(items) == limit else None,
                }

            @server.tool()
            async def cancel_job(job_id: str, expected_revision: int) -> dict:
                """Cancel an authorized job at the observed revision."""
                if expected_revision < 1:
                    raise ToolError("Invalid revision")
                return await learning_call(
                    "cancel", job_id=job_id, expected_revision=expected_revision
                )

            @server.tool()
            async def retry_job(job_id: str, expected_revision: int) -> dict:
                """Explicitly retry an eligible failed job at the observed revision."""
                if expected_revision < 1:
                    raise ToolError("Invalid revision")
                return await learning_call(
                    "retry", job_id=job_id, expected_revision=expected_revision
                )

    if learning is not None and hasattr(learning, "management"):
        from .management import install_management_tools

        install_management_tools(server, learning.management)

    http_app = server.http_app(path="/", stateless_http=True, json_response=True)
    return http_app, AuthenticatedMCP(http_app, verifier, pool, local_principal)
