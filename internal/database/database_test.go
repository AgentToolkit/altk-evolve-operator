package database

import (
	"context"
	"errors"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

func TestNames(t *testing.T) {
	a := Names("namespace/uid")
	if a != Names("namespace/uid") || a == Names("other") || len(a.Database) > 63 {
		t.Fatal(a)
	}
}

func TestProvisionLifecycle(t *testing.T) {
	dsn := os.Getenv("EVOLVE_TEST_PROVISION_POSTGRES_DSN")
	if dsn == "" {
		t.Skip("requires disposable PostgreSQL 16+ with pgvector")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	admin, e := pgx.Connect(ctx, dsn)
	if e != nil {
		t.Fatal(e)
	}
	defer admin.Close(context.Background())
	suffix := time.Now().Format("150405000000000")
	role, control, template := "prov_"+suffix, "control_"+suffix, "template_"+suffix
	exec := func(q string) {
		t.Helper()
		if _, e := admin.Exec(ctx, q); e != nil {
			t.Fatal(e)
		}
	}
	exec("CREATE ROLE " + ident(role) + " LOGIN CREATEDB CREATEROLE PASSWORD 'provisioner-test-password'")
	exec("CREATE DATABASE " + ident(control) + " OWNER " + ident(role))
	exec("CREATE DATABASE " + ident(template))
	cfg := admin.Config().Copy()
	cfg.Database = template
	tmp, e := pgx.ConnectConfig(ctx, cfg)
	if e != nil {
		t.Fatal(e)
	}
	if _, e = tmp.Exec(ctx, "CREATE EXTENSION vector"); e != nil {
		t.Fatal(e)
	}
	tmp.Close(ctx)
	exec("ALTER DATABASE " + ident(template) + " IS_TEMPLATE true")
	cfg = admin.Config().Copy()
	cfg.Database = control
	cfg.User = role
	cfg.Password = "provisioner-test-password"
	p := &Provisioner{Config: cfg, Template: template}
	uid := "memory-" + suffix
	password := "runtime-test-password-with-entropy"
	a := Names(uid)
	defer func() {
		admin.Exec(context.Background(), "DROP DATABASE IF EXISTS "+ident(a.Database)+" WITH (FORCE)")
		admin.Exec(context.Background(), "DROP ROLE IF EXISTS "+ident(a.Role))
		admin.Exec(context.Background(), "DROP DATABASE "+ident(control)+" WITH (FORCE)")
		admin.Exec(context.Background(), "ALTER DATABASE "+ident(template)+" IS_TEMPLATE false")
		admin.Exec(context.Background(), "DROP DATABASE "+ident(template))
		admin.Exec(context.Background(), "DROP ROLE "+ident(role))
	}()
	if _, e = p.Ensure(ctx, uid, password); e != nil {
		t.Fatal(e)
	}
	if _, e = p.Ensure(ctx, uid, password); e != nil {
		t.Fatal("retry", e)
	}
	if _, e = p.Ensure(ctx, uid, "a-different-persisted-password-value"); !errors.Is(e, ErrPassword) {
		t.Fatal("replacement Secret silently accepted", e)
	}
	runtime := cfg.Copy()
	runtime.User = a.Role
	runtime.Password = password
	runtime.Database = a.Database
	live, e := pgx.ConnectConfig(ctx, runtime)
	if e != nil {
		t.Fatal(e)
	}
	defer live.Close(ctx)
	if _, e = live.Exec(ctx, "CREATE TABLE proof(value text)"); e != nil {
		t.Fatal(e)
	}
	if _, e = live.Exec(ctx, "CREATE DATABASE forbidden"); e == nil {
		t.Fatal("runtime can create databases")
	}
	if _, e = live.Exec(ctx, "CREATE ROLE forbidden"); e == nil {
		t.Fatal("runtime can create roles")
	}
	// Runtime cannot cancel deletion by granting itself login again.
	if _, e = live.Exec(ctx, "ALTER ROLE "+ident(a.Role)+" LOGIN"); e == nil {
		t.Fatal("runtime can alter its LOGIN attribute")
	}
	if _, e = live.Exec(ctx, "INSERT INTO proof VALUES('preserved')"); e != nil {
		t.Fatal(e)
	}
	if e = p.Suspend(ctx, uid, 2); e != nil {
		t.Fatal("suspend", e)
	}
	if e = live.Ping(ctx); e == nil {
		t.Fatal("old writer survived stop")
	}
	if reconnect, e := pgx.ConnectConfig(ctx, runtime); e == nil {
		reconnect.Close(ctx)
		t.Fatal("runtime connected while stopped")
	}
	if _, e = p.EnsureGeneration(ctx, uid, password, 1, 1); !errors.Is(e, ErrStale) {
		t.Fatal("stale running generation reversed stop", e)
	}
	epoch, e := p.Epoch(ctx, uid)
	if e != nil || epoch != 2 {
		t.Fatal("stop did not advance credential epoch", epoch, e)
	}
	if _, e = p.EnsureGeneration(ctx, uid, password, 3, epoch); !errors.Is(e, ErrPassword) {
		t.Fatal("resume reused old credentials", e)
	}
	newPassword := "renewed-runtime-password-with-entropy"
	if _, e = p.EnsureGeneration(ctx, uid, newPassword, 3, epoch); e != nil {
		t.Fatal("resume", e)
	}
	if reconnect, e := pgx.ConnectConfig(ctx, runtime); e == nil {
		reconnect.Close(ctx)
		t.Fatal("old runtime password remained valid after resume")
	}
	runtime.Password = newPassword
	live, e = pgx.ConnectConfig(ctx, runtime)
	if e != nil {
		t.Fatal(e)
	}
	defer live.Close(ctx)
	var preserved string
	if e = live.QueryRow(ctx, "SELECT value FROM proof").Scan(&preserved); e != nil || preserved != "preserved" {
		t.Fatal("resume lost data", e)
	}
	if e = p.Suspend(ctx, uid, 2); !errors.Is(e, ErrStale) {
		t.Fatal("stale stop reversed resume", e)
	}
	if e = live.Ping(ctx); e != nil {
		t.Fatal("stale stop disconnected resumed runtime", e)
	}
	if e = p.Delete(ctx, uid); e != nil {
		t.Fatal(e)
	}
	if e = live.Ping(ctx); e == nil {
		t.Fatal("old writer survived deletion")
	}
	if reconnect, e := pgx.ConnectConfig(ctx, runtime); e == nil {
		reconnect.Close(ctx)
		t.Fatal("runtime reconnected")
	}
	if e = p.Delete(ctx, uid); e != nil {
		t.Fatal("delete retry", e)
	}
	if _, e = p.Ensure(ctx, uid, password); !errors.Is(e, ErrDeleted) {
		t.Fatal("stale reconcile recreated allocation", e)
	}

	t.Run("deletion_before_creation", func(t *testing.T) {
		uid := uid + "-never-started"
		if e := p.Delete(ctx, uid); e != nil {
			t.Fatal(e)
		}
		if _, e := p.Ensure(ctx, uid, password); !errors.Is(e, ErrDeleted) {
			t.Fatal(e)
		}
	})
	t.Run("stop_before_creation", func(t *testing.T) {
		uid := uid + "-initially-stopped"
		if e := p.Suspend(ctx, uid, 2); e != nil {
			t.Fatal(e)
		}
		if _, e := p.Ensure(ctx, uid, password); !errors.Is(e, ErrStale) {
			t.Fatal(e)
		}
		epoch, e := p.Epoch(ctx, uid)
		if e != nil {
			t.Fatal(e)
		}
		if _, e = p.EnsureGeneration(ctx, uid, password, 3, epoch); e != nil {
			t.Fatal(e)
		}
		if e = p.Delete(ctx, uid); e != nil {
			t.Fatal(e)
		}
	})
	t.Run("unknown_database_not_adopted_or_deleted", func(t *testing.T) {
		uid := uid + "-foreign"
		a := Names(uid)
		exec("CREATE DATABASE " + ident(a.Database))
		defer admin.Exec(ctx, "DROP DATABASE "+ident(a.Database))
		if _, e := p.Ensure(ctx, uid, password); !errors.Is(e, ErrOwnership) {
			t.Fatal(e)
		}
		if e := p.Delete(ctx, uid); !errors.Is(e, ErrOwnership) {
			t.Fatal(e)
		}
	})
	t.Run("competing_creation_and_deletion", func(t *testing.T) {
		uid := uid + "-race"
		var wg sync.WaitGroup
		results := make(chan error, 2)
		for range 2 {
			wg.Go(func() { _, e := p.Ensure(ctx, uid, password); results <- e })
		}
		wg.Wait()
		close(results)
		for e := range results {
			if e != nil {
				t.Fatal(e)
			}
		}
		results = make(chan error, 2)
		wg.Go(func() {
			_, e := p.Ensure(ctx, uid, password)
			if errors.Is(e, ErrDeleted) {
				e = nil
			}
			results <- e
		})
		wg.Go(func() { results <- p.Delete(ctx, uid) })
		wg.Wait()
		close(results)
		for e := range results {
			if e != nil {
				t.Fatal(e)
			}
		}
		if _, e := p.Ensure(ctx, uid, password); !errors.Is(e, ErrDeleted) {
			t.Fatal(e)
		}
	})
}
