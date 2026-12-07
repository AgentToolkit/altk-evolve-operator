"""Authenticated router assembly with injected client ownership and lifecycle."""

from fastapi import Depends, FastAPI, HTTPException, Request
from .auth import AuthenticationError


class PersonalMemoryClient:
    """Keep administrative scans out of the personal-memory transport.

    Native inventory/detail helpers use scan_entities for administration. Personal
    routes need the serving predicate before pagination, without counting an
    inventory scan as retrieval or running access-stamping read hooks.
    """

    def __init__(self, client):
        self.client = client

    def __getattr__(self, name):
        return getattr(self.client, name)

    def scan_entities(self, namespace_id, filters=None, limit=100):
        serving_scan = getattr(self.client.backend, "_search_serving_entities", None)
        if serving_scan is None:
            # Older supported Evolve releases have no learning candidates or
            # optimized serving scan. Still fail closed if such metadata exists.
            records = self.client.scan_entities(
                namespace_id, filters=filters, limit=limit
            )
        else:
            records = serving_scan(namespace_id, None, filters, limit)
        return [record for record in records if self._serving(record)]

    @staticmethod
    def _serving(record):
        metadata = record.metadata or {}
        if "learning" not in metadata:
            return True
        learning = metadata["learning"]
        return isinstance(learning, dict) and learning.get("verification") == "verified"


def build_app(
    *,
    client=None,
    namespace,
    verifier,
    gate,
    lifespan,
    router_builder=None,
    scope_type=None,
    client_pool=None,
    local_principal=None,
):
    if router_builder is None:
        from altk_evolve.frontend.api.memory import build_memory_router, MemoryScope

        router_builder, scope_type = build_memory_router, MemoryScope
    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    def authenticated_scope(request: Request):
        path = request.url.path
        # Mutating management payloads include nested policy/rule selectors in
        # upstream. Keep them closed until each selector has an authorization
        # adapter; namespace binding alone is not agent authorization.
        if path.startswith("/api/evolve/manage/") and request.method not in {
            "GET",
            "HEAD",
        }:
            raise HTTPException(403, "Management mutations are not release-qualified")
        required = (
            "evolve:admin"
            if path.startswith("/api/evolve/manage/")
            else (
                "evolve:read" if request.method in {"GET", "HEAD"} else "evolve:write"
            )
        )
        authorization = request.headers.get("authorization", "")
        if local_principal is not None:
            if authorization:
                raise HTTPException(400, "Credentials unsupported in Local mode")
            principal = local_principal
            if required not in principal.permissions:
                raise HTTPException(403, "Access denied")
        else:
            if not authorization.startswith("Bearer "):
                raise HTTPException(401, "Authentication required")
            try:
                principal = verifier.verify(authorization[7:], required)
            except AuthenticationError:
                raise HTTPException(403, "Access denied") from None
        if not gate.ready():
            raise HTTPException(503, "Runtime unavailable")
        # Unscoped agent selection is unsupported, including management routes.
        if any(
            k in request.query_params for k in ("agent_id", "user_id", "namespace_id")
        ):
            raise HTTPException(400, "Identity selectors are unsupported")
        return scope_type(
            namespace_id=namespace,
            user_id=principal.subject,
            agent_id=None,
            can_manage="evolve:admin" in principal.permissions,
        )

    async def scoped_client(request: Request, scope=Depends(authenticated_scope)):
        personal = request.url.path.startswith("/api/evolve/memory/")
        if client_pool is None:
            yield PersonalMemoryClient(client) if personal else client
        else:
            async with client_pool.borrow() as borrowed:
                yield PersonalMemoryClient(borrowed) if personal else borrowed

    app.include_router(
        router_builder(
            client_dependency=scoped_client, scope_dependency=authenticated_scope
        ),
        prefix="/api/evolve",
    )

    @app.get("/livez", include_in_schema=False)
    def live():
        if client_pool is not None and not client_pool.live():
            raise HTTPException(503, "Runtime requires replacement")
        return {"live": True}

    @app.get("/readyz", include_in_schema=False)
    def ready():
        if not gate.ready():
            raise HTTPException(503, "Runtime unavailable")
        return {"ready": True}

    return app
