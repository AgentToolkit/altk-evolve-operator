# Opt-in learning runtime configuration

`spec.learning` configures the preview durable-learning runtime. It is optional:
when absent, the operator emits none of the new runtime JSON keys. Existing
runtime images that reject unknown configuration therefore keep their original
configuration contract. Select an administrator-built learning-capable runtime
image before adding this object, including when `enabled: false`.

The learning service is currently proposed in
[ALTK-Evolve PR #500](https://github.com/AgentToolkit/altk-evolve/pull/500).
The replicated host also needs the shared catalog/scheduler changes in
[PR #499](https://github.com/AgentToolkit/altk-evolve/pull/499). These are preview
source dependencies, not a released runtime image or a populated release catalog.

Example addition to an otherwise complete EvolveMemory resource:

```yaml
spec:
  learning:
    enabled: true
    applicationID: customer-agent
    historyMode: external
    allowedProfiles:
      - standard-guidelines
    inputTTLSeconds: 86400
    maxAttempts: 3
    leaseSeconds: 60
    maxInputBytes: 1048576
```

This does not create a processing profile. Every allowed profile must already be
provisioned in the runtime's namespace. The allowlist restricts caller-selected
profile IDs; job acceptance resolves and pins the actual profile revision.

| Field | Default when learning object exists | Accepted values |
|---|---|---|
| `enabled` | `false` | Boolean; enabling requires external mode and nonempty allowlist |
| `applicationID` | `defaultapplication` | Nonempty, whitespace-free identifier, at most 256 characters; immutable |
| `historyMode` | `external` | `external` or `managed`; managed requires disabled learning |
| `allowedProfiles` | Empty set | Up to 64 distinct nonempty, whitespace-free IDs, each at most 256 characters |
| `inputTTLSeconds` | 86400 | 60–604800 seconds |
| `maxAttempts` | 3 | 1–10 |
| `leaseSeconds` | 60 | 10–600 seconds |
| `maxInputBytes` | 1048576 | 16384–4194304 bytes |

Application identity and history mode are deployment-wide runtime semantics. They
are grouped under this optional object solely to make feature opt-in compatible
with older runtimes. They are independent of authentication: operator deployments
still require OIDC; standalone Local mode remains a separate runtime option.
These settings do not introduce cross-user or cross-application sharing.

Choose the fixed application identity before first configuring learning. Once
present, the learning object cannot be removed and its application identity cannot
change. Disable execution with `enabled: false`; retaining the object prevents
identity reset by removing and re-adding settings. A different identity needs a
separate explicit migration/deployment workflow.

Managed-history learning and archival are not implemented by this preview. A
configuration with `historyMode: managed` and `enabled: false` is accepted, but
must not advertise learning or managed archive capability. Enabling learning with
managed history is rejected both by admission and controller validation.

The operator renders top-level `application_id`, `history_mode`, and `learning`
JSON. The nested runtime keys are `enabled`, `allowed_profiles`,
`input_ttl_seconds`, `max_attempts`, `lease_seconds`, and `max_input_bytes`.
Runtime polling uses its default one-second interval; this CRD does not expose a
polling knob. No credential or input payload is placed in the ConfigMap.

Changes to effective settings roll the runtime revision. Reordering the profile
allowlist does not cause a rollout. The renderer does not weaken resource,
network, TLS, identity or database-binding requirements when learning is enabled.

Enabling the worker adds one preinitialized worker client per runtime replica;
queue and heartbeat activity can open further PostgreSQL connections. Budget these
with the existing request pool, scheduler and operator connections before scaling.
A longer lease delays recovery after worker failure. These controls do not prove
production HA, an unlimited connection budget, or automatic source ingestion.

Input TTL describes bounded queue input retention, not permanent conversation
storage or the physical lifetime of every database audit record. Inspect the
runtime capability response and deployed implementation for actual purge and
result-validation behavior. Successful processing does not mean candidate results
have passed supporting-evidence validation or become visible to memory retrieval.

Validation covers generated schema/deepcopy, controller bounds, exact rendered
runtime settings, set-stable revisions and actual API-server admission/defaulting
and immutable-identity transitions. Runtime service tests and combined image
acceptance are separate checks performed against the chosen runtime implementation.
