#!/usr/bin/env bash
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
export EVOLVE_LOCAL_UID=$(id -u)
export EVOLVE_LOCAL_GID=$(id -g)
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-evolve-local}"
python3 "$HERE/prepare.py" "$@"
if [[ -z "${EVOLVE_RUNTIME_IMAGE:-}" ]]; then
  source_path="${EVOLVE_SOURCE:-$HERE/.local/evolve-source}"
  if [[ -z "${EVOLVE_SOURCE:-}" ]]; then
    revision=$(tr -d '\n' < "$ROOT/runtime/UPSTREAM_REVISION")
    if [[ ! -d "$source_path" ]]; then
      git clone --no-checkout https://github.com/AgentToolkit/altk-evolve.git "$source_path"
      git -C "$source_path" fetch origin "$revision"
      git -C "$source_path" checkout --detach "$revision"
    fi
    [[ "$(git -C "$source_path" rev-parse HEAD)" == "$revision" ]] || { echo 'Cached source differs from pinned revision; inspect .local/evolve-source.' >&2; exit 1; }
  fi
  if [[ "${EVOLVE_ALLOW_DIRTY:-0}" != 1 && -n "$(git -C "$source_path" status --porcelain)" ]]; then
    echo 'Source has local changes. Set EVOLVE_ALLOW_DIRTY=1 only for intentional local development.' >&2; exit 1
  fi
  docker buildx build --load -t altk-evolve-runtime:local -f "$ROOT/runtime/Dockerfile" \
    --build-context "evolve=$source_path" "$ROOT"
fi
docker compose -f "$HERE/compose.yaml" up -d --wait --wait-timeout 240
printf 'Evolve UI: http://localhost:%s/ui/\nMCP: http://localhost:%s/mcp/\n' "${EVOLVE_LOCAL_PORT:-18080}" "${EVOLVE_LOCAL_PORT:-18080}"
