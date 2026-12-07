# Runtime scaling contract

The current renderer emits a Deployment, HPA and PDB. Defaults are two minimum
replicas, ten maximum replicas, four exclusive request clients per pod, and a
70% CPU-utilization HPA target. These are initial settings, not measured capacity
claims. Load tests must still establish suitable defaults and whether CPU captures
LLM/provider waiting pressure adequately. Request-client limits do not yet bound
all auxiliary PostgreSQL sessions.

Rolling updates permit one surge pod and no unavailable replicas. The PDB permits
one unavailable replica and allows eviction of unhealthy pods. Node topology
spreading is preferred without making a single-node cluster unschedulable.
`RedundancyReady` reports whether ready replicas actually span two nodes;
`AutoscalingReady` reports usable HPA metrics/scale access. Missing metrics leave
the minimum replica count configured and are reported as degraded capacity.

The operator's server-side apply deliberately omits Deployment replicas. A separate
bootstrap field manager seeds the initial minimum once. The real API-server test
sets replicas to seven as an HPA would, reconciles, and verifies seven is preserved.
Stop/deletion removes the HPA and PDB before removing compute. A delayed HPA cannot
recreate a deleted Deployment. Stop also excludes database writers, and resume
uses a fresh credential epoch. PostgreSQL and controller component tests pass;
full workload-cluster qualification remains outstanding. See DATABASE-LIFECYCLE.md.

Runtime rollout acceptance requires acknowledgement of every current Pod UID,
the desired revision, expected image, ready state and actual Deployment/ReplicaSet
ownership. Single-pod, duplicate, stale or unowned evidence cannot accept a rollout.
The authenticated runtime observer now queries every pod directly over verified
TLS. It validates fresh challenges and matching pod/revision/binding identities.
Scheduler health now reflects successful database polling and a live supervisor.
Failure and multi-replica workload qualification remain separate release gates.

`runtime.image` accepts an administrator-selected image without mandatory catalog
membership. The optional catalog only supplies tested defaults when no image is
specified; it currently contains no qualified default. A runtime-version change
without an explicit compatibility path remains blocked for migration assessment.
Custom images must implement the runtime protocol, TLS configuration and probes.
Administrator image selection is not proof of protocol/schema/model compatibility.

These changes are verified by Go and API-server tests. Local Kubernetes load,
node/pod failure, forced shutdown, metrics outage, rolling update and OpenShift
tests remain release gates.
