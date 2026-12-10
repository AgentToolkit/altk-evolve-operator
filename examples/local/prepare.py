"""Generate ignored local-only settings without printing credentials."""

import argparse
import json
import os
import secrets
import shlex
import subprocess
from pathlib import Path


def read_config(path):
    values = {}
    if path:
        for line in path.read_text().splitlines():
            line = line.strip()
            line = line.removeprefix("export ")
            if "=" not in line or line.startswith("#"):
                continue
            key, value = line.split("=", 1)
            if key.strip() in {
                "OPENAI_API_KEY",
                "OPENAI_BASE_URL",
                "MODEL_NAME",
                "EVOLVE_MODEL_NAME",
            }:
                value = value.strip()
                if value.startswith(('"', "'")):
                    values[key.strip()] = " ".join(shlex.split(value, comments=True))
                else:
                    values[key.strip()] = value.split(" #", 1)[0].strip()
    for key in ("OPENAI_API_KEY", "OPENAI_BASE_URL", "MODEL_NAME", "EVOLVE_MODEL_NAME"):
        if os.environ.get(key):
            values[key] = os.environ[key]
    return values


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--env-file", type=Path)
    parser.add_argument(
        "--keychain-service",
        help="Optional macOS generic-password service name, never the key itself",
    )
    parser.add_argument(
        "--user", help="Fixed local owner; cannot change an existing instance"
    )
    args = parser.parse_args()
    config = read_config(args.env_file)
    if args.keychain_service:
        config["OPENAI_API_KEY"] = subprocess.check_output(
            ["security", "find-generic-password", "-s", args.keychain_service, "-w"],
            text=True,
        ).strip()
    model = config.get("MODEL_NAME") or config.get("EVOLVE_MODEL_NAME")
    if (
        not model
        or not config.get("OPENAI_API_KEY")
        or not config.get("OPENAI_BASE_URL")
    ):
        parser.error(
            "Configure MODEL_NAME, OPENAI_BASE_URL and OPENAI_API_KEY (or Keychain service)"
        )
    root = Path(__file__).resolve().parent / ".local"
    root.mkdir(mode=0o700, exist_ok=True)
    root.chmod(0o700)

    runtime_path = root / "runtime.json"
    previous_runtime = (
        json.loads(runtime_path.read_text()) if runtime_path.exists() else None
    )
    if previous_runtime:
        if previous_runtime.get("auth_mode") != "Local":
            parser.error(
                "Existing settings are not Local mode; refusing to overwrite them"
            )
        if args.user and args.user != previous_runtime.get("local_user_id"):
            parser.error("Changing the local owner requires a separate instance")
        required = [
            "admin-password",
            "runtime-password",
            "connection.json",
            "ca.key",
            "ca.crt",
            "postgres.key",
            "postgres.crt",
        ]
        if any(not (root / name).is_file() for name in required):
            parser.error(
                "Existing local state is incomplete. Restore its matching credentials and certificates; do not regenerate passwords against an existing volume."
            )
        for name in ("ca.crt", "postgres.crt"):
            if subprocess.run(
                [
                    "openssl",
                    "x509",
                    "-checkend",
                    "86400",
                    "-noout",
                    "-in",
                    str(root / name),
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            ).returncode:
                parser.error(
                    "Local database certificate is expired or expires within a day. Renew it using the existing CA before starting; retain the database passwords."
                )

    def write(name, value, *, mode=0o600):
        path = root / name
        path.write_text(value)
        path.chmod(mode)

    def password(name):
        path = root / name
        if not path.exists():
            write(name, secrets.token_hex(32))
        return path.read_text().strip()

    password("admin-password")
    runtime_password = password("runtime-password")
    write(
        "connection.json",
        json.dumps(
            {
                "host": "postgres",
                "port": 5432,
                "dbname": "evolve",
                "user": "evolve",
                "password": runtime_password,
            }
        ),
    )
    write(
        "inference.json",
        json.dumps(
            {
                "OPENAI_BASE_URL": config["OPENAI_BASE_URL"],
                "OPENAI_API_KEY": config["OPENAI_API_KEY"],
                "EVOLVE_MODEL_NAME": model,
            }
        ),
    )
    runtime_value = json.dumps(
        previous_runtime
        or {
            "namespace": "local-memory",
            "instance_id": "local",
            "application_id": "local-agent",
            "auth_mode": "Local",
            "local_user_id": args.user or "local-owner",
            "history_mode": "managed",
            "postgres_secret": "/local/connection.json",
            "embedding_model": "BAAI/bge-small-en-v1.5",
            "concurrency": 2,
            "learning": {"enabled": True, "allowed_profiles": ["standard"]},
        }
    )
    write(
        "init.sql",
        f"CREATE ROLE evolve LOGIN PASSWORD '{runtime_password}';\nCREATE DATABASE evolve OWNER evolve;\n\\connect evolve\nCREATE EXTENSION IF NOT EXISTS vector;\n",
    )
    if not (root / "ca.key").exists():
        subprocess.run(
            [
                "openssl",
                "req",
                "-x509",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-days",
                "365",
                "-subj",
                "/CN=Evolve local development CA",
                "-keyout",
                str(root / "ca.key"),
                "-out",
                str(root / "ca.crt"),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    if not (root / "postgres.key").exists():
        subprocess.run(
            [
                "openssl",
                "req",
                "-newkey",
                "rsa:2048",
                "-nodes",
                "-subj",
                "/CN=postgres",
                "-keyout",
                str(root / "postgres.key"),
                "-out",
                str(root / "postgres.csr"),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        write(
            "postgres.ext", "subjectAltName=DNS:postgres\nextendedKeyUsage=serverAuth\n"
        )
        subprocess.run(
            [
                "openssl",
                "x509",
                "-req",
                "-in",
                str(root / "postgres.csr"),
                "-CA",
                str(root / "ca.crt"),
                "-CAkey",
                str(root / "ca.key"),
                "-CAcreateserial",
                "-days",
                "90",
                "-extfile",
                str(root / "postgres.ext"),
                "-out",
                str(root / "postgres.crt"),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    # Commit the completion marker only after all bootstrap assets exist.
    write("runtime.json", runtime_value)
    for path in root.iterdir():
        if path.is_file():
            path.chmod(0o600)
    print("Prepared ignored .local settings. No credential values were printed.")


if __name__ == "__main__":
    main()
