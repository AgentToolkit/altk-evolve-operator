"""Restricted ALTK-Evolve MCP tools with host-owned identity and client lifetime."""

from functools import partial

import anyio
from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from fastmcp.server.dependencies import get_http_request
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
                return await JSONResponse({"detail": "Credentials unsupported in Local mode"}, status_code=400)(scope, receive, send)
            principal = self.local_principal
        else:
            if not token.startswith("Bearer "):
                return await JSONResponse({"detail": "Authentication required"}, status_code=401)(scope, receive, send)
            try:
                principal = await anyio.to_thread.run_sync(self.verifier.verify, token[7:], "evolve:read")
            except AuthenticationError:
                return await JSONResponse({"detail": "Access denied"}, status_code=403)(scope, receive, send)
        if not self.pool.ready():
            return await JSONResponse({"detail": "Runtime unavailable"}, status_code=503)(scope, receive, send)
        scope.setdefault("state", {})["evolve_principal"] = principal
        await self.app(scope, receive, send)


def build_mcp(*, namespace, verifier, pool, local_principal=None):
    server = FastMCP("ALTK-Evolve personal memory", strict_input_validation=True)

    async def invoke(name, permission, **arguments):
        principal = get_http_request().state.evolve_principal
        if permission not in principal.permissions:
            raise ToolError("Access denied")

        def run(client):
            # Reuse the native MCP handlers, including extraction, hooks and
            # exact-user retrieval. Never initialize the upstream singleton.
            from altk_evolve.frontend.mcp import mcp_server
            from altk_evolve.frontend.services.context import injected_client

            token = injected_client.set(client)
            try:
                handler = getattr(mcp_server, name)
                return handler(user_id=principal.subject, namespace_id=namespace, **arguments)
            finally:
                injected_client.reset(token)

        async with pool.borrow() as client:
            # Do not abandon the worker on cancellation: a borrowed database
            # connection must not return to the pool while still being used.
            return await anyio.to_thread.run_sync(partial(run, client), abandon_on_cancel=False)

    @server.tool()
    async def store_user_facts(message: str, enable_conflict_resolution: bool = False) -> str:
        """Extract and save personal facts for the authenticated user."""
        if not message.strip() or len(message) > 100_000:
            raise ToolError("message must contain 1 to 100000 characters")
        return await invoke("store_user_facts", "evolve:write", message=message,
                            enable_conflict_resolution=enable_conflict_resolution)

    @server.tool()
    async def retrieve_user_facts(query: str | None = None, limit: int = 5) -> str:
        """Recall personal facts belonging only to the authenticated user."""
        if not 1 <= limit <= 100 or (query is not None and len(query) > 10_000):
            raise ToolError("limit must be 1 to 100 and query at most 10000 characters")
        return await invoke("retrieve_user_facts", "evolve:read", query=query, limit=limit)

    http_app = server.http_app(path="/", stateless_http=True, json_response=True)
    return http_app, AuthenticatedMCP(http_app, verifier, pool, local_principal)
