#!/usr/bin/env bash
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
# Resolve the same nonsecret instance settings in every shell.
build_runtime=0
if [[ -z "${EVOLVE_RUNTIME_IMAGE:-}" && ! -f "$HERE/.env" ]]; then build_runtime=1; fi
for key in EVOLVE_LOCAL_UID EVOLVE_LOCAL_GID COMPOSE_PROJECT_NAME EVOLVE_LOCAL_PORT EVOLVE_RUNTIME_IMAGE; do
  value=$(python3 "$HERE/settings.py" read "$key")
  export "$key=$value"
done
python3 "$HERE/settings.py" write
python3 "$HERE/prepare.py" "$@"
if [[ "$build_runtime" == 1 || -n "${EVOLVE_SOURCE:-}" || "$EVOLVE_RUNTIME_IMAGE" == altk-evolve-runtime:local ]]; then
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
  docker buildx build --load -t "$EVOLVE_RUNTIME_IMAGE" -f "$ROOT/runtime/Dockerfile" \
    --build-context "evolve=$source_path" "$ROOT"
fi
docker image inspect "$EVOLVE_RUNTIME_IMAGE" >/dev/null 2>&1 || { echo "Configured runtime image is missing; build or load it first." >&2; exit 1; }
docker compose -f "$HERE/compose.yaml" up -d --wait --wait-timeout 240
printf 'Evolve UI: http://localhost:%s/ui/\nMCP: http://localhost:%s/mcp/\n' "${EVOLVE_LOCAL_PORT:-18080}" "${EVOLVE_LOCAL_PORT:-18080}"
