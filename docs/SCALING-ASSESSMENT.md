# Multi-replica runtime assessment

2026-11-10. Inspected a local ALTK-Evolve working tree, HEAD b224bb40769570a7048c18bebcca6d61defd8a90, with existing unrelated staged/unstaged changes. No upstream tracked source was edited. Findings describe the inspected working tree, not an immutable released package. Earlier operator pin 2c285478aec8941a2d707d60217f47daa6fc53dc remains historical.

## What exists already

- `backend/base.py:commit_prepared` validates expected entity state, atomically commits outputs/checkpoints and classifies concurrent changes. `update_entities` retries conflicting preparation up to three times.
- `backend/postgres.py:transaction` opens an independent connection and takes a namespace-table `SHARE ROW EXCLUSIVE` lock for short commits. This permits multiple processes but serializes conflicting namespace writes; throughput must be measured. Models/hooks/embeddings are prepared outside that commit section. The primary connection is still shared by many ordinary operations.
- `processing/repository.py:PostgresProfileRepository` stores profiles in PostgreSQL, uses operation-local connections, and serializes profile revision updates. Do not move this already-shared state again.
- `retention/store.py` stores policies, history and request claims in PostgreSQL for the PostgreSQL backend. It does not use the filesystem retention catalog in that mode.
- `retention/schedule_store.py` uses independent transaction connections, row locks for schedule dispatch, conditional queued-to-running claims, worker identities and heartbeat checks. PostgreSQL expiry records interrupted work and allows future runs; it does not simply retry the same uncertain job.
- `retention/collection.py` uses transactional candidate/audit handling, row locks and SKIP LOCKED. Existing tests cover competing sweeps, crash rollback, holds, scope isolation and committed receipts.

## Reproduced blocker: local namespace catalog

The PostgreSQL backend's create/validate/detail/list/delete namespace methods still use SQLiteManager. Two clients pointed at the same PostgreSQL DB with different local SQLite paths produced:

```json
{"postgres_table_exists": true, "independent_replica_namespace_visible": false, "failure_type": "NamespaceNotFoundException"}
```

This proves that PostgreSQL table visibility alone does not establish interchangeable pod behavior. The probe uses deterministic embeddings and no model/provider calls. It switches local catalog paths to simulate separate pods; it is not a multi-process HTTP load test. A fresh peer may call ensure_namespace and populate its own local metadata, but that does not make the catalogs authoritative or consistent for discovery/deletion/restore.

Recommended first upstream slice: use a PostgreSQL namespace metadata table for the PostgreSQL backend, with concurrent idempotent initialization and consistent create/list/detail/delete semantics. Keep filesystem/Milvus defaults unchanged. Define explicit import behavior for existing SQLite metadata (preserve IDs/timestamps; reconcile actual namespace tables; reject conflicting metadata); never silently discard it. No new local-state migration should be claimed automatic until tested.

## Ordered upstream work queue (local plan; no issues published)

1. **PG namespace catalog** — remove the demonstrated local-state dependency for PG. Tests: two independent processes/directories see the same namespace, concurrent create, deletion visibility, restart without local files, legacy import and rollback on failure. Add a failing regression before implementation.
2. **Connection lifecycle and bounded concurrency** — adopt supported pooled/operation-local connections where shared session ownership is unsafe or serializes requests; route retention/profile/processing paths through a consistent lifecycle. Keep per-request transaction state isolated. Tests: overlapping commit/rollback requests, connection loss/reconnect, bounded saturation, no context/tenant bleed. Budget total connections across HPA maximum and rolling surge. Do not rewrite to async solely for appearances.
3. **Shared initialization and mutation audit** — catalog/extension/checkpoint/namespace creation must tolerate concurrent pod startup. Exercise all REST write paths, not only prepared-processing commits. Check retries without idempotency IDs separately from processing checkpoint deduplication; unknown ingestion outcomes must not be blindly replayed. Measure namespace-table lock contention before replacing existing correct locking.
4. **Scheduler drain/stale-worker qualification** — preserve existing durable dispatch/claim design. Test independent scheduler processes, paused worker resuming after heartbeat expiry, DB partition and recovery, cancellation during model waits, SIGTERM/SIGKILL and scale-down. Current thread/executor joins are unbounded. Add bounded stop-admission/drain outcomes; distinguish transaction-safe interruption from guaranteed exactly-once execution. Avoid a new scheduler leader unless evidence requires one.
5. **Maintenance/delete barrier** — all replicas must stop accepting writes before DB destruction. Ensure an old pod cannot reconnect after credential revocation; exclude/terminate remaining application sessions using provisioner privileges and verify the owned allocation before DROP DATABASE. Coordinate generated role/database cleanup idempotently after controller crashes. Database-level exclusion is lifecycle-specific, not a whole-service serving lock. Validate exact grants with a non-superuser provisioner.
6. **Host/metrics and end-to-end qualification** — stateless authenticated host, per-replica revision acknowledgement, bounded concurrency/timeouts, separate liveness/readiness and drain, active-request/queue/latency signals without PII. Two-runtime load/failure test precedes enabling HPA. Test 100 concurrent users through 10 independent clients with mixed reads/writes; no claim of capacity from catalog tests.

Operator follow-through: Deployment/Service/HPA/PDB/spread, autoscaling metrics detection, scaling bounds/resources, health aggregation, rollout/stop/delete coordination, assigned-UID OpenShift compatibility and OLM install/upgrade. Start on Kubernetes 1.33 and OpenShift 4.20; no provider-specific DB/CNI/storage requirement.

## Tests executed

Disposable local `pgvector/pgvector:pg16`, image ID `sha256:2dbfde49c067cafff2a69e7019423181adca6328b94f197ac93fbb01a96a3a9d`, random loopback port, tmpfs data. Existing Docker demos and Kubernetes resources were not changed. Commands use `uv run --no-sync` to avoid changing the busy upstream checkout's dependency lock/environment.

- `pytest tests/unit/test_retention_scheduler.py -v`: **28 passed, 1 deselected** by the existing default marker expression. Includes lifecycle join/disable and durable claims with local storage; not a PostgreSQL HA proof.
- `pytest tests/e2e/test_retention_schedule_postgres.py tests/e2e/test_retention_collection_postgres.py -m e2e -v`: **32 passed**, real disposable PostgreSQL. Includes schedule claim uniqueness and deletion receipts/rollback/concurrent holds.
- `pytest tests/test_processing_storage_contract.py -m e2e -v`: **18 passed, 18 deselected** (filesystem cases). Real pgvector with deterministic embeddings; includes independent client connections, duplicate checkpoints, conflicting prepared targets and hook metadata transaction checks.
- Namespace visibility probe: reproduced the failure above.

These tests do not establish real-model quality, TLS/auth correctness, Kubernetes readiness, HPA behavior, 100-user capacity, node failure tolerance or full independent-process safety. Test fixtures deliberately use synthetic records and deterministic embeddings; production hooks were not disabled to claim a runtime acceptance pass.

## Source fingerprints

SHA256 of inspected files (working-tree evidence):

```
97335a78e8296da19037f182546be6e6c636c9aeb6aed6e3a9d4af3ed606b35a  backend/postgres.py
a9e4924479f1b278735555fa2f03d5aac4f9aed8206f12c320e197dec585f697  backend/base.py
9baab0c219c4728a6bcb3e2afe77bec510b55167c658ef5d5a3543f2c96d0c20  retention/schedule_store.py
64b1901291825ac10e559a990f91bfcfc2c0cf140771042a4292f9aca3fbf067  retention/store.py
88581890f3c852df856418e31fdd6e5e6e82b686104e40118bdaa3e1553c6d12  retention/scheduler.py
d0f6c2b2da709e1fbd17140e365cba066d614c13b7e39365cc852e00382bb41a  processing/repository.py
```

The reproducer is saved at `hack/probes/postgres_namespace_visibility.py`. Run it with the upstream checkout on PYTHONPATH and `EVOLVE_TEST_SCHEDULE_POSTGRES_DSN` explicitly pointing to disposable PostgreSQL; it creates and removes a uniquely named namespace. Never point it at production. Its JSON reports observations rather than treating the known failure as a successful HA acceptance gate.
