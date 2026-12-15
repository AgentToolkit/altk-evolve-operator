# Hosted memory workflows

The runtime exposes the same scoped operations through MCP, authenticated OpenAPI
and its standalone `/ui/` workspace. Identity comes from verified OIDC claims or
an explicitly configured fixed Local identity. Tenant, namespace and application
are deployment settings. Request bodies cannot override them.

## Modes

| History | MCP submission | REST submission | Archive |
| --- | --- | --- | --- |
| Managed | `save_trajectory` | `POST /api/evolve/history/trajectories` | Evolve owns conversation history |
| External | `learn_from_trajectory` | `POST /api/evolve/learning-jobs` | Source remains authoritative; job input has bounded TTL |

Both rows support Local and OIDC. Discovery omits the other submission operation;
calling it directly fails. Local receives the fixed owner's read/write/admin
permissions. It provides no multi-user authentication. OIDC never falls back to
Local. The operator defaults to OIDC; `spec.auth.mode: Local` requires an explicit
`localUserID` and prohibits issuer/audience settings. Authentication identity is
immutable on an existing resource.

Managed input requires only `conversation_id`, `request_id` and `messages`.
Optional event IDs preserve the source's stable identities. Reuse `request_id`
for a delivery retry. A stable `batch_id` plus changed content creates a source
revision. Evolve derives source references and digests. `processing_profile`
defaults to the first configured profile. `outcome` must be explicit; completion
and saving never imply task success. Optional context messages are distinguished
from new contributing messages.

Standalone `evolve-runtime --config runtime.json --http` is available only for
Local. TLS is the default; HTTP and TLS flags are mutually exclusive. Bind any
host-published HTTP port to loopback. Operator Services continue to use HTTPS in
both auth modes.

## Management surface

`GET /api/evolve/capabilities` lists permitted operation names.
`GET /api/evolve/openapi.json` describes the deployed, authorized schemas.
Each management operation is a named MCP tool with ordinary keyword arguments
and `POST /api/evolve/actions/{operation}` with an equivalent JSON body.
This small shared adapter delegates to native storage, profile, retention and
evidence services; it does not create a second processing engine.

- Memory: list/read/delete, title/category edits, scoped guideline retrieval,
  candidate/evidence inspection, content edits with revision checks, verification,
  additional source support and evidence-preserving consolidation.
- Profiles: list/read/create/update. Configured allowlisted profiles are readable
  by users and editable by admins. Personal aliases resolve to keys derived from
  all four trusted scope dimensions. Personal profiles can execute through the
  same queue. Ordinary users cannot select custom processors or model/provider
  routing through profile edits.
- Attribution: retrieval returns IDs and stable type/content SHA-256 revisions and means only
  retrieval. `record_memory_attribution` explicitly records `supplied_to_model`,
  with `event_id`, `conversation_id`, `turn_id`, `entity_ids` and exactly matching
  `entity_revisions`. Stale revisions fail with 409. Receipts are scoped,
  content-free and idempotent; they do not assert effectiveness or task success.
- Learning jobs: list/read, revision-checked cancel and retry. Processing success
  is separate from evidence publication. Pending, unsupported or withdrawn
  candidates remain unavailable through ordinary personal reads.
- Managed conversations: list/read/delete. Source deletion and derived-memory
  withdrawal use the core's lifecycle rules, separately from physical memory
  retention and legal holds.
- Administrator retention: native policies, application-scoped schedules,
  preview/run, job inspection/cancellation, content-free audit and legal holds.
  These are application administration, not per-user destructive sweeps.
  Administrator status alone does not grant private evidence access.
- Protection: actual configured write/egress plugins and fail behavior are visible.
  Changing protection requires deployment configuration and a supervised restart.

The existing personal `/api/evolve/memory/*` routes remain available, bound to the
configured application. Only title/category metadata is accepted from personal
fact writes. Identity, evidence verification and protection fields are server-owned.
New direct-user facts carry a trusted `user_asserted` origin; older unannotated
manual records are shown as `unverified_legacy`. Manual edits do not fabricate
external evidence. Learned content edits always re-enter evidence validation.
Records without application identity are not silently adopted into an application.
Legacy `/manage/*` writes remain closed; use the scoped named operations.

## Learning status

The admin-only `admin_learning_status` operation backs the Status timeline. It
aggregates the full tenant/namespace/application scope in a read-only database
snapshot, with bounded paginated request details. It never reads conversation
payloads or exposes arbitrary error text. `hours: 24` shows the current UTC hour
and previous 23 hours; `hours: 168` shows today and the previous six UTC days.
The current bucket is partial. Counts are requests by recorded terminal outcome,
not numbers of newly created or corrected memories. `result_count` is the number
of distinct memory references recorded for that request.

`bucket_start` selects a returned period, `state` selects a request status, or
`error_code` opens a safe problem group. These selectors are mutually exclusive.
Active states include all currently pending work, even if accepted before the
chart window. Terminal-state details stay within the selected window. Current
waiting age includes queued requests and requests awaiting retry, measured from
acceptance. Expired leases are reported as requiring worker-recovery inspection,
not proof that a particular dependency is down. Missing history is reported as
unavailable, never as evidence of healthy zero activity. Counts reflect retained
receipts; this projection is not a replacement for long-term telemetry storage.

## Sources and lifecycle

An optional runtime `sources_secret` points to a JSON array of
`LangfuseSourceConfig` objects. The operator mounts `sources.json` from
`spec.sourcesSecretRef`, watches that Secret and includes its version in rollout
revision calculation. Connector credentials never enter the runtime ConfigMap.
Bindings must match the runtime's tenant, namespace and application; Local also
requires the fixed local subject. Source ingestion is available only with enabled
external learning.

Source discovery and evidence verification each use dedicated preinitialized
clients. Every client is constructed before any scheduler, connector, learning
worker or HTTP handler runs, because core hook configuration is process-global.
Infrastructure failure stops admission; source outages leave previously verified
memories serving and new candidates pending. Operational source errors are separate
from memory validity. No grace cutoff is inferred.

`delete_source_conversation` is a separate, explicitly confirmed UI operation.
It requires admin permission **and** ownership of the exact mapped source scope.
The connector verifies the whole external trace before issuing deletion and
retains durable intent/receipt state. Deleting an Evolve memory does not delete
its source. Deletions performed elsewhere still require an authoritative source
notification: missing records or listing absence are not proof of deletion.

Temporary accepted inputs remain plaintext PostgreSQL JSONB with TTL. Archive,
audit, attribution and backup retention are distinct responsibilities. Semantic
support is a model judgment with checked exact source spans, not a proof of truth.

## Validation of this increment

The runtime suite passes 37 tests with eight subtests (nine optional service tests
skipped without service variables). Five explicit PostgreSQL tests include all
four auth/history combinations and both submission transports, evidence
publication/withdrawal, direct edits, personal profile execution, attribution,
legal holds and native retention policies/schedules. Six UI/model browser checks
pass, including memory-card evidence and revision-prefilled editing. Go
unit/vet/build, API-server admission/controller tests and the schema checker pass.
These checks use deterministic processor/judge fixtures; source connector and
real-model deployment qualification remain separate integration evidence.

### Learning configuration ownership

The administration Status page reports learning configuration and protection
coverage without offering profile or model edits. Profiles named in
`learning.allowed_profiles` are deployment-managed and cannot be changed through
the scoped management API, including by administrators. Personal profile writes
must retain the `evolve.facts` processor; guidelines are optional. Configuration
missing required fact learning is reported as needing attention, not as disabled
by a user switch. The separate Enable Memory preference is stored in PostgreSQL
and gates memory operations; it does not rewrite the deployment's learning profile.

Protection coverage is reported separately for memory writes and model requests.
Enabled protection names are shown for each stage; an empty plugin list is shown
as Not configured. These names describe configuration, not a runtime health check. Changes to protection filters remain owned by
deployment configuration.

Workspace sections have stable browser routes: `/ui/memory`, `/ui/admin/status`,
`/ui/admin/memories`, and `/ui/admin/retention`. Navigation updates browser history;
refresh and Back/Forward restore the selected section. Existing `#memory`, `#admin`,
and `#ask` entry links remain supported, and conversation query parameters survive
section changes. The runtime serves the application at these explicit paths while
missing static assets still return 404. Deployment proxies must forward `/ui/*`,
not only `/ui/`, to the runtime. API authorization remains unchanged.

When protections are enabled, the runtime preset includes READI semantic detection
(spaCy `en_core_web_trf`, CPU), regex personal identifiers and secrets, on memory
writes and model egress. READI is included by default in this preset, matching
CUGA's semantic extractor selection. The image packages the model and CPU PyTorch;
build-time acceptance checks must redact a person name as well as identifiers and
secrets. Runtime model download is not a setup requirement.

Standalone deployments can set `redaction: true, semantic_redaction: false` to
retain regex identifiers and secrets without READI. The latter setting defaults
to true for backward compatibility; it has no effect when redaction is disabled.
This deployment setting is not an editable browser control.
