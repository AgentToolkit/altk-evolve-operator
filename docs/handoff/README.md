# Public ALTK-Evolve operator — design and implementation handoff

**Date:** 2026-11-10. **Stage:** proposed design and API contract; not an implemented or production-validated operator.

Build a standalone, public Kubernetes operator for ALTK-Evolve in a new repository, provisionally `AgentToolkit/altk-evolve-operator`. A separate enterprise-only operator will consume this public API. The hub controller, private tenant/profile CRDs, placement, billing/tier logic, fleet orchestration and ACM/OCM integration must exist solely in the enterprise repository. The public repository must not contain a hidden hub mode or require the hub to function.

The public resource is **EvolveMemory**, as requested. Do not use EvolveInstance as an alternate kind.

Read in order:
1. [DESIGN.md](DESIGN.md): scope, architecture, security, runtime prerequisites and lifecycle.
2. [CONTRACT.md](CONTRACT.md): exact intended public/private API boundary, field semantics and compatibility.
3. [IMPLEMENTATION.md](IMPLEMENTATION.md): repository layout, ordered implementation slices, tests and release gates.
4. [contract/evolvememories.crd.yaml](contract/evolvememories.crd.yaml): concrete draft structural schema.
5. [examples/evolvememory.yaml](examples/evolvememory.yaml): illustrative hub/standalone desired state.
6. [examples/status.yaml](examples/status.yaml): illustrative successful status, not a controller-generated result.
7. [SOURCES.md](SOURCES.md): upstream evidence and prior experimental findings.

The API group `evolve.agenttoolkit.github.io` is a **proposal**, based on the existing public project identity. Maintainers must confirm the group, repository ownership and supported Kubernetes/OpenShift versions before first release. Examples use reserved domains and documentation CIDRs, and a proposed runtime version for which no release is claimed. They are not deployable manifests until replaced with real prerequisites and a built, tested operator runtime.

## Implementation instruction for the receiving agent

Implement the public operator only. Do not create enterprise hub logic, enterprise CRDs, fleet adapters or proprietary tests. Do not create/publish a GitHub repository, push images or install CRDs into an existing cluster merely because this document exists: this handoff defines work, not authorization for those external actions. Use an isolated local checkout and disposable test cluster when implementation is authorized.

No CUGA code changes are required to author this operator. CUGA remote native-retention integration is a separate client task; the public operator cannot fix CUGA's local-loopback assumptions by deploying a Service.

## Validation of this handoff

The YAML examples and schema receive static parsing and JSON Schema checks, including negative example mutations. Kubernetes CEL transition rules, CRD admission and controller behavior must subsequently be tested against a real API server (`envtest`) and a disposable cluster. See `VALIDATION.md` for the checks actually run. No runtime/image/controller implementation is included. Re-run static checks from any directory with:

```sh
uv run --no-project --with pyyaml --with jsonschema python /absolute/path/altk-evolve-operator-handoff/tools/validate_contract.py
```

## Suggested skills

- `handoff`: extend this document with implementation results and unresolved decisions.
- `diagnose`: reproduce a runtime or deployment failure before changing the design; follow that skill's repository setup prerequisite.
- `tdd`: use if the implementation requester asks for test-first development.
- `cuga-contributor-workflows` applies only if intentionally working in CUGA; do not impose CUGA-specific conventions on the new repo without adoption.

Read the new repository's own AGENTS.md and contribution rules. No delegation or additional agents are required by this handoff.
