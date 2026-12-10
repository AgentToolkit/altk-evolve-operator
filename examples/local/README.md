# Local managed memory

Run Evolve on your own computer without a tracing service or identity provider.
This example uses Docker Compose, PostgreSQL, the same durable learning engine
as the Kubernetes runtime, and Evolve's standalone management UI. It is intended
for one local owner. PostgreSQL data persists in a named Docker volume.

Requirements: Docker with Compose and Buildx, Git, Python 3, OpenSSL, and an
OpenAI-compatible inference endpoint. The first build downloads dependencies
and an embedding model; later inference calls require your configured endpoint.

Create a private configuration file outside Git containing:

```dotenv
OPENAI_BASE_URL=https://your-inference-service.example/v1
OPENAI_API_KEY=your-key
MODEL_NAME=your-model
```

From this repository root:

```sh
examples/local/up.sh --env-file /absolute/path/to/inference.env
```

On macOS, optionally read the API key from an existing generic Keychain item:

```sh
examples/local/up.sh --env-file /absolute/path/to/inference.env --keychain-service your-service
```

The script builds from the pinned public Evolve revision and starts the services.
Open [Evolve management](http://localhost:18080/ui/). The MCP endpoint is
`http://localhost:18080/mcp/`. Both use a fixed local identity with no sign-in.
The published port is bound to `127.0.0.1`; do not expose it to other machines.
Enterprise deployment should configure OIDC and TLS through `EvolveMemory`.

Use MCP discovery to obtain `save_trajectory` and its input schema. Submit a
completed turn with a stable `request_id`, `conversation_id`, and messages,
including tool calls and their results. Evolve stores the history and schedules
learning. Inspect the returned job and evidence in the UI. A successful response
is not automatically a successful task: pass an explicit outcome when known.
The external-history path instead uses administrator-configured source ingestion;
clients do not need to calculate batches or submit duplicated conversation data.

## Development and diagnostics

Point to a local Evolve checkout while using this repository's runtime:

```sh
EVOLVE_SOURCE=/absolute/path/to/altk-evolve EVOLVE_ALLOW_DIRTY=1 \
  examples/local/up.sh --env-file /absolute/path/to/inference.env
```

Or provide a prebuilt compatible runtime with `EVOLVE_RUNTIME_IMAGE=your-image`.
Set `EVOLVE_LOCAL_PORT` to change the host port and `COMPOSE_PROJECT_NAME` to
isolate a separate instance. The launcher saves these nonsecret choices, including the container UID/GID, in
`examples/local/.env`. Subsequent Compose commands reuse them without shell
exports. A conflicting project name is rejected; use a separate copy of the
local example for a separate instance. You can inspect or restart this instance:

```sh
docker compose -f examples/local/compose.yaml ps
docker compose -f examples/local/compose.yaml logs --tail=100 evolve
docker compose -f examples/local/compose.yaml restart evolve
docker compose -f examples/local/compose.yaml down
```

`down` preserves data. Adding `--volumes` deletes the instance's database.
Do not remove the generated configuration directory while retaining its database:
it contains the matching database credentials and CA. Generated credentials,
certificates, configuration, and source checkouts live under the ignored
`examples/local/.local/`; do not commit or attach that directory to issues.
The runtime receives only its restricted database credentials, inference
configuration, and public CA, not the PostgreSQL administrator password or CA key.

Optional protection plugins filter derived memory writes and model egress when
enabled. They do not anonymize the managed history archive or temporary learning
input. Configure database access and history retention for the original content
you submit; enabling a detector is not a promise that all stored data is redacted.

## Recovery behavior

The local launcher supervises `/livez`, not `/readyz`. If a scheduler or database
connection fails permanently (including after laptop sleep), it drains the child
runtime and exits so Compose can replace it. Temporary request-capacity pressure
does not trigger a restart. Compose's healthcheck alone would only mark an
unhealthy container; it does not perform replacement.

`prepare.py` preserves an existing local owner and runtime configuration. The
optional `--user` argument selects the owner on first setup; it cannot silently
switch an existing database to another user. Missing matching credentials and
expired database certificates stop setup with an explanation rather than silently
creating a new password or identity. Keep the generated configuration with its
volume. The completion file is written last so an interrupted initial preparation
can be rerun.
