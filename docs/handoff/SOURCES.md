# Sources and evidence

Checked 2026-11-10. Evolve upstream main resolved to commit `2c285478aec8941a2d707d60217f47daa6fc53dc` (commit date 2026-10-28). Verify the actual release chosen for implementation; main and the locally tested package versions are not interchangeable.

## Upstream facts informing this proposal

- [Scoped embedded REST API](https://github.com/AgentToolkit/altk-evolve/blob/2c285478aec8941a2d707d60217f47daa6fc53dc/docs/guides/embedded-memory-api.md): the host supplies authenticated scope; mounting the router does not authenticate a separate legacy MCP/dashboard endpoint or automatically start the scheduler. This supports building a public runtime host rather than exposing raw legacy endpoints.
- [Storage configuration and identity model](https://github.com/AgentToolkit/altk-evolve/blob/2c285478aec8941a2d707d60217f47daa6fc53dc/docs/guides/backend-configuration.md): backend namespace separation and metadata-based user/session filtering. The proposal adds database-role/process isolation and authenticated scope enforcement; those are design requirements, not claims that every Evolve endpoint already enforces them.
- [Retention scheduling](https://github.com/AgentToolkit/altk-evolve/blob/2c285478aec8941a2d707d60217f47daa6fc53dc/docs/guides/retention-scheduling.md): Evolve owns schedule/job execution and recovery semantics. The operator should not implement a second memory-deletion engine. Full packaged service behavior remains a separate validation task from scheduler crash tests.
- [Kubernetes CRDs](https://kubernetes.io/docs/tasks/extend-kubernetes/custom-resources/custom-resource-definitions/): schema/defaulting, status subresources and CEL validation/transition rules. The draft uses these mechanisms; actual API-server admission tests are still required.
- [Server-side apply](https://kubernetes.io/docs/reference/using-api/server-side-apply/): field managers and list/map schema topology underpin the public/private ownership agreement. Ownership conflicts should be surfaced rather than automatically forced.
- [OCM architecture](https://open-cluster-management.io/docs/concepts/architecture/): possible enterprise transport for the public CR. No OCM dependency is needed in this public operator.

## Local experimental evidence, not upstream production guarantees

The earlier CUGA + Evolve handoff was exercised by a fresh agent on 2026-11-09. Its report is at `/tmp/cuga-evolve-handoff/VERIFICATION.md` on the originating machine; it is not a portable dependency of this handoff.

Tested Docker CUGA 0.4.4 contained Evolve 1.8.0; frozen source development used Evolve 1.7.1. Both passed real-model preference storage/attributed recall and guideline transfer. Runtime restarts retained data. Docker retention APIs and the CUGA UI were tested. This was not an operator or a Kubernetes HA test.

Findings used here:
- Explicit writable supplemental SQLite path was required even with PostgreSQL.
- The CUGA-specific HTTP wrapper/auth/startup behavior is not a standalone public Evolve deployment contract.
- Native CUGA retention routing assumed loopback port 8201; deploying a remote Evolve Service does not automatically make that client integration work.
- Bare source mounting into a released image failed due dependency mismatch: publish a real runtime compatibility matrix.
- PII hooks over-redacted some temporal words and numeric examples. Real data-flow tests are required; HTTP readiness does not establish memory correctness.

All proposed CRD fields, runtime JWT protocol, storage marker/fencing, public image/catalog and controller status rules in this handoff are new design decisions requiring implementation. They must not be attributed to existing upstream support without verification.
