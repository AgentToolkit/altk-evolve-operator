# Local contributor instructions

Read `docs/IMPLEMENTATION-STATUS.md` and `docs/RUNTIME-PREREQUISITES.md` before extending the implementation. Preserve the standalone public boundary and namespaced EvolveMemory contract. Never fill the runtime catalog merely to make a test deploy: production entries need authenticated runtime, binding/fencing, hooks, offline model and real data-flow acceptance evidence.

Use `make generate test vet build`, `make envtest`, the schema compatibility check, and runtime tests for relevant changes. Existing-cluster changes and remote publication require separate user authorization. Scratch checkouts and disposable assets live under ignored `work/`.
