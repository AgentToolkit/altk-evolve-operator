"""Run the standalone host against an already provisioned PostgreSQL database."""

import argparse
import json
import os
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr, model_validator

from .learning import LearningSettings


class RuntimeSettings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    namespace: str = Field(min_length=1)
    instance_id: str = Field(min_length=1)
    auth_mode: Literal["OIDC", "Local"] = "OIDC"
    local_user_id: str | None = None
    application_id: str = Field(default="defaultapplication", min_length=1)
    history_mode: Literal["external", "managed"] = "external"
    learning: LearningSettings = Field(default_factory=LearningSettings)
    issuer: str = ""
    audiences: list[str] = Field(default_factory=list)
    sources_secret: Path | None = None
    postgres_secret: Path
    embedding_model: str = "sentence-transformers/all-MiniLM-L6-v2"
    observation: dict[str, str] | None = None
    redaction: bool = False
    semantic_redaction: bool = True
    concurrency: int = Field(default=4, ge=1, le=32)

    @model_validator(mode="after")
    def validate_auth(self):
        if self.auth_mode == "OIDC":
            if not self.issuer or not self.audiences or self.local_user_id is not None:
                raise ValueError("OIDC requires issuer/audiences and no local identity")
        elif (
            not self.local_user_id
            or not self.local_user_id.strip()
            or self.local_user_id.strip() in {"default", "default_user"}
        ):
            raise ValueError("Local mode requires explicit local_user_id")
        if self.learning.enabled and not self.learning.allowed_profiles:
            raise ValueError("Learning requires explicit allowed profiles")
        return self


class DatabaseCredentials(BaseModel):
    model_config = ConfigDict(extra="forbid")
    host: str = Field(min_length=1)
    port: int = Field(default=5432, ge=1, le=65535)
    dbname: str = Field(min_length=1)
    user: str = Field(min_length=1)
    password: SecretStr


def load_application(path):
    from altk_evolve.config.evolve import EvolveConfig
    from altk_evolve.config.postgres import PostgresDBSettings

    from .application import create_application
    from .protection import protection_config

    settings = RuntimeSettings.model_validate_json(Path(path).read_text())
    credentials = DatabaseCredentials.model_validate_json(
        settings.postgres_secret.read_text()
    )
    database = PostgresDBSettings(
        _env_file=None,
        host=credentials.host,
        port=credentials.port,
        dbname=credentials.dbname,
        user=credentials.user,
        password=credentials.password.get_secret_value(),
        auto_create_db=False,
        embedding_model=settings.embedding_model,
    )
    config = EvolveConfig(
        _env_file=None,
        backend="postgres",
        settings=database,
        namespace_id=settings.namespace,
        hooks=protection_config(
            settings.redaction, semantic_redaction=settings.semantic_redaction
        ),
        retention_scheduler_enabled=True,
        retention_max_workers=1,
    )
    observation = None
    if settings.observation is not None:
        from .observation import ObservationIdentity

        observation = ObservationIdentity(
            **settings.observation, pod_uid=os.environ["EVOLVE_POD_UID"]
        )
    return create_application(
        config=config,
        namespace=settings.namespace,
        issuer=settings.issuer,
        audiences=settings.audiences,
        instance_id=settings.instance_id,
        concurrency=settings.concurrency,
        observation=observation,
        auth_mode=settings.auth_mode,
        local_user_id=settings.local_user_id,
        application_id=settings.application_id,
        history_mode=settings.history_mode,
        learning_settings=settings.learning,
        source_configs=json.loads(settings.sources_secret.read_text())
        if settings.sources_secret
        else [],
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8443)
    parser.add_argument(
        "--http",
        action="store_true",
        help="Plain HTTP for explicitly configured Local mode only",
    )
    parser.add_argument("--tls-cert", type=Path)
    parser.add_argument("--tls-key", type=Path)
    args = parser.parse_args()
    import uvicorn

    if args.http and (args.tls_cert or args.tls_key):
        parser.error("--http cannot be combined with TLS arguments")
    if not args.http and not (args.tls_cert and args.tls_key):
        parser.error("TLS certificate and key are required unless --http is selected")
    try:
        settings = RuntimeSettings.model_validate_json(args.config.read_text())
        if args.http and settings.auth_mode != "Local":
            parser.error("--http requires explicitly configured Local authentication")
        app = load_application(args.config)
    except Exception as exc:
        from .diagnostics import failure

        failure("startup", exc)
        # Validation errors can include Secret input; do not log their contents.
        parser.exit(2, "Runtime configuration failed validation or initialization\n")
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        ssl_certfile=str(args.tls_cert) if args.tls_cert else None,
        ssl_keyfile=str(args.tls_key) if args.tls_key else None,
        workers=1,
        timeout_graceful_shutdown=110,
        access_log=False,
    )


if __name__ == "__main__":
    main()
