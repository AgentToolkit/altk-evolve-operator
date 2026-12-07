> Historical design/inspection record. For current implementation and evidence, read [IMPLEMENTATION-STATUS.md](IMPLEMENTATION-STATUS.md) and [BUILDING-LOCAL.md](BUILDING-LOCAL.md).

# Current operator direction

Updated 2026-11-10 after design review with the user. This document supersedes conflicting proposals in the frozen `handoff/` and earlier DECISIONS/IMPLEMENTATION-STATUS documents. It describes accepted direction, not implemented behavior. The existing generated API/controller still implements the earlier, incomplete singleton scaffold and must not be advertised as satisfying this design.

## Accepted decisions

- Public home: AgentToolkit/altk-evolve-operator. Use the same license as ALTK-Evolve, verifying the exact license before copying it. Separate operator/runtime images in GHCR; publication remains separately authorized.
- Public operator works standalone; enterprise hub/controller stays exclusively private. No CUGA, enterprise tenant/profile CRDs, fleet transport, or proprietary runtime dependencies.
- Ordinary library/CLI/embedded Evolve use remains simple. Distributed-service capabilities must not impose Kubernetes, OIDC, allocation bookkeeping or host dependencies on local/filesystem usage.
- PostgreSQL is externally operated, with pgvector available. Support generic PostgreSQL credentials rather than depend on a PostgreSQL operator's CRDs. Storage/network/security requirements describe capabilities, not ODF, a vendor-specific CNI, or a specific identity provider.
- Operator owns creation AND deletion of one dedicated database per EvolveMemory. A supplied provisioning Secret enables creation of per-memory runtime roles and generated credential Secrets. Provisioner credentials never enter runtime pods. Automatic password rotation is deferred; explicit rotation needs a documented, tested procedure. Exact minimum PostgreSQL grants and role ownership behavior still need validation.
- CR deletion is destructive for its allocated data: drain/stop and exclude writers, drop the dedicated database, remove the generated role/Secret and any dedicated supplemental PVC, then remove the finalizer. Do not delete the PostgreSQL cluster or its storage. Unknown pre-existing allocations must not be silently adopted or dropped. Retain-only deletion is superseded.
- Administrators own backups/recovery; document all durable state and consistent recovery. No backup controller in alpha.
- OpenShift 4.20 / Kubernetes 1.33 are initial required test baselines. Observed cluster: OpenShift 4.20.38, Kubernetes 1.33.13, amd64, OVN-Kubernetes, ODF Ceph RBD. Those provider choices are not public prerequisites. Support assigned UIDs/restricted SCCs.
- OLM bundle/catalog plus Kustomize installation paths in alpha, generated from shared definitions. Helm can follow. Operator upgrade does not implicitly change runtime/schema. Migration-required runtime upgrades block; no automatic destructive migrations or force switch.
- OIDC-only initially, including machine clients. Authentication maps to a trusted principal; user delegation must not be faked through body/header IDs. Cross-agent retrieval semantics are outside the operator.
- Automatic redaction is an explicit toggle, OFF by default. When enabled, configured hook failures fail the operation closed. This does not permit silently disabling a requested hook to pass a test.
- Administrators choose runtime images/model configuration. Ship one tested default, use lightweight validation (including dimension mismatch), and clearly report missing assets/download failures. Mandatory runtime catalog and embedding-fingerprint governance are deferred. Same dimensions do not prove semantic compatibility; document administrator responsibility. Custom images still must implement the public runtime protocol.
- One EvolveMemory may serve many users and unrelated agent applications. Do not tie it to a CUGA deployment or per-user Kubernetes resources.
- First alpha must provide redundancy AND automatic horizontal scaling: two healthy replicas as the normal minimum, bounded HPA-driven scaling, health-based replacement, safe rolling updates and placement/disruption policies. Manual tuning is an override, not a requirement to operate the service. Capacity maxima/resource budgets and useful scaling metrics remain to be measured and selected.

## Architecture changes required

For the PostgreSQL host, target shared durable state in PostgreSQL and replaceable runtime pods. Do not share SQLite across pods as the default HA solution. Move the namespace catalog into PostgreSQL; confirm whether any other authoritative local state remains before removing the supplemental PVC requirement. Model caches and temporary files may remain disposable local storage.

Use a Deployment + Service + HPA + PDB for the stateless target, with spread across available nodes and capacity-aware rollout behavior. Multiple replicas do not provide node redundancy if only one schedulable node exists; report limits rather than claiming HA. HPA depends on available metrics; missing metrics must be visible, while the minimum healthy replicas remain serving. Validate provider waits and DB pressure before choosing CPU as the only scaling signal. Bound connections per pod AND across the configured maximum replicas/surge.

Retire the whole-dataset single-writer advisory lock for normal active-active serving. Preserve transactional mutation correctness, durable idempotency/claims, and a separate maintenance/deletion admission barrier. Loss of a pod or heartbeat is not sufficient proof that an old writer cannot reconnect during database destruction. Prefer a short-lived lifecycle barrier plus verified database-session exclusion over a new fleet/lease framework.

Reuse existing PostgreSQL scheduler dispatch/claim semantics where proven. Do not add a singleton scheduler leader merely because multiple pods exist. Validate stale workers, timeouts, drain and scale-down against the existing transaction/cancellation paths.

## Still proposed, not explicitly selected

The preceding discussion recommended a multi-namespace controller with optional namespace-scoped installation and multiple EvolveMemory resources per namespace, after inspecting CUGA. The user redirected to runtime scaling before selecting the exact controller watch/install scope. Keep this separate from runtime replica count. Per-instance names/ownership should permit multiple CRs without forcing a namespace-per-instance architecture; final RBAC/install modes need confirmation.

## Implementation reconciliation checklist

Before enabling a deployable runtime: revise Go types/CRD, examples, renderer, catalog restrictions, allocation Lease policy, credentials/database reconciliation, deletion finalizer, status evidence, RBAC, tests and packaging together. HPA owns Deployment replica count while Running; operator should not repeatedly overwrite it. Stopped/deleting lifecycle must disable scaling/recreation before draining all replicas. Aggregate health and configuration acknowledgements across replicas; one updated pod is not proof that a rollout is complete. Preserve meaningful status on partial capacity and missing autoscaling metrics.

The frozen handoff remains historical evidence; do not edit it to imply these requirements were originally tested.

## Namespace metadata refinement

The user confirmed that metadata storage must remain pluggable independently of entity storage, preserving SQLite as the default. PostgreSQL metadata is an opt-in shared implementation, selected by the operator host. Moving existing metadata is an explicit migration; keeping SQLite does not require migration. The filesystem backend's atomic JSON namespace catalog remains unchanged. A shared namespace store alone does not qualify Milvus or any other entity backend for HA.
