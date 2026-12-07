"""Standalone authenticated REST and MCP host assembly for a provisioned database.

Database ownership/provisioning and destructive maintenance belong to the
operator. This host does not create databases or accept provisioning credentials.
"""

from contextlib import asynccontextmanager
import asyncio

from .auth import OIDCVerifier, Principal
from .client import build_postgres_client
from .host import build_app
from .pool import ClientPool
from .mcp import build_mcp
from .scheduler import SchedulerService


def create_application(*, config, namespace, issuer, audiences, instance_id, concurrency=4, verifier=None, observation=None, auth_mode="OIDC", local_user_id=None):
    if not namespace or not namespace.strip():
        raise ValueError("namespace is required")
    if config.backend != "postgres" or config.settings is None or config.settings.auto_create_db:
        raise ValueError("Runtime requires provisioned PostgreSQL with auto_create_db disabled")
    if not config.retention_scheduler_enabled:
        raise ValueError("Operator runtime requires retention scheduling enabled")
    local_principal = None
    if auth_mode == "Local":
        if not local_user_id or not local_user_id.strip() or local_user_id.strip() in {"default", "default_user"}:
            raise ValueError("Local mode requires an explicit local_user_id")
        if verifier is not None:
            raise ValueError("Local mode cannot use an OIDC verifier")
        local_principal = Principal(local_user_id, frozenset({"evolve:read", "evolve:write"}))
    elif auth_mode == "OIDC":
        verifier = verifier or OIDCVerifier(issuer, audiences, instance_id)
    else:
        raise ValueError("Unknown auth mode")
    pool = ClientPool(lambda: build_postgres_client(config), namespace, size=concurrency)

    scheduler = SchedulerService(lambda: build_postgres_client(config), namespace, poll_seconds=config.retention_poll_seconds)

    mcp_app, authenticated_mcp = build_mcp(namespace=namespace, verifier=verifier, pool=pool, local_principal=local_principal)

    @asynccontextmanager
    async def lifespan(app):
        stopped = asyncio.Event()
        monitor = None
        scheduler_monitor = None
        try:
            await pool.start()
            await scheduler.start()
            monitor = asyncio.create_task(pool.monitor(stopped))
            scheduler_monitor = asyncio.create_task(scheduler.monitor(pool, stopped))
            async with mcp_app.lifespan(mcp_app):
                yield
        finally:
            pool.stop_admission()
            stopped.set()
            try:
                if monitor is not None:
                    await monitor
                if scheduler_monitor is not None:
                    await scheduler_monitor
                try:
                    await scheduler.close()
                finally:
                    await pool.close()
            finally:
                if verifier is not None:
                    verifier.close()

    app = build_app(namespace=namespace, verifier=verifier, gate=pool, lifespan=lifespan, client_pool=pool, local_principal=local_principal)
    app.mount("/mcp", authenticated_mcp)
    if observation is not None:
        from .observation import install_observation

        install_observation(app, identity=observation, password=config.settings.password, pool=pool, scheduler_healthy=scheduler.healthy)
    app.state.scheduler = scheduler
    app.state.client_pool = pool
    return app
