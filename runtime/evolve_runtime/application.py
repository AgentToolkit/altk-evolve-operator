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
from .learning import (
    LearningGateway,
    LearningSettings,
    install_learning_routes,
    request_identity,
)
from .learning_worker import LearningWorker


def create_application(
    *,
    config,
    namespace,
    issuer,
    audiences,
    instance_id,
    concurrency=4,
    verifier=None,
    observation=None,
    auth_mode="OIDC",
    local_user_id=None,
    application_id="defaultapplication",
    history_mode="external",
    learning_settings=None,
    learning_service=None,
):
    if not namespace or not namespace.strip():
        raise ValueError("namespace is required")
    if (
        config.backend != "postgres"
        or config.settings is None
        or config.settings.auto_create_db
    ):
        raise ValueError(
            "Runtime requires provisioned PostgreSQL with auto_create_db disabled"
        )
    if not config.retention_scheduler_enabled:
        raise ValueError("Operator runtime requires retention scheduling enabled")
    if history_mode not in {"managed", "external"}:
        raise ValueError("Unknown history mode")
    learning_settings = learning_settings or LearningSettings()
    if learning_settings.enabled and (
        history_mode != "external" or not learning_settings.allowed_profiles
    ):
        raise ValueError(
            "Learning requires external mode and explicit allowed profiles"
        )
    local_principal = None
    if auth_mode == "Local":
        if (
            not local_user_id
            or not local_user_id.strip()
            or local_user_id.strip() in {"default", "default_user"}
        ):
            raise ValueError("Local mode requires an explicit local_user_id")
        if verifier is not None:
            raise ValueError("Local mode cannot use an OIDC verifier")
        local_principal = Principal(
            local_user_id, frozenset({"evolve:read", "evolve:write"})
        )
    elif auth_mode == "OIDC":
        verifier = verifier or OIDCVerifier(issuer, audiences, instance_id)
    else:
        raise ValueError("Unknown auth mode")
    pool = ClientPool(
        lambda: build_postgres_client(config), namespace, size=concurrency
    )

    scheduler = SchedulerService(
        lambda: build_postgres_client(config),
        namespace,
        poll_seconds=config.retention_poll_seconds,
    )

    worker = None
    if learning_settings.enabled:
        if learning_service is None:
            from altk_evolve.learning import LearningService, PostgresLearningStore
            import psycopg

            def connect():
                settings = config.settings
                return psycopg.connect(
                    host=settings.host,
                    port=settings.port,
                    dbname=settings.dbname,
                    user=settings.user,
                    password=settings.password,
                    autocommit=True,
                )

            learning_service = LearningService(
                PostgresLearningStore(connect),
                allowed_profiles=learning_settings.allowed_profiles,
                input_ttl_seconds=learning_settings.input_ttl_seconds,
                max_attempts=learning_settings.max_attempts,
                lease_seconds=learning_settings.lease_seconds,
                max_input_bytes=learning_settings.max_input_bytes,
            )
        worker = LearningWorker(
            learning_service,
            lambda: build_postgres_client(config),
            namespace,
            poll_seconds=learning_settings.poll_seconds,
        )
    learning = LearningGateway(
        service=learning_service,
        pool=pool,
        tenant=instance_id,
        namespace=namespace,
        application_id=application_id,
        history_mode=history_mode,
        auth_mode=auth_mode,
        settings=learning_settings,
    )
    mcp_app, authenticated_mcp = build_mcp(
        namespace=namespace,
        verifier=verifier,
        pool=pool,
        local_principal=local_principal,
        learning=learning,
    )

    @asynccontextmanager
    async def lifespan(app):
        stopped = asyncio.Event()
        monitor = None
        scheduler_monitor = None
        try:
            await pool.start()
            await scheduler.start()
            if worker is not None:
                await worker.start(pool)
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
                    if worker is not None:
                        await worker.close()
                finally:
                    try:
                        await scheduler.close()
                    finally:
                        await pool.close()
            finally:
                if verifier is not None:
                    verifier.close()

    app = build_app(
        namespace=namespace,
        verifier=verifier,
        gate=pool,
        lifespan=lifespan,
        client_pool=pool,
        local_principal=local_principal,
    )
    app.mount("/mcp", authenticated_mcp)
    authenticate = request_identity(
        verifier=verifier, local_principal=local_principal, gate=pool
    )
    install_learning_routes(app, gateway=learning, authenticate=authenticate)
    from pathlib import Path
    from fastapi.staticfiles import StaticFiles

    ui = Path(__file__).parent / "ui"
    if ui.is_dir():
        app.mount("/ui", StaticFiles(directory=ui, html=True), name="ui")
    app.state.learning_worker = worker
    app.state.learning = learning
    if observation is not None:
        from .observation import install_observation

        install_observation(
            app,
            identity=observation,
            password=config.settings.password,
            pool=pool,
            scheduler_healthy=scheduler.healthy,
        )
    app.state.scheduler = scheduler
    app.state.client_pool = pool
    return app
