> **2026-12-10 preview update:** The Carbon memory workspace, admin tools, browser gateway contract, and hardened standalone launcher are published. `runtime/UPSTREAM_REVISION` pins the complete core integration (including namespace-store and supervised retention APIs), plus the memory preferences/provenance/scored-retrieval patch. The image build now checks those core contracts before downloading models. See [browser authentication](auth/browser-integration.md) and [local setup](../examples/local/README.md). These are development-preview capabilities, not production qualification.

> **Hosted parity development:** The capability adapter now covers managed/external submission, scoped management, evidence and source workers, fixed Local operator configuration and the standalone UI. See [runtime/CAPABILITIES.md](../runtime/CAPABILITIES.md). This increment depends on the matching preview core evidence/history and source connector changes; it is not a released upstream feature claim.

> **Current status (2026-12-07):** This standalone repository is published as an unreleased implementation preview. The runtime builds against ALTK-Evolve 1.10.0 plus [upstream PR #499](https://github.com/AgentToolkit/altk-evolve/pull/499), pinned in `runtime/UPSTREAM_REVISION`. Native MCP, explicit standalone Local/OIDC modes, optional HTTPS CA trust, and offline real-model container builds are implemented. Operator deployments require OIDC. Go checks, API-server tests, schema validation, 104 upstream unit tests and six real PostgreSQL integration tests passed. Runtime tests pass against the current upstream base. Earlier sections below record historical increments and their limitations; they do not override this summary. Multi-node failover, load/connection budgets, complete stop/resume/deletion acceptance, production dependency/model locks and OLM/image releases remain unfinished.

> **Design update (2026-11-10):** The current agreed direction is in docs/CURRENT-DESIGN.md (repository root); the implementation below remains the earlier incomplete scaffold. See the scaling assessment for new evidence.

# Implementation ledger

## Latest increment: supervised per-replica retention scheduling

Each runtime now initializes an exclusive scheduler client before admitting HTTP
traffic and runs one worker against existing durable PostgreSQL claims. Upstream
polling surfaces worker infrastructure failures and supports a successful-poll
callback; local shutdown participates in cooperative execution cancellation.
Stalled/failed scheduling stops admission and liveness. Runtime observation now
reports actual scheduler health. Shutdown waits for scheduler ownership to end
before closing its connection; uncooperative work remains subject to pod termination.

Validation: 31 upstream unit tests; explicit PostgreSQL concurrent-claim integration;
19 runtime tests with PostgreSQL. The independent TLS process additionally completes
a real queued dry-run retention job and SIGTERM closes all three persistent client
sessions. Forced in-flight LLM interruption, partition recovery, total drain budget,
full cluster replica failover and real-model work remain unqualified.

## Latest increment: authenticated per-pod runtime observation

The production manager now wires an observer that contacts every pod over verified
TLS, authenticates with a domain-separated credential-derived token, and validates
fresh challenges, Pod UIDs and loaded revision/binding identities. The runtime
reports installed package versions and actual pool health. NetworkPolicy allows
the same-namespace operator. Scheduler health remains false pending integration;
this increment does not make the complete service Ready.

All 17 runtime tests pass with PostgreSQL, including independent-process TLS status
observation and graceful shutdown. Go TLS observer tests pass under the race
detector, including stale challenge, wrong identity, redirects, TLS name mismatch
and unhealthy reports. Go tests/vet/build pass; Kubernetes 1.33 API-server tests
cover the updated manifests. Full workload/CNI, scheduler and real-model acceptance
remain outstanding. See runtime/README.md for the protocol.

## Latest increment: stop/resume fencing and stale reconcile protection

Stop now excludes database writers before reporting Stopped; resume preserves data
and rotates to an immutable epoch-specific credential Secret. A database lifecycle
ledger rejects stale CR generations, including delayed stop requests after resume.
Generated old-epoch Secrets are removed on destructive CR deletion. PostgreSQL 16
integration/race tests cover reconnect rejection, preserved data and stale intent.

Child creation is atomic; update/delete operations use resource-version/UID
preconditions and reject newer generation annotations. The controller transfers
only its initial field ownership to its SSA manager and never forces foreign
fields. Admission/controller envtests pass against Kubernetes 1.33.0, including
foreign-field preservation and atomic creation. Go tests, vet, build and the
current schema checker pass. Full workload-cluster stop/resume remains unqualified.
See `docs/DATABASE-LIFECYCLE.md` for the current contract.

## Latest increment: Deployment/HPA/PDB and administrator images

Replaced the singleton renderer with a Deployment, HPA and PDB. Runtime defaults
are minReplicas=2, maxReplicas=10 and concurrency=4; CPU HPA target is initially
70%. Rolling updates allow one surge and zero unavailable replicas; node spreading
is capacity-aware. SSA omits replicas, while a separate bootstrap manager seeds
the minimum. API-server tests prove a simulated HPA count of seven survives normal
reconciliation. Stop/deletion removes scaling before compute. Missing metrics and
insufficient node spread have explicit conditions.

Administrator-selected runtime.image now bypasses catalog membership without
implying readiness. Version changes still require a compatibility/migration path.
Rollout checks require all current owned Pod UIDs and the desired revision/image;
partial, duplicate and stale acknowledgements are rejected. The authenticated
observer that obtains these acknowledgements remains missing.

Generation, Go tests/vet/build, envtest, schema checks and Kustomize rendering pass.
CPU scaling under LLM waiting, total DB connection budgets, node/pod failure,
rolling updates on a real cluster, stop/resume and OpenShift qualification remain
release gates. See `docs/SCALING-CONTRACT.md`; this is not an HA acceptance claim.

## Latest increment: provisioning wired into reconciliation

The main reconciler now invokes StorageManager before compute and on destructive
deletion. The CRD requires immutable provisioningSecretRef/templateDatabase and
defaults deletion to Delete; localState is removed. The controller persists a
hash of the target host/port/control database/template before external effects,
rejects target changes, configures verified PostgreSQL TLS, and reads credentials
through an uncached reader. Provisioner passwords can rotate without changing the
target binding. Runtime manifests mount only generated credentials, use the
standalone TLS config/probe contract, omit local SQLite PVCs, and omit fixed UIDs.
Per-resource allocation Leases allow independent CRs in the watched namespace.

Deletion scales down, waits for matching pods to disappear, invokes database
writer exclusion/deletion, removes generated credentials, optionally removes a
verified legacy supplemental PVC, then releases the finalizer. Failed cleanup
retains the finalizer. Stopped instances still await verified shutdown and retain
data; full stop/resume support remains incomplete.

`make generate test vet build`, `make envtest`, the updated current-contract schema
checker and Kustomize rendering pass. API-server tests cover the revised contract
and main-reconciler cleanup failure/retry with an injected database provider.
Real PostgreSQL provider tests are recorded separately; a complete controller +
PostgreSQL + Kubernetes runtime lifecycle test has not yet passed. The singleton
workload, empty catalog gate and runtime acknowledgement are the next major gaps.

## Latest increment: generated runtime credential lifecycle

Added controller-package StorageManager methods that persist random immutable
runtime Secrets before database provisioning, resolve competing creation through
a direct reader, reject ownership/endpoint mismatches, and delete Secrets with
UID/resource-version preconditions only after database cleanup succeeds. The
database ledger now rejects replacement passwords via a persisted digest.
`make test vet build` and `make envtest` pass; the real API server verifies
immutable credentials, competing creation and preservation on blocked deletion.
Real PostgreSQL/race tests also pass with replacement-password rejection.
The main Reconcile method still uses the old CRD/storage contract and does not
invoke StorageManager; replacing that contract is the next implementation step.

## Latest increment: scoped database provisioner and destructive cleanup

Added `internal/database` with an allocation ledger, per-UID serialization,
restricted runtime role creation, cloning from an administrator-prepared pgvector
template, ownership checks, deletion barriers, and durable deletion tombstones.
Real PostgreSQL 16 tests pass using a non-superuser provisioner with CREATEDB and
CREATEROLE, including concurrent retries, unknown allocation rejection, deletion
before creation, active-session termination and rejected reconnection. Race
testing passes; `make test vet build` passes. This module is not yet wired to the
controller or generated Secret lifecycle. See `docs/DATABASE-LIFECYCLE.md` for
the concrete contract and remaining crash/restore/provider qualification work.

## Latest increment: database failure detection and TLS process validation

The client pool now checks connections before borrowing and polls idle clients.
Failure stops admission and fails liveness to request pod replacement without
resetting process-global protection hooks in a serving process. Fifteen runtime
tests pass, including terminating a real PostgreSQL session and observing both
probes fail. An additional independent-process test passes for TLS verification,
HTTP routing, and SIGTERM shutdown with all application DB sessions closed.
Network blackholes, forced in-flight cancellation and Kubernetes replacement
recovery remain unqualified. This supersedes the initialization-only health
limitation in the prior increment below.

## Latest increment: real authenticated runtime assembly (2026-11-10)

Added bounded exclusive clients, startup/drain lifecycle, real-router application
assembly, and a TLS entrypoint loading separate database credentials. Thirteen
runtime tests pass, including signed-OIDC concurrent private-memory reads against
PostgreSQL. The controller still emits the old configuration and is not wired to
this host. Readiness currently covers initialization/admission, not ongoing DB
health. See `runtime/README.md` for invocation and remaining runtime gates, and
`outputs/RUNTIME-PROGRESS.md` for the evidence boundary.

## Latest increment: pluggable namespace metadata (2026-11-10)

The upstream checkout now has a namespace-store protocol, backward-compatible SQLite default, and an optional PostgreSQL catalog. PostgreSQL and Milvus accept explicit injection; filesystem rejects unsupported injection. Existing entity allocations are not silently adopted when changing catalogs. The runtime client factory explicitly selects the PostgreSQL store. These changes remain local and uncommitted.

Validation: 78 default regression tests and 6 explicit PostgreSQL integration tests passed; the operator client factory passed shared-catalog and invalid-backend assertions in one test method. Two hardened probe pods on local Rancher Desktop Kubernetes concurrently discovered the same catalog without SQLite files. This is component validation, not a working runtime/controller deployment or HA qualification. Details are in `outputs/METADATA-IMPLEMENTATION.md`.

The historical scaffold below predates the current design. In particular its retained-data deletion behavior, singleton runtime, catalog requirement and namespace scope must not be interpreted as the agreed product specification. Current design requires instance-data deletion, redundant runtime support, and no mandatory image catalog. The full authenticated runtime, provisioning/deletion lifecycle, replicated recovery, OpenShift qualification, and release artifacts remain unfinished.

Started 2026-11-10 in an isolated standalone local Git repository. Original design is preserved under `docs/handoff/`.

Plan: inspect pinned upstream; generate typed API and CRD; implement namespace allocation, dependency validation, deterministic configuration revisions and safe reconciliation; build and test authenticated runtime prerequisites; run real API-server admission and controller tests; package namespace-scoped installation and record remaining gates.

Constraints: public EvolveMemory only, no enterprise dependencies, no CUGA, no publication or existing-cluster changes. Unsupported runtime releases must fail closed. Readiness requires runtime acknowledgement; compute creation alone is insufficient. Shutdown must be verified before releasing allocation/finalizer; PVC and PostgreSQL are retained.

Toolchain selected for local implementation: Go 1.26.4, controller-runtime v0.23.1 / Kubernetes libraries v0.35.0. Upstream inspection pin: 2c285478aec8941a2d707d60217f47daa6fc53dc. Proposed group and ownership remain subject to maintainer approval. No production runtime release is assumed.

## Delivered in this checkout

- Durable handoff; local Git repository and source pin inspection.
- Go API/markers, deepcopy, generated CRD, public Ready/Stopped consumer predicates.
- Namespace-scoped manager, leader election, atomic allocation Lease, dependency validation, desired revision calculation, Secret/PVC/child watches, 60-second health resync.
- Ownership-checked SSA without force; retained PVC; deterministic hardened singleton workload/Services/ConfigMap/ServiceAccount/NetworkPolicy.
- Empty release catalog and explicit compatibility checks; runtime Observer boundary; readiness/finalization refuse unsupported or unverified evidence.
- RSA OIDC verifier and restricted host factory; JWT and scope isolation unit tests.
- Local build recipe and namespace-scoped Kustomize preview.

## Validation results

Go unit tests, vet and manager build pass. Generated spec matches the frozen handoff's constraints, defaults, CEL and list topology. Original static schema checks pass (11 negative cases). The Kustomize preview renders locally.

Isolated envtest uses Kubernetes 1.35.0 API-server/etcd processes, never the current kubeconfig. Admission checks include defaulting, immutable binding/issuer, universal-egress rejection, audience item validation and status subresource isolation. Controller tests exercise actual API-server child admission/apply, missing dependencies, stable reconciles, Secret-version rotation, non-GC PVC, SSA conflicts and blocked finalization. Test-only catalog injection does not start an Evolve process or qualify an image.

Runtime unit tests pass for invalid claims/signatures, trusted key discovery, rotation, cache-expiry outage behavior, unknown-key throttling, authenticated scope, selector rejection, closed legacy routes and unavailable-runtime gating. These use real generated RSA signatures and a stub router, not real Evolve memory operations.

## Completion boundary

This is **not a working public alpha or completed runtime vertical slice**. Slice 0 inspection and much of slices 2/3 scaffolding are implemented. Slice 1 remains incomplete; slices 4/5 have safeguards/contract tests but not end-to-end lifecycle proof. Slice 6 has packaging previews only.

The production manager accepts no runtime version and therefore creates no tenant service. No runtime readiness Observer is wired. No authenticated standalone runtime entrypoint, writer fencing/marker protocol, full retention mutation adapter, runtime image, offline model bundle or complete upstream dependency lock exists yet. Those are remaining implementation tasks, not merely paperwork or a request for permission.

No disposable workload cluster, real pgvector/TLS runtime, enforcing-CNI isolation, real-model recall, crash recovery, upgrade, stop/start or deletion-preserves-data acceptance tests have passed. No image build/vulnerability/license/SBOM or OpenShift gate has passed. Runtime host tests cannot substitute for those checks.

Maintainer decisions and exact upstream findings are in DECISIONS.md and RUNTIME-PREREQUISITES.md. No remote repository, push, image publication or existing-cluster install was performed. Existing demos and data were not touched.

## December 2026 bookshop preview verification

The private bookshop PoC now runs its customer LangGraph agent, browser gateway,
external Langfuse history, and two scoped Evolve instances in the owned local
Kubernetes cluster. Each Evolve instance has two runtime replicas; the cluster
itself has one node, so this is not a node-failure or production-HA claim.

The runtime investigator can read an authorized conversation from its configured
Langfuse source without creating a managed-history archive. Tests cover trusted
user/application bindings, foreign organization isolation, wrong conversation
responses, revision selection, and repeated cursors. Direct investigator
correction submission still requires managed history.

`spec.semanticRedaction` exposes the existing runtime semantic-protection switch;
its omitted default remains enabled. The PoC explicitly disables it while keeping
identifier and secret protection enabled. This does not change CUGA defaults.

Validation: generate, Go tests, vet/build, envtest, schema rejection checks, and
18 focused runtime tests passed. Live PoC checks confirmed fresh external-history
learning, subsequent MCP retrieval of that exact memory, scoped access denials,
and a focused model-backed investigation. A broader investigation produced an
unknown evidence reference and was correctly rejected. These preview results do
not supersede the production catalog/release gates described above.
