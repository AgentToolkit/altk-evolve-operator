# PostgreSQL allocation lifecycle

`internal/database` implements the provisioner boundary. The controller package
contains a `StorageManager` that persists generated immutable Secrets before
provisioning and removes them after database deletion. The main reconciliation
loop now calls it. The CRD requires a provisioning Secret and template database;
the deletion finalizer waits for runtime pods to terminate and invokes database
cleanup before removing credentials. The complete Kubernetes/runtime lifecycle
remains unqualified; the renderer now uses a redundant Deployment and HPA.

## Credentials and prerequisites

Use a dedicated provisioner login with `CREATEDB` and `CREATEROLE`, and a dedicated
control database it owns. The control database contains the private
`evolve_operator.allocations` ledger. Runtime pods receive only their generated
per-instance login, never the provisioner's credentials.

The administrator must provide a PostgreSQL template database with pgvector
already installed and mark it `IS_TEMPLATE true`. The provisioner clones that
template. This permits limited provisioning credentials without granting
superuser solely to install pgvector. Template data is copied: use a dedicated
empty template containing only required extensions. The CRD requires an explicit template database name.

The integration test uses PostgreSQL 16 with pgvector and verifies the complete
flow under a non-superuser provisioner. Provider-specific role restrictions and
other PostgreSQL versions have not yet been qualified.

The provisioning Secret uses `host`, `port`, `dbname` (the control database),
`username`, `password`, and `ca.crt`. The controller verifies the server certificate
and hostname, disables plaintext fallbacks, and persists the target identity before
side effects. Changing the Secret's host/port/control database cannot redirect an
existing allocation or its cleanup. Provisioner password changes preserve that
identity. Runtime credentials are a separate generated Secret.

## Creation and retries

The controller must first persist a cryptographically generated password in its
owned Kubernetes Secret. The storage manager generates 32 cryptographically random
bytes and encodes them as a password. A direct API reader resolves competing
Secret creation; the loser uses the winner's persisted password. Secrets are
immutable and must match owner UID, generated database/role, endpoint and CA.
`Ensure` does not rotate passwords on retries. Names are
deterministically derived from the immutable CR UID. A dedicated session holds
an allocation advisory lock through nontransactional database DDL.

Role creation and the ledger record commit together. The ledger records the role
OID and a SHA-256 digest of the random password; an existing database must belong
to that exact role. A lost/replaced Secret with a different password is rejected,
not silently rotated or advertised as ready. Restore its original credentials
from backup. Ledger rows created by the earlier local scaffold lack this digest
and deliberately require repair rather than automatic credential adoption.
Unknown existing
databases/roles are never adopted. Runtime login remains disabled until the clone
has pgvector and public database privileges have been revoked. A missing database
for an allocation previously marked ready is treated as lost data, not recreated.

The runtime role owns only its allocated database and objects and has no
superuser, createdb, createrole, replication, or bypass-RLS privileges. The
provisioner receives membership in the generated role to manage its database and
terminate its sessions. Runtime membership does not grant provisioner privileges.

## Stop and resume

Stop removes autoscaling and compute, then disables the runtime login and database
connections and terminates remaining database clients. `Stopped=True` requires
verified absence of clients and prepared transactions; a failure preserves the
finalizer and reports the blocked state. The database and its data remain intact.

The control database also holds a lifecycle ledger. Monotonic CR generations reject
stale running/stopping requests. A Running-to-Stopped transition advances the
credential epoch. Resume persists a new immutable Secret with an epoch-specific
name, fences again, atomically changes the password and recorded epoch, and only
then enables connections. Old pods retain obsolete credentials, including after
resume. Earlier epoch Secrets remain until CR deletion; deletion removes them all.
Ordinary reconcile retries do not rotate passwords. This is lifecycle rotation,
not a general-purpose credential rotation API.

Kubernetes child writes use resource-version preconditions and generation checks.
Initial creation reserves the object name with POST before transferring only the
controller's initialization field ownership to its apply manager. Other actors'
field ownership is preserved. Stop/delete use UID and resource-version guards so
a stale reconcile cannot delete a newer workload.

Real PostgreSQL 16 tests verify active-session exclusion, failed old-password
reconnection, data preservation, resume with new credentials, stale generation
rejection and stop before initial allocation. Controller tests verify new Secret
names and refusal to report Stopped without database exclusion. Full workload
cluster stop/resume and injected crashes between every step remain release gates.

## Destructive deletion

The controller must first stop new workload creation/scaling and drain replicas.
The provisioner then persists deletion intent, disables runtime login, disables
database connections, and drops the database with FORCE. PostgreSQL refuses
FORCE when prepared transactions or replication state prevent removal; retain
the finalizer and surface that error. See the official
[DROP DATABASE behavior](https://www.postgresql.org/docs/16/sql-dropdatabase.html).

The role is dropped only after the database. A deleted ledger tombstone remains
so delayed provisioning calls cannot recreate the same UID. Deletion before
initial provisioning also leaves a tombstone. Generated Kubernetes credentials
and supplemental storage may be removed only after database deletion succeeds.
Do not remove the external PostgreSQL cluster or its PVCs.

Ledger data belongs in administrator backups alongside allocated databases and
role definitions. Tombstone pruning, restore reconciliation, general credential
rotation and crash injection between every DDL step remain release work. Current tests
cover competing creation/deletion, idempotent retries, deletion before creation,
unknown allocation rejection and active-session exclusion. API-server tests cover
controller cleanup retries and generated Secret ownership/deletion; full cluster
qualification remains outstanding.
