# Design

## Decisions and scope

The public operator reconciles a **namespaced EvolveMemory** into a tenant-scoped Evolve service inside the same cluster. It works with `kubectl` or any GitOps client and has no knowledge of hub clusters. The enterprise hub resolves placement, tenant plans and profiles privately, then delivers this resource and approved prerequisite references. Status is the return contract.

Tenants are not clusters. A cluster can host several tenant namespaces. The v1alpha1 deployment unit is one EvolveMemory per tenant namespace, with a dedicated database and database role. A tenant namespace is a platform provisioning responsibility, not a namespace created by this controller. Namespace quotas and tenant onboarding RBAC remain platform responsibilities.

Public responsibilities:
- Versioned CRD, local reconciliation, runtime configuration, Service/TLS, workload identity, network policies, local PVC, health and status.
- Credential/configuration changes, safe stop/start, compatible runtime upgrades, safe removal of compute while retaining data.
- Public compatibility catalog and local acceptance tests.

Excluded from initial scope:
- Hub registration, placement, cross-cluster transport, fleet upgrades, enterprise tiers/profiles, billing and private policy.
- PostgreSQL operator, DB/role provisioning, backup controller, managed Ingress/Gateway API resources, external secret syncing or certificate issuance.
- Multiple runtime replicas, autoscaling, automatic relocation, active-active writes, embedding migrations and automatic destructive schema upgrades.
- Memory-content CRDs, per-user Kubernetes objects, retention jobs implemented as Kubernetes CronJobs.

A future API version can add proven capabilities. v1alpha1 must reject unsupported requests instead of advertising them as implemented.

## Runtime topology

Each EvolveMemory owns one single-replica StatefulSet, a ClusterIP API Service, a headless governing Service, a dedicated ServiceAccount, generated non-secret ConfigMap and NetworkPolicy. A per-memory PVC contains supplemental local state; it is explicitly retained and is not a garbage-collected child. No HPA or PodDisruptionBudget that would indefinitely block draining a singleton is created by default.

External prerequisites in the resource's namespace are PostgreSQL connection credentials, model credentials and a TLS serving certificate. The PostgreSQL database has pgvector enabled and a dedicated role. The runtime has only that database's permissions; it cannot create arbitrary databases. An existing PostgreSQL operator or managed database provider can satisfy these prerequisites independently.

A one-replica StatefulSet limits ordinary rollout overlap but does not guarantee fencing after a network partition or force deletion. The runtime adapter must hold a PostgreSQL session advisory lock for the dataset binding, reject a second writer and stop serving writes/scheduling if its lock session is lost. Document availability tradeoffs: a partitioned old session may delay takeover. Do not invent an unsafe timeout that permits two writers. Upgrade tests must cover lock loss and recovery. This proposed guard is an implementation prerequisite, not a claim about existing Evolve servers.

Use one shared EvolveClient for REST operations and retention runtime in the process. The local SQLite file must live on the explicit mounted writable path. Do not share a SQLite file across multiple pods. The selected runtime catalog must identify every durable local file; PostgreSQL plus the PVC must be covered by recovery procedures.

## Standalone runtime adapter is required

The operator cannot deploy CUGA's image and call that an independent Evolve product. Build a small public authenticated runtime host, preferably upstream in ALTK-Evolve; if upstreaming is not immediately practical, keep it in this public repo under `runtime/`. Pin the upstream package and publish a distinct runtime image with a reproducible dependency/model manifest. Operator and runtime images have separate versioning and digests.

The adapter must:
- Mount Evolve's scoped REST router using authenticated, server-derived scope and start/stop the retention runtime using the same client.
- Serve TLS with a configurable bind address and port, not a fixed CUGA loopback endpoint.
- Validate OIDC JWT signature, issuer, audience, expiration and permitted algorithms using cached JWKS; fail closed for unknown keys, never fetch token-supplied URLs. An issuer allowlist/egress policy is a platform concern. Support ordinary JWKS rotation without treating identity-provider downtime as liveness failure.
- Bind every call to the EvolveMemory's immutable namespace/tenant. Require the configured audience and an `evolve_tenant` claim equal to tenantID. Derive personal user identity from `sub`; do not trust request headers/body for user, namespace, management authority or initiator.
- Require `evolve:read`, `evolve:write`, or `evolve:admin` in the verified `scope` claim as appropriate. Admin routes require a real principal and record its subject. Define an internal mapping rather than passing arbitrary user body values into MemoryScope.
- Keep application service identities distinct from end-user delegation. Initial service-account calls operate as that subject; impersonating arbitrary users is unsupported. Add explicit, tested delegation only in a later contract.
- Restrict per-user operations within tenant scope; verify all supplied agent IDs against the authorization policy or reject agent selection in the initial adapter. Tenant admins cannot escape the configured tenant.
- Expose MCP only after a scoped/authenticated wrapper exists and has passed the same isolation tests. A proxy that validates a token but forwards caller-selected namespace/user arguments unchanged is insufficient. Initial runtime supports authenticated REST; direct legacy MCP/dashboard exposure is disabled.
- Provide /livez, /readyz and /startupz on an internal probe port. Liveness detects a wedged process, not DB/LLM/JWKS outages. Readiness checks initialization, binding, lock and database state; model provider availability is a separate condition, not a periodic paid request. Use synthetic real-model acceptance tests at release/test time.
- Drain requests and stop/join scheduling before exit; use bounded termination and report interrupted work truthfully. Evolve remains responsible for retention transaction/recovery semantics.
- Gate scheduler admission explicitly. `schedulerEnabled=false` stops new scheduled execution without destroying policies/schedules; manual admin runs remain governed by admin authorization. If upstream cannot supply this lifecycle contract, implement/test the adapter gate before exposing the field.

If any of these capabilities are missing, mark them as release blockers. Do not use the local demo's monkey-patched ServiceAdmin identity in a distributable runtime.

## Storage binding and isolation

The database is the tenant boundary in this design; Evolve namespace and user filters provide additional scoped behavior, not a substitute for authentication/database privileges. Restrict network ingress and database credentials per tenant. Do not pool untrusted tenants behind a broadly privileged shared process in v1.

Require immutable `spec.storage.bindingID`, tenantID, namespaceID and embedding profile. The adapter records and verifies a durable binding marker containing those values and the resolved embedding fingerprint. Define the marker's schema in the runtime implementation; its schema/version is not an enterprise-specific contract. Initialize only a new empty allocation or an explicitly compatible retained allocation. Existing nonempty unmarked databases fail with StorageBindingMismatch, requiring a separate audited adoption/migration tool, not an automatic fallback.

On restart/credential rotation, validate the marker before writes. A different DB endpoint, empty replacement DB, incompatible embedding fingerprint or different tenant must not silently initialize after the memory has been established. Preserve binding state on retained PVC and use database marker agreement; an external clone/restore must be fenced and activated deliberately. The operator cannot prevent an external administrator cloning and running a database in another cluster; private relocation must enforce single-writer cutover. The lock protects one database, not independently cloned databases.

Reference Secrets may rotate credentials/TLS. Endpoint changes hidden inside Secrets are not permission to move data. The new connection must validate the same existing binding and approved location before traffic resumes. Never put credential material, memory text, prompts or DSNs in status, events, annotations or metrics.

## Network and security

The API is ClusterIP only in v1. A platform-managed gateway may expose it later. TLS certificates must cover the service DNS names. NetworkPolicy permits client traffic only from explicitly named namespaces, using `kubernetes.io/metadata.name` namespace labels, and the API port. Token authorization remains mandatory even inside allowed namespaces.

Generate default-deny egress plus configured CIDRs for PostgreSQL, model gateway and issuer/JWKS HTTPS, and explicit DNS rules from installation configuration. Policies work only with an enforcing CNI. Test the intended CNI, including Service NAT/endpoint behavior. FQDN rules are not standard NetworkPolicy; use an approved egress proxy/stable ranges or an optional platform adapter later. Do not silently open all egress when DNS resolution or provider access fails.

Run as non-root, drop capabilities, use read-only root filesystem, writable explicit mounts, no host networking or hostPath, and disable service-account token automount on runtime pods. Operator needs scoped local API rights, not spoke/hub kubeconfigs. Cross-namespace Secret refs and arbitrary pod templates/env injection are excluded to keep the security model reviewable.

A shared controller's Secret-read permissions create a cluster-wide blast radius. Offer namespace-scoped installation for stronger isolation; platform-managed multi-namespace deployment must explicitly document and approve broader permissions. Admission governance controls who may create EvolveMemory resources and choose namespaces, OIDC issuers or egress destinations.

## Reconciliation and health

Reconcile in explicit stages: validate supported version and immutable intent; resolve local dependencies; validate safe storage/runtime prerequisites; ensure retained PVC and ownership records; render/apply children; wait for startup/preflight; report applied configuration and health. Use deterministic child names, bounded retry/backoff, contextual errors and idempotent Kubernetes operations. Do not mutate memory contents in the reconciliation loop.

Observe status from the real runtime and workload state. A successful Deployment/StatefulSet apply does not mean Ready. Do not read or mutate the Evolve data schema directly from the Go controller; adapter preflight and approved migration processes own runtime/storage semantics.

Watch referenced Secrets, the StatefulSet, Services, PVC and ConfigMaps with indexes so changes enqueue affected resources. Avoid logging Secret content. A Secret update changes a controller-internal desired configuration revision and triggers a safe restart after validation. TLS rotation can use reload if implemented and tested; otherwise a controlled singleton restart is acceptable. Do not publish raw hashes of low-entropy Secret values.

Controller leader election protects controller work. It is separate from runtime data-plane fencing. Hub connectivity is irrelevant to local reconciliation and serving; a removed hub must not expire tenant services.

## Lifecycle and upgrades

- Running -> Stopped: finish/fence active work, stop scheduler admission, drain and scale runtime to zero. Keep Service, config and PVC. Ready=False/Stopped; Stopped=True only after termination/fencing confirmed. Pending unknown-node processes are not proof of stop.
- Runtime update: only a catalog-declared compatible target is eligible. The initial release blocks any required destructive/incompatible schema migration with UpgradeBlocked. No generic “force upgrade” field.
- If future releases add migrations: require a durable backup/checkpoint, a uniquely keyed migration job/DB lock, explicit approvals for irreversible changes, and rollback semantics for schema/data, not merely the old image. Design separately before adding an API field.
- Immutable embedding changes: reject at admission. Re-embedding/reindexing is a separate migration process and later API.
- Deletion: stop/fence the runtime, remove owned compute/config, retain PostgreSQL and PVC, remove finalizer after local shutdown is confirmed. Never drop databases, tables or run retention deletion during resource deletion. If shutdown cannot be proved, retain the finalizer with an actionable DeletionBlocked condition; recovery requires verified external fencing.
- Retained PVC must have no owner reference that leads to garbage collection. Verify reclaim policy and document its limits: deleting the containing Kubernetes namespace can delete the PVC regardless. The private hub must coordinate namespace offboarding and backups; CR deletion alone does not make data invulnerable.
- Reusing retained data is deliberate: same immutable binding identity and compatible runtime/embedding, explicit local retained-PVC adoption checks. Initial controller should reject unexpected pre-existing same-name resources rather than silently adopt them.

## Retention ownership

Evolve owns policy/schedule records, execution and audit. v1 EvolveMemory only controls whether the scheduler may admit work; it has no embedded retention-policy DSL. Administrators or the enterprise service may configure policies via authenticated Evolve administrative APIs. Kubernetes CRD rights do not implicitly authorize that API. Do not allow both operator reconciliation and UI edits to own the same policy. Any future declarative policy CRD needs explicit managed-policy ownership and revision-conflict semantics.

## Decisions requiring maintainer confirmation before release

Confirm API group/repo/license, supported Kubernetes/OpenShift/CNI matrix, initial runtime host location, PostgreSQL/TLS compatibility, OIDC issuer requirements, model profile/license and image registry. Architecture defaults above are actionable proposals, not decisions already approved by upstream maintainers. Implement single-replica external-PostgreSQL REST-only alpha first; do not block its local controller on developing the enterprise repo.
