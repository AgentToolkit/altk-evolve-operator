"""Standalone authenticated REST and MCP host assembly for a provisioned database.

Database ownership/provisioning and destructive maintenance belong to the
operator. This host does not create databases or accept provisioning credentials.
"""

import asyncio
from contextlib import asynccontextmanager

from .auth import OIDCVerifier, Principal
from .client import build_postgres_client
from .host import build_app
from .learning import (
    LearningGateway,
    LearningSettings,
    install_learning_routes,
    request_identity,
)
from .learning_worker import LearningWorker
from .mcp import build_mcp
from .pool import ClientPool
from .scheduler import SchedulerService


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
    evidence_service=None,
    history_service=None,
    source_registry=None,
    source_configs=None,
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
    if source_configs and (not learning_settings.enabled or history_mode != "external"):
        raise ValueError("Source ingestion requires enabled external learning")
    if learning_settings.enabled and not learning_settings.allowed_profiles:
        raise ValueError("Learning requires explicit allowed profiles")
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
            local_user_id, frozenset({"evolve:read", "evolve:write", "evolve:admin"})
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
    evidence_worker = None
    attribution = None
    source_workers = []
    source_services = []
    sources = []
    if learning_settings.enabled:
        if learning_service is None:
            import psycopg
            from altk_evolve.learning import LearningService, PostgresLearningStore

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

            from .attribution import AttributionStore

            attribution = AttributionStore(connect)
            from altk_evolve.preferences import MemoryPreferences

            with connect() as preference_connection:
                MemoryPreferences(preference_connection)

            def check_preference(conn, scope, lock):
                MemoryPreferences(conn, initialize=False).require_enabled(
                    scope, lock=lock
                )

            learning_service = LearningService(
                PostgresLearningStore(connect),
                allowed_profiles=learning_settings.allowed_profiles,
                preference_check=check_preference,
                profile_authorizer=lambda scope, profile_id: profile_id.startswith(
                    "personal-" + scope.key + "-"
                ),
                input_ttl_seconds=learning_settings.input_ttl_seconds,
                max_attempts=learning_settings.max_attempts,
                lease_seconds=learning_settings.lease_seconds,
                max_input_bytes=learning_settings.max_input_bytes,
            )
            from altk_evolve.config.llm import llm_settings
            from altk_evolve.learning.evidence import SourceRegistry
            from altk_evolve.learning.verification import (
                EvidenceService,
                ModelSupportJudge,
            )

            source_registry = source_registry or SourceRegistry()
            evidence_service = evidence_service or EvidenceService(
                learning_service.store,
                source_registry,
                ModelSupportJudge(
                    llm_settings.guidelines_model,
                    custom_llm_provider=llm_settings.custom_llm_provider,
                ),
            )
            if history_mode == "managed":
                from altk_evolve.learning.history import ManagedHistoryService

                history_service = history_service or ManagedHistoryService(
                    learning_service.store, learning_service, evidence_service
                )
        if source_configs:
            if history_mode != "external" or source_registry is None:
                raise ValueError(
                    "External sources require external history and evidence service"
                )
            from altk_evolve.learning.sources import (
                LangfuseSource,
                LangfuseSourceConfig,
                PostgresSourceStore,
            )

            from .sources import IngestionService

            source_store = PostgresSourceStore(connect)
            for raw in source_configs:
                source_config = LangfuseSourceConfig.model_validate(raw)
                for binding in source_config.bindings:
                    if (
                        binding.tenant_id,
                        binding.namespace_id,
                        binding.application_id,
                    ) != (instance_id, namespace, application_id):
                        raise ValueError(
                            "Source identity binding differs from runtime scope"
                        )
                    if (
                        local_principal is not None
                        and binding.subject_id != local_principal.subject
                    ):
                        raise ValueError(
                            "Source identity binding differs from fixed Local identity"
                        )
                source = LangfuseSource(source_config)
                source_registry.register(source_config.source_id, source)
                service = IngestionService(
                    source, source_store, learning_service, evidence_service
                )
                sources.append(source)
                source_services.append(service)
                source_workers.append(
                    LearningWorker(
                        service,
                        lambda: build_postgres_client(config),
                        namespace,
                        poll_seconds=source_config.poll_seconds,
                    )
                )
        if history_mode == "managed" and history_service is None:
            raise ValueError("Managed learning requires a managed history service")
        worker = LearningWorker(
            learning_service,
            lambda: build_postgres_client(config),
            namespace,
            poll_seconds=learning_settings.poll_seconds,
        )
    if evidence_service is not None:
        evidence_worker = LearningWorker(
            evidence_service,
            lambda: build_postgres_client(config),
            namespace,
            poll_seconds=10,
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
        history=history_service,
        evidence=evidence_service,
    )
    from .management import ManagementGateway, install_management_routes

    management = ManagementGateway(learning, attribution, source_services)
    learning.management = management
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
            await scheduler.initialize()
            # Constructors reset process-global hooks. No scheduler, model call,
            # connector or HTTP handler may run until every client exists.
            for background in [worker, evidence_worker, *source_workers]:
                if background is not None:
                    await background.initialize()
            await scheduler.start()
            if worker is not None:
                await worker.start(pool)
            if evidence_worker is not None:
                await evidence_worker.start(pool)
            for source_worker in source_workers:
                await source_worker.start(pool)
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
                    for source_worker in source_workers:
                        await source_worker.close()
                    for source in sources:
                        source.close()
                    if evidence_worker is not None:
                        await evidence_worker.close()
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
        application_id=application_id,
        learning=learning,
        client_pool=pool,
        local_principal=local_principal,
    )
    app.mount("/mcp", authenticated_mcp)
    authenticate = request_identity(
        verifier=verifier, local_principal=local_principal, gate=pool
    )
    install_learning_routes(app, gateway=learning, authenticate=authenticate)
    install_management_routes(app, management, authenticate)
    from pathlib import Path

    from fastapi.staticfiles import StaticFiles

    ui = Path(__file__).parent / "ui"
    # Release images build the Carbon app. Source-only Python development retains
    # the existing management page until `npm run build` supplies dist/index.html.
    built_ui = ui / "dist"
    if (built_ui / "index.html").is_file():
        ui = built_ui
    if ui.is_dir():
        from fastapi.responses import FileResponse

        async def workspace_page():
            return FileResponse(ui / "index.html")

        # Explicit SPA entry points: missing assets must still return 404.
        for path in (
            "memory",
            "admin",
            "admin/status",
            "admin/memories",
            "admin/retention",
        ):
            app.add_api_route(
                "/ui/" + path, workspace_page, methods=["GET"], include_in_schema=False
            )
        app.mount("/ui", StaticFiles(directory=ui, html=True), name="ui")
    app.state.learning_worker = worker
    app.state.evidence_worker = evidence_worker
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
