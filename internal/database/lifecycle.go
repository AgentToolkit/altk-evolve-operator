package database

import (
	"context"
	"errors"
	"github.com/jackc/pgx/v5"
)

var ErrStale = errors.New("stale lifecycle generation or credential epoch")

// intent is called under the allocation session lock. Credential epochs advance
// on Running -> Stopped, so a resumed runtime never receives the old password.
func intent(ctx context.Context, c *pgx.Conn, uid string, generation int64, running bool, expectedEpoch int64) (int64, error) {
	if generation < 1 {
		return 0, ErrStale
	}
	var previous, epoch int64
	var wasRunning bool
	e := c.QueryRow(ctx, `SELECT generation,running,epoch FROM evolve_operator.lifecycle WHERE uid=$1`, uid).Scan(&previous, &wasRunning, &epoch)
	if errors.Is(e, pgx.ErrNoRows) {
		epoch = 1
		if !running {
			epoch = 2
		}
	} else if e != nil {
		return 0, e
	} else {
		if generation < previous || (generation == previous && running != wasRunning) {
			return 0, ErrStale
		}
		if !running && wasRunning {
			epoch++
		}
	}
	if running && expectedEpoch != epoch {
		return 0, ErrStale
	}
	_, e = c.Exec(ctx, `INSERT INTO evolve_operator.lifecycle(uid,generation,running,epoch) VALUES($1,$2,$3,$4)
 ON CONFLICT(uid) DO UPDATE SET generation=excluded.generation,running=excluded.running,epoch=excluded.epoch`, uid, generation, running, epoch)
	return epoch, e
}

func (p *Provisioner) Epoch(ctx context.Context, uid string) (int64, error) {
	c, e := p.locked(ctx, uid)
	if e != nil {
		return 0, e
	}
	defer c.Close(context.Background())
	s, _, _, e := state(ctx, c, uid)
	if e != nil && !errors.Is(e, pgx.ErrNoRows) {
		return 0, e
	}
	if s == "deleting" || s == "deleted" {
		return 0, ErrDeleted
	}
	var epoch int64
	e = c.QueryRow(ctx, `SELECT epoch FROM evolve_operator.lifecycle WHERE uid=$1`, uid).Scan(&epoch)
	if errors.Is(e, pgx.ErrNoRows) {
		return 1, nil
	}
	return epoch, e
}

func fence(ctx context.Context, c *pgx.Conn, a Allocation, role, db bool) error {
	if role {
		if _, e := c.Exec(ctx, "ALTER ROLE "+ident(a.Role)+" NOLOGIN"); e != nil {
			return e
		}
	}
	if !db {
		return nil
	}
	if _, e := c.Exec(ctx, "ALTER DATABASE "+ident(a.Database)+" ALLOW_CONNECTIONS false"); e != nil {
		return e
	}
	var terminated bool
	if e := c.QueryRow(ctx, `SELECT coalesce(bool_and(pg_terminate_backend(pid,5000)),true) FROM pg_stat_activity
 WHERE datname=$1 AND backend_type='client backend'`, a.Database).Scan(&terminated); e != nil {
		return e
	}
	if !terminated {
		return errors.New("runtime sessions have not terminated")
	}
	var pending bool
	if e := c.QueryRow(ctx, `SELECT EXISTS(SELECT FROM pg_prepared_xacts WHERE database=$1)
 OR EXISTS(SELECT FROM pg_stat_activity WHERE datname=$1 AND backend_type='client backend')`, a.Database).Scan(&pending); e != nil {
		return e
	}
	if pending {
		return errors.New("database still has sessions or prepared transactions")
	}
	return nil
}

func (p *Provisioner) Suspend(ctx context.Context, uid string, generation int64) error {
	c, e := p.locked(ctx, uid)
	if e != nil {
		return e
	}
	defer c.Close(context.Background())
	s, n, oid, e := state(ctx, c, uid)
	if e != nil && !errors.Is(e, pgx.ErrNoRows) {
		return e
	}
	if s == "deleting" || s == "deleted" {
		return ErrDeleted
	}
	a := Names(uid)
	if n != "" && n != a.Database {
		return ErrOwnership
	}
	role, db, e := validate(ctx, c, a, oid)
	if e != nil {
		return e
	}
	if s == "ready" && (!role || !db) {
		return ErrOwnership
	}
	if _, e = intent(ctx, c, uid, generation, false, 0); e != nil {
		return e
	}
	return fence(ctx, c, a, role, db)
}

func enable(ctx context.Context, c *pgx.Conn, a Allocation) error {
	tx, e := c.Begin(ctx)
	if e != nil {
		return e
	}
	defer tx.Rollback(context.Background())
	if _, e = tx.Exec(ctx, "ALTER DATABASE "+ident(a.Database)+" ALLOW_CONNECTIONS true"); e != nil {
		return e
	}
	if _, e = tx.Exec(ctx, "ALTER ROLE "+ident(a.Role)+" LOGIN"); e != nil {
		return e
	}
	return tx.Commit(ctx)
}
