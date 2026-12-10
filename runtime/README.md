For the current hosted modes, management UI, scoped operations and connector settings, see [CAPABILITIES.md](CAPABILITIES.md).

# Standalone runtime development

This host mounts Evolve's personal-memory MCP tools and REST router against an
already provisioned PostgreSQL database. It uses the new PostgreSQL namespace
catalog, verifies OIDC tokens, and gives each request exclusive use of one of four
clients by default. Saturation returns HTTP 503 with `Retry-After: 1`. Startup
initializes the entire pool before admitting requests, because Evolve's hook
configuration is process-global. Shutdown drains requests before closing clients.

This is not yet a qualified operator runtime image. The controller renderer now
emits this configuration and TLS entrypoint contract, and accepts administrator-selected images. No tested default image is yet
qualified. The package also needs
an upstream release containing the metadata API before its dependency can be
pinned for public distribution.

## Development invocation

Use an environment with the current Evolve checkout, the runtime package and its
dependencies installed through `uv`. Run:

```sh
uv run python -m evolve_runtime --config=/etc/evolve/runtime.json \
  --tls-cert=/run/secrets/tls/tls.crt --tls-key=/run/secrets/tls/tls.key
```

Runtime configuration (no database password in this document):

```json
{
  "namespace": "memory",
  "instance_id": "instance-uid",
  "issuer": "https://identity.example/realms/agents",
  "audiences": ["evolve"],
  "postgres_secret": "/run/secrets/postgres/connection.json",
  "embedding_model": "sentence-transformers/all-MiniLM-L6-v2",
  "concurrency": 4
}
```

The referenced Secret JSON requires `host`, `dbname`, `user`, and `password`, with
optional `port` (5432). It contains only the instance runtime credentials, never
provisioner credentials. Database creation is disabled. PostgreSQL TLS uses
libpq configuration, including `PGSSLMODE` and `PGSSLROOTCERT`; production manifests
must set certificate verification explicitly. Configure the LLM through Evolve's
existing environment settings. All replicas must use the same model and hooks.

Tokens require `iss`, `aud`, `exp`, a non-default `sub`, `evolve_tenant` equal to
`instance_id`, and applicable `evolve:read`, `evolve:write`, or `evolve:admin` scopes.
Caller-supplied identity selectors cannot override these claims. Management
mutations remain closed pending authorization qualification. No legacy dashboard,
unrestricted upstream MCP route, or OpenAPI UI is mounted.

HTTPS serves on port 8443. Every borrowed client checks database health before
serving; a five-second monitor checks idle clients without sharing their
connections with active requests. A failed check stops admission and causes both
`/readyz` and `/livez` to return 503, requesting process replacement. Clients are
not rebuilt while serving because reconstruction resets process-global hooks.
The monitor does not interrupt active LLM work. Network blackhole/time-bound
failure detection and multi-replica rollout acknowledgement remain unqualified;
these probes are not proof of maintenance fencing or HA.

## Validation and remaining gates

Tests use real signed JWTs and a disposable pgvector database, with deterministic
embeddings to avoid model downloads. Run unittest discovery with the runtime on
`PYTHONPATH` and `EVOLVE_TEST_SCHEDULE_POSTGRES_DSN` set to a disposable database.

The real TLS entrypoint also passes an independent-process test: certificate
verification, readiness, unauthenticated rejection, closed legacy routes, and
SIGTERM shutdown with zero remaining application database sessions. A terminated
PostgreSQL session is detected by the real-router test and fails both probes.

Remaining runtime gates include scheduler failure qualification, cancellation during forced
shutdown, network-partition recovery, connection budgets including auxiliary
repositories, redaction configuration and failure tests, real-model operations,
maintenance exclusion, full-cluster protocol/revision acknowledgement, and container-level
acceptance. Bounded request clients alone do not bound every auxiliary
database connection used by Evolve. These gates remain part of the release goal.

## Controller observation protocol

Operator configuration includes `observation` with revision, binding_id and image.
`EVOLVE_POD_UID` comes from the Kubernetes downward API. `/internal/status` is a
private controller endpoint; public memory operations retain OIDC authentication.
It requires a Bearer token equal to the lowercase hex HMAC-SHA256 of
`evolve-runtime-observation-v1` using the generated database password as key.
The password is never sent to this endpoint. This domain-separated token grants
status access only and changes with credential epochs. It is not a user API key.

The controller verifies TLS against the configured TLS Secret and service DNS,
contacts each pod IP directly, rejects redirects, and sends a random 32-byte hex
`X-Evolve-Challenge`. Responses echo the challenge, report the actual pod UID,
loaded revision/binding/image, installed package versions and health flags, and
carry Cache-Control: no-store. Bodies and request durations are bounded. Runtime
identity and credentials are captured at startup. Old responses and identities
cannot establish readiness for a new pod or configuration revision.

The rendered NetworkPolicy admits the operator pod label in the same namespace.
Enforcing-CNI acceptance remains unqualified. Scheduler health now reflects
successful database polling and a live worker supervisor; it fails closed on
supervisor failure or stale polling. Real-process TLS/database tests cover the endpoint;
Go TLS tests cover controller rejection paths. Full cluster rollout remains a gate.

## Scheduler lifecycle

Every operator runtime has one additional exclusive Evolve client and one retention
worker. Existing PostgreSQL schedule/job claims coordinate replicas; no elected
singleton is required. All clients initialize before HTTP admission. Initial
scheduler polling must succeed, and subsequent polling must remain fresh. A failed
worker future, failed polling or stalled supervisor stops HTTP admission and fails
liveness for process replacement. The observer reports this actual health.

Shutdown requests cooperative cancellation and waits up to 90 seconds for the
scheduler. A worker that has not drained retains its connection; the host reports
a shutdown error and Kubernetes enforces the pod termination deadline. This is not
proof that arbitrary LLM/network work can be interrupted safely. Total HTTP and
scheduler drain timing, forced deletion and partition recovery remain release gates.
The ordinary Evolve library retains its existing optional scheduling configuration;
the operator host explicitly enables one worker per replica.

The independent TLS process test now completes a real queued dry-run retention job
against PostgreSQL and closes all three persistent application connections (two
HTTP clients and one scheduler) on SIGTERM. This does not establish the full
auxiliary-connection budget or real-model behavior.


## Personal-memory MCP

The runtime serves streamable HTTP at `https://<host>:8443/mcp/`. It mounts only
these native ALTK-Evolve tools, with host-owned identity:

- `store_user_facts(message: str, enable_conflict_resolution: bool = false)`:
  extracts facts with the configured LLM and saves through Evolve's hooks/backend.
- `retrieve_user_facts(query: str | null = null, limit: int = 5)`:
  retrieves facts for the exact configured namespace and authenticated subject;
  no default-user fallback. Limit is between 1 and 100.

Tool schemas exclude user, agent, namespace and metadata overrides; unknown
arguments are rejected. All OIDC protocol requests, including discovery, require
`evolve:read`; saving additionally requires `evolve:write`. Each HTTP request
verifies credentials; stateless transport permits routing across replicas without
session affinity. The native handlers borrow an exclusive pooled client through
Evolve's context injection seam; cancellation does not release a still-running
worker's database connection. MCP transport lifespan starts and stops with the
runtime's pool and scheduler. Existing HTTPS, readiness and drain apply.

Authentication remains optional for ordinary local Evolve usage. Upstream's
native local MCP launcher retains its existing unauthenticated interface. For a
fixed-identity standalone runtime, explicitly set `auth_mode` to `Local` and
`local_user_id` to a nonblank, non-default identity; issuer/audiences can then be
omitted. Local mode grants personal read/write to that configured identity and
rejects bearer headers and tool identity overrides. All callers share that local
identity. `OIDC` is the default; absent/invalid credentials never fall back to
Local mode. Operator deployments continue to configure OIDC. TLS remains required
by this runtime's entrypoint in either mode.

`tests/test_mcp.py` exercises real streamable-HTTP initialize/discovery/tool calls,
RSA-signed OIDC claims, native Evolve handlers, filesystem persistence, concurrent
two-user isolation, rejected tenant/identity/scope overrides, lifecycle shutdown,
and explicit Local mode. Extraction is deterministic in this offline suite; real
LLM, pgvector and cluster acceptance require separate integration execution.

## Durable learning preview

With a compatible upstream learning-service build, the runtime can accept durable
learning jobs from external history. This preview defaults to disabled. Configure:

```json
{
  "application_id": "my-application",
  "history_mode": "external",
  "learning": {
    "enabled": true,
    "allowed_profiles": ["application-learning"],
    "input_ttl_seconds": 86400,
    "max_attempts": 3,
    "lease_seconds": 60,
    "max_input_bytes": 1048576,
    "poll_seconds": 1
  }
}
```

An administrator must create an allowed, nonempty processing profile before
submission. This host does not expose the unscoped native profile API. Tenant,
namespace, subject and application form the trusted job scope; application is
fixed configuration, never a caller-selected JSON field. OIDC and fixed-identity
Local authentication both work. Managed-history storage is not implemented in
this preview: enabling learning with `history_mode: managed` fails configuration
validation, and disabled managed mode advertises no archive or learning operation.

Authenticated `GET /api/evolve/capabilities` and
`GET /api/evolve/openapi.json` describe the applicable supported operations.
MCP `tools/list` omits mutations for read-only credentials; calling them directly
still fails authorization. MCP and REST use the same service and scope:

| REST | MCP | Permission |
|---|---|---|
| `POST /api/evolve/learning-jobs` | `learn_from_trajectory(submission)` | read + write |
| `GET /api/evolve/learning-jobs?limit=50&cursor=0` | `list_jobs(limit=50, cursor=null)` | read |
| `GET /api/evolve/learning-jobs/{job_id}` | `read_job(job_id)` | read |
| `POST /api/evolve/learning-jobs/{job_id}/cancel` | `cancel_job(job_id, expected_revision)` | read + write |
| `POST /api/evolve/learning-jobs/{job_id}/retry` | `retry_job(job_id, expected_revision)` | read + write |

REST submission accepts the core `LearningSubmission` object directly; MCP wraps
it in the named `submission` argument. It contains `submission_id`, `trajectory`
(with mandatory stable batch identity), `processing_profile`, and `evidence`.
REST cancel/retry bodies contain only `expected_revision`. Same-input retries
return the original job; changed input under the same submission ID conflicts.
Corrections require a new batch revision and submission ID. Job reads/actions
cannot cross user/application scope. Status responses expose scoped receipts and
evidence references, never transient conversation payloads or provider errors.

A succeeded job means processing completed. `result_status: pending_evidence`
means candidate output is not yet validated for serving; normal retrieval excludes
it. Result IDs and source references do not establish claim-level evidence validity.
The optional Evolve-owned `/ui/` view uses the same scoped APIs and needs no customer
agent UI integration; static assets are included when that UI is packaged.

Temporary input is plaintext in PostgreSQL, bounded by the configured TTL; this
preview does not provide application-level encryption. Database, volume and backup
protection are deployment responsibilities, and live-table purge does not erase
historical WAL/backups. Immutable receipts/digests/evidence references can outlive
input. An existing profile's settings and revision are pinned at acceptance.

One extra exclusive learning client initializes before HTTP admission. It is reused
by the worker without resetting process-global hooks; request operations borrow
from the existing bounded pool. Queue transactions and worker heartbeats use
additional short-lived connections, so database capacity planning must include
those connections in addition to entity clients and retention workers. Worker
infrastructure failure stops admission; provider/model execution still relies on
configured timeouts and the process termination deadline during shutdown.

Validation: `tests/test_learning_api.py` covers transport/mode/authentication
parity and cross-user rejection with core schemas plus a scoped fake service;
`test_learning_worker.py` covers ownership during drain and failed supervision.
`test_learning_postgres.py` uses a disposable PostgreSQL admin DSN in
`EVOLVE_LEARNING_TEST_DSN`, creates and removes its own database, and executes
native processing through authenticated MCP and REST. Its embeddings/processor
are deterministic; it does not claim live-model or cluster fault qualification.

### Links back to a custom agent

An agent can include optional `conversation_url` in `save_trajectory` (MCP or
REST managed-history submission), alongside `conversation_id` and `messages`:

```json
{
  "conversation_id": "chat-42",
  "conversation_url": "https://my-agent.example/conversations/chat-42",
  "request_id": "chat-42-turn-7",
  "messages": [{"role": "user", "content": "I prefer concise shipment updates."}]
}
```

For `learn_from_trajectory`, put the same field in `evidence.conversation_url`.
For automatic Langfuse ingestion, set `metadata.conversation_url` on the **root
observation** whose session ID identifies the conversation. The URL should point
to the custom agent's UI; it need not point to Langfuse.

The link is optional source metadata, preserved in each derived memory's
supporting references and returned by `inspect_memory_evidence`. It is not a
memory claim or a source-fetch endpoint. Evolve never requests it. The inspector
opens it in a new tab without sending a referrer; without it, the conversation ID
remains copyable. Only absolute HTTP(S) URLs without embedded credentials are
accepted; HTTP supports local agent UIs. The destination enforces its own access
control. Do not include tokens or secrets in the URL.

Supply a stable URL when submitting the conversation. Retrying an existing
request with changed metadata follows the existing idempotency/conflict rules;
this field is not an API to rewrite links on previously learned memories.

### Administration and memory preferences

The public runtime owns application-scoped administration through the same typed
MCP tools and REST `/api/evolve/actions/*` operations. Its Carbon UI exposes:

- `admin_list_memories`: cross-owner inventory filtered by owner and state.
- `admin_list_users`: observed accounts from scoped memories, preferences and
  learning receipts; searches ID text or an exact conversation reference.
- `admin_read_user_diagnostics`: administrator-only effective preferences and safe
  processing outcomes for a selected user/conversation. Historical result IDs are
  compared with currently owned memories; truncated inventories return unknown
  presence rather than false absence. These operations never expose memory content,
  conversation payloads or raw exceptions, and do not change preferences or retry
  processing. Identity provisioning and an enterprise people directory remain hub
  responsibilities.
  Namespace/application come from authenticated host configuration. Results omit
  content, titles, source excerpts and arbitrary metadata; owner identifiers and
  operational timestamps remain visible to authorized administrators.
- Native retention policy editing/deletion, candidate inspection, mark/sweep,
  schedule management, job inspection/cancellation and interrupted-job
  acknowledgement. Recovery requires explicit confirmation that the owning worker
  has stopped; it neither retries a job nor rolls back committed changes.
- Revisioned processing-profile edits. Accepted learning jobs keep their pinned
  plans; subsequent batches use the new revision.
- `read_memory_preferences`, `write_memory_preferences` and
  `write_instance_memory_preferences`. Personal changes require write permission;
  application-wide changes require admin permission. Updates use observed
  revisions and durable PostgreSQL storage. Instance-off overrides user-on.

Disabling memory preserves inspection/deletion and source history. The runtime
blocks fresh recall and direct extraction, and the learning service checks the
preference before generation and under a shared lock before committing candidates.
Already-returned context cannot be removed from an agent's prompt. Managed history
still archives turns atomically, with a cancelled `memory_disabled` receipt and no
queued extraction. External learning submissions are rejected while disabled.
Re-enabling does not automatically replay skipped history.

These capabilities belong to Evolve. The private hub remains responsible for
enterprise identities/role assignments, tenant provisioning and deployment
orchestration. The public runtime validates trusted claims and permissions; it
neither provisions tenants nor exposes role-assignment controls. This increment
adds no legal-hold controls.

This preview requires the matching core `MemoryPreferences` service and learning
admission/commit guard changes. The development PoC image includes them; upgrading
only the frontend or using an older core wheel is insufficient.

Browser authentication is a deployment integration, separate from API token
validation. See [browser integration](../docs/auth/browser-integration.md) for
Local, enterprise gateway and existing-agent session patterns, the sign-in
challenge contract, and qualification limits.
