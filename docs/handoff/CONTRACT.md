# EvolveMemory public API contract

## Identity and availability

- Proposed group: `evolve.agenttoolkit.github.io` (confirm before release).
- Version: `v1alpha1`, served and storage version for the first release.
- Kind: `EvolveMemory`; plural: `evolvememories`; short name: `emem`.
- Scope: Namespaced. The resource and all referenced Secrets are on the spoke in the same namespace.
- Subresource: `/status`. No `/scale` subresource while replicas are fixed at one.
- The API is vendor-neutral; it contains no cluster selection, subscription tier, enterprise profile, hub identity or fleet dependency.
- Resource names must be lowercase DNS labels starting with a letter, limited to 40 characters for deterministic child names. Dots are not permitted because generated Service names must also be valid.

The CRD is a draft of the intended contract. An API server must test all CEL constraints before release. Maintainers must not present this design schema as an already shipped API.

## Spec fields

Required fields are indicated with **R**. Objects containing required children are themselves required unless marked optional. Defaults are server-applied schema defaults, not extra mutations by the controller.

| Path under spec | Type / default | Contract |
|---|---|---|
| tenantID **R** | string, lowercase letters/digits/hyphen, max 63 | Immutable authenticated tenant identifier. Not a Kubernetes namespace or a billing ID. |
| namespaceID **R** | same format | Immutable Evolve namespace, independently explicit. No `default` or `default_user`. |
| runtime.version **R** | bounded string | Operator-runtime release ID, resolved through the operator's public compatibility catalog. Not an arbitrary image/tag or upstream Evolve version. Unknown release -> Accepted=False/UnsupportedRuntimeVersion; no rollout. |
| runtime.replicas | integer, default 1, only 1 allowed | Initial singleton runtime; desiredState controls stopping. |
| storage.bindingID **R** | UUID string | Immutable dataset allocation identity; created by standalone user or private hub before first apply. |
| storage.postgres.connectionSecretRef.name **R** | Secret name | Same-namespace connection Secret. Changing ref is allowed only if the connection verifies the existing binding. |
| storage.localState.size **R** | positive integer Gi string, e.g. 1Gi | Retained supplemental-state PVC. Entire localState object immutable in this alpha. No implicit resizing. |
| storage.localState.storageClassName | optional nonempty string | Omitted uses the cluster's default StorageClass. Empty string is not accepted. |
| model.provider | default OpenAICompatible; only this value | Deliberately bounded initial provider support. Additional providers require tested adapters. |
| model.name **R** | bounded nonempty string | Model/deployment name accepted by the configured gateway. |
| model.baseURL **R** | HTTPS URL, no credentials/query/fragment | Explicit OpenAI-compatible provider endpoint. No inherited CUGA configuration. |
| model.credentialsSecretRef.name **R** | Secret name | Same-namespace Secret with `apiKey`. |
| embedding.profile **R** | enum bge-small-en-v1.5 | Immutable initial embedding profile. The runtime catalog pins weights/revision and dimensions (384 for this profile). |
| auth.issuerURL **R** | HTTPS URL, no credentials/query/fragment | Immutable after creation in v1alpha1. Prevent silent identity-boundary replacement; future issuer migration needs its own process. |
| auth.audiences **R** | nonempty set of strings | Immutable accepted audience set. JWT tenant claim is fixed `evolve_tenant`; user is `sub`; authorization uses `scope`. |
| service.tlsSecretRef.name **R** | Secret name | Same-namespace kubernetes.io/tls Secret with certificate and key. No plaintext API option. |
| network.clientNamespaceNames **R** | nonempty set of namespace names | Allowed API network sources; JWT authorization still required. Include the memory namespace if local applications need access. |
| network.egressCIDRs **R** | nonempty set of CIDRs | Approved destinations for DB/provider/JWKS. Require valid IP CIDRs; prohibit universal /0 ranges. Installation adds DNS rules separately. |
| retention.schedulerEnabled | boolean, default false | Explicit admission gate for Evolve's stored schedules. Does not create policies, authorize manual deletion or erase schedules. Enabling may cause existing schedules to execute. |
| lifecycle.desiredState | enum Running/Stopped, default Running | Running serves requests; Stopped drains/stops pods while retaining data. |
| lifecycle.dataDeletionPolicy | enum Retain, default Retain | Only non-destructive deletion is supported. No Delete option. |
| resources | optional Kubernetes ResourceRequirements | CPU/memory/ephemeral-storage requests and limits. Operator default profile when omitted; schema preserves standard quantity maps, controller validates Kubernetes semantics before child creation. |

Reject unknown fields using strict server-side field validation. Structural schema pruning alone is not an unknown-field error guarantee: hub clients must use `fieldValidation=Strict` when supported and compare returned spec. Do not accept raw env, commands, arbitrary sidecars, arbitrary pod templates or executable hook references. The alpha uses the runtime catalog's built-in hook profile; disclose its redaction behavior.

Cross-field checks beyond schema: URL parsing must reject userinfo and require HTTPS; CIDRs must parse with netip and comply with installation restrictions; memory quantity/request-limit relationships must be valid; issuer/model hosts must not be loopback/link-local/metadata services except explicitly permitted installation test policy. These checks are controller validation before provisioning, with admission validation added where needed for actionable errors. Spec schema is not the entire security boundary.

### Secret contract

Never put Secret values in the CR or in hub-distributed manifests containing this CR. Secret references do not create Secrets.

PostgreSQL Secret keys: `host`, `port`, `dbname`, `username`, `password`, `ca.crt`. Require TLS verification of the configured host (`verify-full`); no URL DSN with embedded password. Provision pgvector and the database/role separately. Support a custom root CA through `ca.crt`; test provider certificate rotation. Model Secret: `apiKey`. TLS Secret: `tls.crt`, `tls.key`, type `kubernetes.io/tls`; certificate must cover the generated Service DNS name.

Changing a Secret does not change metadata.generation. The operator must watch referenced resources, validate the change and report a new opaque configuration revision. Never expose hashes of Secret bytes. Missing/malformed credentials make DependenciesReady=False and must not cause a fallback to filesystem storage, default models or anonymous authentication.

OIDC token contract: verified issuer, one allowed audience, nonempty non-placeholder subject, `evolve_tenant` exactly equal to tenantID, space-separated `scope` including the operation's required evolve:read/write/admin permission. These strings are public protocol, not enterprise role names. An enterprise identity gateway may issue these claims based on private policy.

## Status fields and meanings

| Path under status | Meaning |
|---|---|
| observedGeneration | Latest spec generation evaluated by the controller, even if rejected or blocked. This is NOT an application-success signal. |
| desiredRevision | Opaque revision of currently resolved spec + dependency versions + catalog entry; changes for referenced Secret updates too. No secret content/hash. |
| appliedRevision | Revision acknowledged by the running runtime after preflight. Does not advance on render/apply alone. |
| lastReconciledTime | Time of last evaluated reconcile, refreshed on a bounded periodic health resync, proposed 60 seconds. Hub transport freshness is a separate concern. |
| runtime.version | Actually running operator-runtime release. |
| runtime.evolveVersion | Actual installed upstream ALTK-Evolve version. |
| runtime.image | Resolved immutable image reference including digest. |
| storage.bindingID | Verified dataset binding, not merely desired spec echoed as success. |
| storage.initialized | True only after preflight confirms marker and initial schema. |
| storage.pvcName | Retained local-state PVC. |
| endpoint.url | Cluster-local HTTPS REST base URL, e.g. https://name-api.namespace.svc.cluster.local/api/evolve. Private hub must not assume routability from management cluster. |
| conditions | Map list keyed by type, with status True/False/Unknown, reason, sanitized message, observedGeneration and lastTransitionTime. |

Condition types: Accepted, DependenciesReady, StorageReady, RuntimeReady, Ready, Progressing, Degraded, Stopped, UpgradeBlocked. Condition types/reasons are case-sensitive public strings. Additional conditions may be introduced additively; consumers ignore unknown conditions. Never key automation on message text or a single phase string.

Minimum reason vocabulary:
- Accepted: Valid / UnsupportedRuntimeVersion / InvalidConfiguration / UnsupportedCapability / NamespaceAlreadyAllocated.
- DependenciesReady: Available / SecretMissing / SecretInvalid / CertificateInvalid / ProviderUnavailable.
- StorageReady: Available / DatabaseUnavailable / StorageBindingMismatch / EmbeddingMismatch / VolumePending / WriterLockUnavailable.
- RuntimeReady: Available / Starting / Unhealthy / Stopped / Terminating.
- Ready: Available / Reconciling / DependenciesUnavailable / Stopped / UpgradeBlocked / DeletionBlocked.
- Progressing: Reconciling / RolloutInProgress / Complete.
- Degraded: Healthy / DependencyFailure / RuntimeFailure / ConfigurationRejected / DeletionBlocked.
- Stopped: Requested / Running / DrainPending.
- UpgradeBlocked: Compatible / MigrationRequired / UnsupportedRuntimeVersion.

A successfully running resource has Ready=True and the readiness prerequisite conditions True at current generation, appliedRevision=desiredRevision, and runtime/catalog identity matching the requested release. Progressing=False, Degraded=False and Stopped=False. When dependencies change, Ready becomes False until the new revision is verified; old serving runtime may remain healthy, reflected separately in RuntimeReady. A known permanent incompatible upgrade can leave the old runtime serving while Ready=False/UpgradeBlocked. Do not report the requested version as installed.

desiredState=Stopped is converged when Stopped=True at the current generation and no writer remains active; Ready is False/Stopped by definition. Hub callers must use this special predicate rather than waiting forever for Ready=True. A deleting object retains status/finalizer until safe shutdown; deletion timeout alone is not a fencing signal.

Condition lastTransitionTime changes only when condition status changes; status writes should be patch-minimal. Set condition observedGeneration even when the boolean value has not changed.

## Hub integration: normative ownership and exchange

1. The private hub chooses a target cluster and an existing tenant namespace. Provision approved DB/Secrets/TLS/DNS prerequisites there via platform mechanisms. The public operator does not create tenants, fetch hub credentials or select clusters.
2. The hub resolves private profiles to explicit public spec fields. It distributes an EvolveMemory with a stable name, tenantID, namespaceID and bindingID, using one server-side apply field manager (example `enterprise-evolve-hub`). GitOps/OCM may be the sole applying manager instead; do not have two writers fight over spec.
3. The hub owns the desired spec and its own non-reserved labels/annotations. Operator must not rewrite spec to record decisions. API defaulting is allowed and documented. Operator owns its finalizer and child resources and writes only `/status` for observations.
4. The local operator reconciles without contacting the hub. It never requires hub CRDs, SDKs, credentials or callbacks.
5. The hub observes the status subresource, directly or via its transport's feedback. Success requires current-generation Ready=True AND matching nonempty desiredRevision/appliedRevision; a transported status must also pass the transport's freshness rules. The hub stores its own last successful contact outside this public CR.
6. Do not set ownerReferences to hub-cluster objects. Ownership cannot span clusters; namespaced owner references also cannot cross namespaces. Transport-level pruning and private reconciliation own fleet lifecycle.
7. Do not force SSA ownership conflicts automatically. Surface a conflict in the private resource and resolve the competing writer deliberately. Operator uses a separate child-resource field manager and does not seize platform-owned fields.
8. Deleting the CR is a request to remove local compute and retain data, not to delete a tenant's namespace or DB. The private hub must orchestrate offboarding, backups and explicit data destruction independently. Account for retained PVCs before namespace pruning.
9. Cross-cluster relocation is not a simple placement edit. Stop/fence source writes, back up/export all durable state, restore/validate binding and embedding, activate destination, then switch clients. This workflow belongs to a later migration design/private orchestration; the public alpha does not automate it.

Status contains cluster-local information and possibly internal endpoint hostnames; authorized hub operators can see it. It must not contain memory contents, model prompts, credentials, raw provider errors or personal user IDs.

## Namespace allocation and collisions

Initial contract allows one EvolveMemory per Kubernetes namespace. A local validating admission webhook enforces creation against existing allocations under concurrent creation (using a namespace-scoped allocation Lease or equivalent atomic resource, not a racy list-only check). Alternatively, the reconciler can atomically claim an allocation Lease and mark losers Accepted=False/NamespaceAlreadyAllocated; the alpha implementation should choose the latter to avoid introducing webhook availability as a bootstrap dependency. Resource may be admitted but never provisioned if its namespace is already allocated. Lease ownership release must respect retained data and safe shutdown. Kubernetes RBAC alone cannot express “only one CR per namespace”.

Different namespaces must not reuse the same DB allocation. The database binding marker/lock is the final guard; controller indexes are insufficient across operator replicas/clusters. Do not expose multiple tenants to the same DB role and claim namespace metadata makes that safe.

## Compatibility and package boundary

Publish API types from the public repo (`api/v1alpha1`) and generated CRD manifests with each release. The enterprise repo may import the tagged public types or use unstructured JSON. No import in the opposite direction. Public CI uses a generic apply/status consumer, not enterprise code or credentials.

Maintain an explicit matrix: operator release -> served API versions -> runtime releases/digests -> Evolve package versions -> schema/embedding profiles -> tested Kubernetes/PostgreSQL versions. Do not assume the runtime version equals the Evolve version. Unknown version requests are rejected before workload changes.

During alpha, changes may require migration, but never silently remove/rename a field within a published version or alter its meaning. Add fields compatibly where possible; use a new API version plus conversion/storage migration for breaking semantics. Freeze list/map topology once clients use SSA. Retain old served versions during a documented migration window. The hub pins a supported public contract and tolerates additive status fields.
