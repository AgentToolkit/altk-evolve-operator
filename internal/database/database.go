// Package database owns per-instance PostgreSQL allocations. It must only run
// with provisioner credentials; never embed these credentials in runtime pods.
package database

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
)

var ErrOwnership = errors.New("database allocation ownership conflict")
var ErrDeleted = errors.New("database allocation is deleting or deleted")
var ErrPassword = errors.New("runtime credentials do not match the allocated database; restore the original Secret")

type Allocation struct{ Database, Role string }
type Provisioner struct {
	Config   *pgx.ConnConfig
	Template string
}

func Names(uid string) Allocation {
	sum := sha256.Sum256([]byte(uid))
	name := "ev_" + hex.EncodeToString(sum[:16])
	return Allocation{Database: name, Role: name}
}
func ident(s string) string   { return pgx.Identifier{s}.Sanitize() }
func literal(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }

// locked returns a dedicated session so CREATE/DROP DATABASE can run outside a
// transaction while all operations for the same allocation remain serialized.
func (p *Provisioner) locked(ctx context.Context, uid string) (*pgx.Conn, error) {
	if p.Config == nil || uid == "" {
		return nil, errors.New("provisioner configuration and UID required")
	}
	c, e := pgx.ConnectConfig(ctx, p.Config.Copy())
	if e != nil {
		return nil, e
	}
	fail := func(e error) (*pgx.Conn, error) { c.Close(context.Background()); return nil, e }
	if _, e = c.Exec(ctx, `SET standard_conforming_strings=on`); e != nil {
		return fail(e)
	}
	tx, e := c.Begin(ctx)
	if e != nil {
		return fail(e)
	}
	defer tx.Rollback(context.Background())
	if _, e = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('evolve.operator.schema',0))`); e != nil {
		return fail(e)
	}
	if _, e = tx.Exec(ctx, `CREATE SCHEMA IF NOT EXISTS evolve_operator`); e != nil {
		return fail(e)
	}
	if _, e = tx.Exec(ctx, `REVOKE ALL ON SCHEMA evolve_operator FROM PUBLIC`); e != nil {
		return fail(e)
	}
	if _, e = tx.Exec(ctx, `CREATE TABLE IF NOT EXISTS evolve_operator.allocations (
 uid text PRIMARY KEY, name text NOT NULL UNIQUE, role_oid oid NOT NULL,
 state text NOT NULL CHECK(state IN ('creating','ready','deleting','deleted')))`); e != nil {
		return fail(e)
	}
	if _, e = tx.Exec(ctx, `ALTER TABLE evolve_operator.allocations ADD COLUMN IF NOT EXISTS password_digest text`); e != nil {
		return fail(e)
	}
	if _, e = tx.Exec(ctx, `ALTER TABLE evolve_operator.allocations ADD COLUMN IF NOT EXISTS credential_epoch bigint NOT NULL DEFAULT 1`); e != nil {
		return fail(e)
	}
	if _, e = tx.Exec(ctx, `CREATE TABLE IF NOT EXISTS evolve_operator.lifecycle(uid text PRIMARY KEY,generation bigint NOT NULL,running boolean NOT NULL,epoch bigint NOT NULL)`); e != nil {
		return fail(e)
	}
	if e = tx.Commit(ctx); e != nil {
		return fail(e)
	}
	if _, e = c.Exec(ctx, `SELECT pg_advisory_lock(hashtextextended($1,0))`, "evolve.operator:"+uid); e != nil {
		return fail(e)
	}
	return c, nil
}

func state(ctx context.Context, c *pgx.Conn, uid string) (string, string, uint32, error) {
	var s, n string
	var oid uint32
	e := c.QueryRow(ctx, `SELECT state,name,role_oid FROM evolve_operator.allocations WHERE uid=$1`, uid).Scan(&s, &n, &oid)
	return s, n, oid, e
}

func validate(ctx context.Context, c *pgx.Conn, a Allocation, oid uint32) (bool, bool, error) {
	var actual uint32
	e := c.QueryRow(ctx, `SELECT oid FROM pg_roles WHERE rolname=$1`, a.Role).Scan(&actual)
	role := e == nil
	if e != nil && !errors.Is(e, pgx.ErrNoRows) {
		return false, false, e
	}
	if role && actual != oid {
		return false, false, ErrOwnership
	}
	var owner uint32
	e = c.QueryRow(ctx, `SELECT datdba FROM pg_database WHERE datname=$1`, a.Database).Scan(&owner)
	db := e == nil
	if e != nil && !errors.Is(e, pgx.ErrNoRows) {
		return false, false, e
	}
	if db && (!role || owner != oid) {
		return false, false, ErrOwnership
	}
	return role, db, nil
}

// Ensure expects the caller to persist password in its owned Kubernetes Secret
// before invocation. Retry never rotates passwords or enables a deleting role.
// Template must be an administrator-prepared database with pgvector installed.
func (p *Provisioner) Ensure(ctx context.Context, uid, password string) (Allocation, error) {
	return p.EnsureGeneration(ctx, uid, password, 1, 1)
}

func (p *Provisioner) EnsureGeneration(ctx context.Context, uid, password string, generation, epoch int64) (Allocation, error) {
	a := Names(uid)
	digestBytes := sha256.Sum256([]byte(password))
	digest := hex.EncodeToString(digestBytes[:])
	if len(password) < 24 || strings.ContainsRune(password, 0) || p.Template == "" {
		return a, errors.New("strong persisted password and pgvector template required")
	}
	c, e := p.locked(ctx, uid)
	if e != nil {
		return a, e
	}
	defer c.Close(context.Background())
	s, n, oid, e := state(ctx, c, uid)
	if e != nil && !errors.Is(e, pgx.ErrNoRows) {
		return a, e
	}
	if s == "deleting" || s == "deleted" {
		return a, ErrDeleted
	}
	if _, err := intent(ctx, c, uid, generation, true, epoch); err != nil {
		return a, err
	}
	if errors.Is(e, pgx.ErrNoRows) {
		var exists bool
		if e = c.QueryRow(ctx, `SELECT EXISTS(SELECT FROM pg_roles WHERE rolname=$1) OR EXISTS(SELECT FROM pg_database WHERE datname=$1)`, a.Role).Scan(&exists); e != nil {
			return a, e
		}
		if exists {
			return a, ErrOwnership
		}
		tx, e := c.Begin(ctx)
		if e != nil {
			return a, e
		}
		defer tx.Rollback(context.Background())
		// Password must be a SQL literal for CREATE ROLE. Do not return a server
		// diagnostic containing this statement or attach SQL to logs/traces.
		if _, e = tx.Exec(ctx, "CREATE ROLE "+ident(a.Role)+" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD "+literal(password)); e != nil {
			return a, errors.New("runtime role creation failed")
		}
		var admin string
		if e = tx.QueryRow(ctx, `SELECT current_user`).Scan(&admin); e != nil {
			return a, e
		}
		if _, e = tx.Exec(ctx, "GRANT "+ident(a.Role)+" TO "+ident(admin)+" WITH INHERIT TRUE, SET TRUE"); e != nil {
			return a, e
		}
		if e = tx.QueryRow(ctx, `SELECT oid FROM pg_roles WHERE rolname=$1`, a.Role).Scan(&oid); e != nil {
			return a, e
		}
		if _, e = tx.Exec(ctx, `INSERT INTO evolve_operator.allocations(uid,name,role_oid,state,password_digest,credential_epoch) VALUES($1,$2,$3,'creating',$4,$5)`, uid, a.Database, oid, digest, epoch); e != nil {
			return a, e
		}
		if e = tx.Commit(ctx); e != nil {
			return a, e
		}
		s = "creating"
		n = a.Database
	} else if e != nil {
		return a, e
	}
	if n != a.Database {
		return a, ErrOwnership
	}
	if s == "deleting" || s == "deleted" {
		return a, ErrDeleted
	}
	var recordedDigest string
	var credentialEpoch int64
	if e = c.QueryRow(ctx, `SELECT coalesce(password_digest,''),credential_epoch FROM evolve_operator.allocations WHERE uid=$1`, uid).Scan(&recordedDigest, &credentialEpoch); e != nil {
		return a, e
	}
	if credentialEpoch == epoch && recordedDigest != digest {
		return a, ErrPassword
	}
	role, db, e := validate(ctx, c, a, oid)
	if e != nil {
		return a, e
	}
	if !role {
		return a, ErrOwnership
	}
	if credentialEpoch != epoch {
		if digest == recordedDigest {
			return a, ErrPassword
		}
		if e = fence(ctx, c, a, role, db); e != nil {
			return a, e
		}
		tx, err := c.Begin(ctx)
		if err != nil {
			return a, err
		}
		defer tx.Rollback(context.Background())
		if _, err = tx.Exec(ctx, "ALTER ROLE "+ident(a.Role)+" PASSWORD "+literal(password)); err != nil {
			return a, errors.New("runtime credential renewal failed")
		}
		if _, err = tx.Exec(ctx, `UPDATE evolve_operator.allocations SET password_digest=$2,credential_epoch=$3 WHERE uid=$1`, uid, digest, epoch); err != nil {
			return a, err
		}
		if err = tx.Commit(ctx); err != nil {
			return a, err
		}
	}
	if !db {
		if s == "ready" {
			return a, ErrOwnership
		} // Missing live data is not a fresh allocation.
		if _, e = c.Exec(ctx, "CREATE DATABASE "+ident(a.Database)+" OWNER "+ident(a.Role)+" TEMPLATE "+ident(p.Template)); e != nil {
			return a, e
		}
	}
	if s == "ready" {
		return a, enable(ctx, c, a)
	}
	if _, e = c.Exec(ctx, "ALTER DATABASE "+ident(a.Database)+" ALLOW_CONNECTIONS true"); e != nil {
		return a, e
	}
	if _, e = c.Exec(ctx, "REVOKE ALL ON DATABASE "+ident(a.Database)+" FROM PUBLIC"); e != nil {
		return a, e
	}
	// Check template contents before enabling login. No superuser extension
	// installation is attempted using the provisioner's limited credentials.
	target := p.Config.Copy()
	target.Database = a.Database
	d, e := pgx.ConnectConfig(ctx, target)
	if e != nil {
		return a, e
	}
	var vector bool
	e = d.QueryRow(ctx, `SELECT EXISTS(SELECT FROM pg_extension WHERE extname='vector')`).Scan(&vector)
	d.Close(context.Background())
	if e != nil {
		return a, e
	}
	if !vector {
		return a, errors.New("allocated database lacks pgvector; fix the template before creating new allocations")
	}
	tx, e := c.Begin(ctx)
	if e != nil {
		return a, e
	}
	defer tx.Rollback(context.Background())
	if _, e = tx.Exec(ctx, "ALTER ROLE "+ident(a.Role)+" LOGIN"); e != nil {
		return a, e
	}
	if _, e = tx.Exec(ctx, `UPDATE evolve_operator.allocations SET state='ready' WHERE uid=$1`, uid); e != nil {
		return a, e
	}
	return a, tx.Commit(ctx)
}

// Delete keeps a durable tombstone: an old Ensure cannot resurrect this UID.
// Disable login before terminating sessions so an old runtime cannot reconnect.
// PostgreSQL refuses FORCE when prepared transactions/replication prevent safe
// removal; in that case callers retain the finalizer and retry/report the error.
func (p *Provisioner) Delete(ctx context.Context, uid string) error {
	c, e := p.locked(ctx, uid)
	if e != nil {
		return e
	}
	defer c.Close(context.Background())
	s, n, oid, e := state(ctx, c, uid)
	if errors.Is(e, pgx.ErrNoRows) {
		a := Names(uid)
		var exists bool
		if e = c.QueryRow(ctx, `SELECT EXISTS(SELECT FROM pg_roles WHERE rolname=$1) OR EXISTS(SELECT FROM pg_database WHERE datname=$1)`, a.Role).Scan(&exists); e != nil {
			return e
		}
		if exists {
			return ErrOwnership
		}
		// Deletion can win before the first provisioning reconciliation. Persist
		// that outcome so a delayed Ensure cannot create an orphan allocation.
		_, e = c.Exec(ctx, `INSERT INTO evolve_operator.allocations(uid,name,role_oid,state) VALUES($1,$2,0,'deleted')`, uid, a.Database)
		return e
	}
	if e != nil {
		return e
	}
	a := Names(uid)
	if n != a.Database {
		return ErrOwnership
	}
	role, db, e := validate(ctx, c, a, oid)
	if e != nil {
		return e
	}
	if s == "deleted" {
		if role || db {
			return ErrOwnership
		}
		return nil
	}
	if _, e = c.Exec(ctx, `UPDATE evolve_operator.allocations SET state='deleting' WHERE uid=$1`, uid); e != nil {
		return e
	}
	if role {
		if _, e = c.Exec(ctx, "ALTER ROLE "+ident(a.Role)+" NOLOGIN"); e != nil {
			return e
		}
	}
	if db {
		if _, e = c.Exec(ctx, "ALTER DATABASE "+ident(a.Database)+" ALLOW_CONNECTIONS false"); e != nil {
			return e
		}
		if _, e = c.Exec(ctx, "DROP DATABASE "+ident(a.Database)+" WITH (FORCE)"); e != nil {
			return fmt.Errorf("drop allocated database: %w", e)
		}
	}
	if role {
		if _, e = c.Exec(ctx, "DROP ROLE "+ident(a.Role)); e != nil {
			return e
		}
	}
	_, e = c.Exec(ctx, `UPDATE evolve_operator.allocations SET state='deleted' WHERE uid=$1`, uid)
	return e
}
