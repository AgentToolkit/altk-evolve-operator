# ALTK-Evolve operator — implementation preview

A standalone Kubernetes operator for namespaced **EvolveMemory**, with no CUGA or enterprise dependencies. **This is not yet a releasable operator.** Administrators can specify `runtime.image` directly. The optional tested-default catalog remains empty while image and lifecycle acceptance gates are unfinished; a sample without an image is rejected with `UnsupportedRuntimeVersion`.

Current implementation evidence is summarized at the top of [the status ledger](docs/IMPLEMENTATION-STATUS.md); older sections are historical. The agreed product design is in [CURRENT-DESIGN](docs/CURRENT-DESIGN.md). The [implementation ledger](docs/IMPLEMENTATION-STATUS.md) records evidence and remaining work. The original [handoff](docs/handoff/README.md) is historical and does not define the current deletion or scaling behavior.

Implemented:

- Generated CRD with immutable PostgreSQL provisioning reference/template, destructive CR deletion policy, admission tests and public status.
- PostgreSQL allocation ledger, scoped runtime roles, idempotent provisioning/deletion, ownership verification and deletion tombstones.
- Generated immutable runtime credentials, database password-digest checks and persisted target binding. Provisioner credentials never mount in runtime pods.
- Main reconciler integration: provision before compute; stop compute and exclude database writers before deleting credentials and releasing the finalizer. New allocations require no SQLite PVC.
- Native Streamable HTTP MCP at `/mcp` and scoped REST, shared namespace metadata, bounded client ownership, health checks, TLS entrypoint and tested normal shutdown.
- OIDC for operator deployments; an explicit fixed-identity Local mode for standalone development, with no automatic authentication fallback.
- Optional administrator-supplied HTTPS CA bundles and an ARM64 runtime image recipe with real cached offline embeddings.
- Deployment/HPA/PDB rendering with two-to-ten replicas by default, HTTPS probes, assigned OpenShift UIDs, and status for missing metrics or node spread.

Still unfinished: load/failure qualification of scaling and connection budgets; full-cluster stop/resume qualification; multi-node failover qualification; redaction and sustained scheduler/load qualification; crash recovery and migration workflows; complete Kubernetes/OpenShift acceptance; published image and OLM release packaging. Existing component tests are not proof of those requirements.

Read [database lifecycle](docs/DATABASE-LIFECYCLE.md) for provisioning credentials, the pgvector template requirement and backup responsibilities. CR deletion deletes allocated data; stopping preserves it. Do not force-remove finalizers to bypass failed cleanup. The operator never deletes the externally managed PostgreSQL cluster or its PVCs.

Local Go verification:

```sh
make generate test vet build
make envtest
```

`make envtest` starts isolated API-server/etcd processes. Ordinary Go tests skip that gate unless `KUBEBUILDER_ASSETS` is set. The current schema checker is `hack/check_schema.py`; run it with `uv run python` in an environment containing PyYAML and jsonschema. Runtime tests likewise use `uv run python -m unittest discover -s runtime/tests -v` with the runtime package and current upstream Evolve checkout installed. See [runtime development](runtime/README.md) for dependency and integration-test requirements.

`config/` is a namespace-scoped Kustomize installation preview using a locally built operator image. Render it with `kubectl kustomize config`. This public repository is an unreleased implementation preview; container images have not been published. See [local builds](docs/BUILDING-LOCAL.md) for the pinned upstream dependency and image recipes.

For a local machine with managed history and no identity provider or tracing service, see [Docker Compose setup](examples/local/README.md). For the hosted MCP/REST/UI operations and independent auth/history modes, see [runtime capabilities](runtime/CAPABILITIES.md).
