"""Client assembly for the operator's PostgreSQL host.

Call only after database provisioning and allocation preflight. This helper does
not start a server, scheduler, migrations, or declare runtime readiness.
"""


def build_postgres_client(config):
    from altk_evolve.config.postgres import PostgresDBSettings
    from altk_evolve.db.namespace_store import PostgresNamespaceStore
    from altk_evolve.frontend.client.evolve_client import EvolveClient

    if config.backend != "postgres" or not isinstance(config.settings, PostgresDBSettings):
        raise ValueError("Operator host requires explicit PostgreSQL settings")
    metadata = PostgresNamespaceStore.from_settings(config.settings)
    return EvolveClient(config, namespace_store=metadata)
