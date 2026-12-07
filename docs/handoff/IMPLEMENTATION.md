# Implementation plan and acceptance criteria

## Repository shape

Suggested public repository layout:

```text
api/v1alpha1/                  Go EvolveMemory types, markers, deepcopy generation
cmd/manager/                   Public local operator entrypoint only
internal/controller/           Reconciliation, conditions, watches, ownership
internal/render/               Deterministic workload/Service/policy builders
internal/catalog/              Supported runtime/image/schema/embedding matrix
internal/validation/           Spec and local dependency validation
config/crd/bases/              controller-gen generated CRDs
config/rbac/                   Minimal operator permissions
config/manager/                Operator deployment
config/samples/                Standalone sample EvolveMemory
runtime/                       Public standalone authenticated host, if not upstream
runtime/tests/                 Scope, JWT, storage binding, fencing, health, lifecycle
bundle/ or charts/             Choose one initial installation packaging path
hack/                          Local kind/envtest setup, generation and checks
test/                         envtest, isolated-cluster and contract-consumer tests
 docs/                         Installation, API, operations, recovery, compatibility
```

Use Go, Kubebuilder and controller-runtime versions pinned at implementation time; choose and test a supported Kubernetes baseline then. This document does not assert that today's latest toolchains are mutually compatible. Record tool versions and generated manifests. Keep Python runtime adapter dependencies separately locked and reproducible. Avoid importing CUGA.

The handoff's YAML is a contract prototype. Once implementation starts, Go API types/markers and controller-gen become the manifest source of truth. Add a compatibility test comparing generated schema semantics with the agreed prototype; intentionally reconcile differences before release rather than maintaining two drifting schemas.

## Slice 0 — confirm prerequisites and record decisions

Deliver ADRs for: public/private boundary; API group; singleton/DB isolation; auth and transport; storage binding/fencing; retained deletion; runtime/package compatibility. Confirm registry ownership, license, image/model redistribution and Kubernetes/OpenShift test targets. These are maintainer decisions, not enterprise product logic.

Inspect the pinned Evolve release rather than coding against unpinned main. Verify its router signatures, full API semantics, local SQLite usage, hooks, scheduler lifecycle, startup/schema behavior and runtime dependencies. Prove which state is persistent. If upstream lacks any required operation, implement or upstream that capability explicitly; never invent an environment variable or assume a sidecar enforces tenant scope.

Exit: compatibility matrix draft, runnable minimal host, documented blocking upstream changes. The initial operator must not mark tenant deployments Ready while the secure runtime prerequisite is absent.

## Slice 1 — authenticated standalone runtime

Build authenticated REST host using the public scoped router, one shared client and scheduler lifecycle. Implement JWT claim binding, TLS, internal sanitized health/status endpoint, immutable storage binding marker and writer fencing. Pin model assets at image build; ensure offline startup does not require public model downloads. Set all writable paths explicitly.

The internal health/status endpoint can expose only version, schema/profile, binding verification, current revision, lock and scheduler health—not connection strings or memory. Bind it to a separate probe port and restrict access to kubelet probes and the controller using installation-specific NetworkPolicy rules. Verify the actual CNI's probe semantics. Runtime receives an opaque requested revision and acknowledges it only after successful initialization; do not trust a pod annotation as proof of applied configuration.

Tests:
- Valid tokens work; expired/wrong issuer/wrong audience/missing subject/wrong tenant/insufficient scope fail.
- Forged namespace/user/agent fields cannot escape bound scope; metadata cannot grant admin or modify protection fields.
- Tenant A's role cannot connect to B's database. Personal users within the same tenant cannot read each other's private facts; shared guideline semantics are explicit.
- No exposed legacy dashboard/MCP bypass. Probes reveal no data and never create model calls.
- Two runtimes against one binding: at most one admits writes/scheduled execution. Connection/lock loss gates writes and scheduler; takeover waits for verified ownership.
- Missing/mismatched DB markers, embedding mismatch and wrong local-state binding fail closed.
- SIGTERM drains and joins scheduler; SIGKILL/restart preserves data and respects Evolve recovery.
- schedulerEnabled=false prevents new scheduled admission without deleting schedules; manual administrative operations remain correctly authorized.

Exit: runnable public dependency-independent Evolve host; real TLS/auth/storage acceptance tests. Operator development may proceed in parallel with a test runtime, but production release requires this slice passing.

## Slice 2 — CRD and simplest local reconciliation

Generate EvolveMemory types/schema from CONTRACT.md. Enable status subresource and map-keyed conditions. Implement schema/CEL immutable transitions and controller validation, defaulting and public reason vocabulary. Atomically claim one allocation per namespace; report collisions without provisioning a second workload.

Render one StatefulSet with an explicit retained PVC, Services, ConfigMap, runtime ServiceAccount and NetworkPolicy. Use ownerReferences only for deletable compute/config children. Retained PVC has labels/annotations recording the originating CR UID and binding, but no owner reference. Avoid automatic adoption if a pre-existing object's binding/UID ownership is unexpected. Existing external Secrets/database have no new ownerReferences.

No privileged startup DB account: preprovision database, pgvector and scoped role. Adapter initializes only the approved empty allocation and must coordinate schema changes. Database creation privilege is neither required nor automatically granted.

Exit: apply a valid EvolveMemory to a disposable cluster and get a working TLS endpoint, backed by external test PostgreSQL and PVC, without any hub.

## Slice 3 — watches, revision reporting and failure behavior

Index Secret references, watch child status and use rate-limited bounded retry. Validate secret contents in memory; mount credentials or use Secret refs, never copy them to generated ConfigMaps or command arguments. Minimize cached Secret access to watched namespaces; do not expose secret values in debug logs.

Compute desired revision from canonical non-secret intent plus resource identities/resourceVersions and catalog version. Revision must not encode Secret values; persist enough opaque state to survive operator restarts without spurious perpetual rollouts. Runtime status acknowledgement advances appliedRevision. Validate revision equality, current spec generation and actual running image/version when setting Ready.

Implement meaningful conditions for pending PVC, unreachable DB, unavailable JWKS, unsupported versions, auth/credential failure, failed startup, image pull failure and blocked upgrades. Existing safe runtime should remain serving where feasible during an invalid proposed change, while Ready reflects unapplied desired state. Keep condition messages sanitized and stable reason codes.

Exit: operator restart is idempotent, Secret rotation triggers exactly the necessary rollout, invalid updates never silently activate a fallback and hub-compatible status is accurate.

## Slice 4 — lifecycle, retained deletion and compatible upgrade

Implement Running/Stopped semantics, safe finalization and an explicit public compatible-release catalog. Stopping must not be mistaken for unhealthy desired state; report Stopped=True only after confirmed shutdown/fencing. Use StatefulSet ordered replacement with runtime DB guard; pod count alone is not a distributed lock.

For alpha, compatible releases may restart after preflight. Reject all releases requiring incompatible/destructive migrations with UpgradeBlocked and retain the old serving release where possible. Do not create a universal migration hook or allow arbitrary user scripts. Document backup prerequisites and a manual recovery path; if no verified backup is available, do not claim rollback safety.

Deletion tests must cover operator crash during finalization, failed/stuck pod termination, unreachable node, force-deleted pod, absent DB and object removal/recreation. Preserve external DB and retained PVC, and block unsafe adoption on recreation. Include a specific namespace-deletion warning: Retain cannot prevent an administrator deleting the namespace/PVC.

Exit: data remains intact through operator/runtime restart, normal stop/start, compatible upgrade and CR deletion; failure paths remain honest and non-destructive.

## Slice 5 — public consumer contract and distribution readiness

Use a small generic test consumer to SSA an EvolveMemory, wait on the documented Ready/Stopped predicates and read sanitized status. It represents any hub/GitOps client. It must not import enterprise code or require enterprise credentials, ACM or OCM.

Test managedFields ownership conflict behavior: consumer owns spec; operator owns status/finalizer/children; neither silently forces the other's fields. Secret updates must not fool the consumer into accepting stale Ready. Tests should also deliver stale copied status to prove the consumer checks generation/revision/freshness.

Prove standalone installation from a clean namespace and no other custom CRDs. Public installer must not create a hub deployment or request access to remote clusters. Enterprise integration can be implemented separately after this test contract passes.

## Slice 6 — packaging and release

Publish CRD/schema, API types, RBAC, operator and runtime images with immutable digests, SBOMs and compatibility matrix. Pick an initial Helm or Kustomize installation path; add OLM/OpenShift packaging only when demanded and tested. Include namespace-scoped and explicitly privileged multi-namespace installation guidance.

CI gates: generated code/schema freshness, Go unit tests and vet, runtime unit tests, envtest, disposable Kubernetes e2e, container vulnerability/license checks, schema compatibility diff and install/upgrade/delete smoke. Run actual TLS/OIDC/pgvector/network-policy tests with an enforcing CNI before claiming security isolation. Plain kind with an unenforcing CNI is insufficient evidence.

## Test layers

| Layer | What it proves | What it cannot prove |
|---|---|---|
| Unit/render | Deterministic child configuration, ownership labels, defaults, status transitions | API admission, Kubernetes scheduling, networking or data durability |
| envtest | Real CRD schema/CEL/defaults/status/SSA behavior and controller reconciliation | StatefulSet controller, kubelet, PVC attach or NetworkPolicy enforcement |
| Disposable Kubernetes | Actual workloads, Secrets, TLS, pgvector, PVC lifecycle, singleton restart and readiness | Real provider reliability unless enabled; a different production CNI/topology |
| Two-tenant security | Cross-tenant/user rejection across every exposed API and DB role, denied network routes | Enterprise private authorization logic |
| Opt-in real-model | Actual extraction, stored preferences, fresh-session attributed retrieval and guideline transfer | Deterministic LLM output across every future version |

Use a deterministic fake model for normal CI transport/flow tests, but do not call that proof of real extraction. An opt-in release test should run the synthetic preference and fraction-probability lesson from the local rehearsal: validate actual saved records and attributed recall, not merely HTTP 200 or a plausible answer. Never put personal datasets in CI. Failures must preserve sanitized evidence and clean up only that test's namespaces/volumes.

Required failure cases: auth claim substitution; missing namespace filters; malformed Secrets; credential rotation; provider timeout; DB unavailable; PVC pending; wrong binding; incompatible image/version; overbroad egress rejected; hooks fail closed; runtime killed during retention; controller killed during reconcile; namespace allocation races; stale hub status; SSA ownership conflict; singleton fencing after partitions; CR deletion preserving data.

## Definition of done for public alpha

A person can install only the public operator, provide ordinary documented prerequisites and create EvolveMemory to obtain an authenticated tenant memory endpoint. Real synthetic save/recall and retention-admin reads pass; secret rotation, restart, stop/start and non-destructive CR deletion behave as documented. Another independent consumer can manage it using only the published CRD/status contract. There is no enterprise hub code, no hidden CUGA dependency and no claimed HA or migration capability that was not tested.
