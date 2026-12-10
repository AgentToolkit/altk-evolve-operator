"""Persist nonsecret Compose settings so later shells address the same instance."""

import argparse
import os
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent
DEFAULTS = {
    "COMPOSE_PROJECT_NAME": "evolve-local",
    "EVOLVE_RUNTIME_IMAGE": "altk-evolve-runtime:local",
    "EVOLVE_LOCAL_PORT": "18080",
    "EVOLVE_LOCAL_UID": str(os.getuid()),
    "EVOLVE_LOCAL_GID": str(os.getgid()),
}


def settings(root=ROOT, environ=None):
    environ = os.environ if environ is None else environ
    saved = {}
    path = root / ".env"
    if path.exists():
        for line in path.read_text().splitlines():
            if not line or line.startswith("#"):
                continue
            key, separator, value = line.partition("=")
            if separator and key in DEFAULTS:
                saved[key] = value
    result = {k: environ.get(k) or saved.get(k) or v for k, v in DEFAULTS.items()}
    if (
        saved.get("COMPOSE_PROJECT_NAME")
        and result["COMPOSE_PROJECT_NAME"] != saved["COMPOSE_PROJECT_NAME"]
    ):
        raise ValueError(
            "This directory belongs to a different Compose project. Use a separate copy of examples/local."
        )
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", result["COMPOSE_PROJECT_NAME"]):
        raise ValueError("Invalid Compose project name")
    if not re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9._/:@-]*", result["EVOLVE_RUNTIME_IMAGE"]
    ):
        raise ValueError("Invalid runtime image reference")
    for key in ("EVOLVE_LOCAL_PORT", "EVOLVE_LOCAL_UID", "EVOLVE_LOCAL_GID"):
        if not result[key].isdigit():
            raise ValueError(f"{key} must be an integer")
    if not 1 <= int(result["EVOLVE_LOCAL_PORT"]) <= 65535:
        raise ValueError("Local port must be between 1 and 65535")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["read", "write"])
    parser.add_argument("key", choices=DEFAULTS, nargs="?")
    args = parser.parse_args()
    try:
        values = settings()
        if args.action == "read":
            print(values[args.key])
        else:
            path = ROOT / ".env"
            path.write_text("".join(f"{k}={v}\n" for k, v in values.items()))
            path.chmod(0o600)
    except (OSError, ValueError) as exc:
        parser.exit(2, f"Local settings: {exc}\n")
