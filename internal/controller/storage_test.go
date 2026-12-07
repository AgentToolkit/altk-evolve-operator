package controller

import (
	"context"
	"encoding/pem"
	"errors"
	"k8s.io/apimachinery/pkg/api/meta"
	"net/http/httptest"
	ctrl "sigs.k8s.io/controller-runtime"
	"testing"

	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/database"
	core "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

type databaseStub struct {
	ensure func(string, string) (database.Allocation, error)
	delete func(string) error
}

type epochDatabase struct {
	epoch   int64
	stopped bool
}

func (d *epochDatabase) Epoch(context.Context, string) (int64, error) {
	if d.epoch == 0 {
		d.epoch = 1
	}
	return d.epoch, nil
}
func (d *epochDatabase) Ensure(context.Context, string, string) (database.Allocation, error) {
	panic("generation-aware path required")
}
func (d *epochDatabase) EnsureGeneration(_ context.Context, uid, password string, generation, epoch int64) (database.Allocation, error) {
	if epoch != d.epoch {
		return database.Allocation{}, database.ErrStale
	}
	d.stopped = false
	return database.Names(uid), nil
}
func (d *epochDatabase) Suspend(context.Context, string, int64) error {
	if d.epoch == 0 {
		d.epoch = 1
	}
	if !d.stopped {
		d.epoch++
	}
	d.stopped = true
	return nil
}
func (d *epochDatabase) Delete(context.Context, string) error { return nil }

func TestResumeUsesNewImmutableCredentialSecret(t *testing.T) {
	ctx := context.Background()
	m := fixture(t)
	c := fakeClient(t, m)
	provider := &epochDatabase{}
	storage := &StorageManager{Client: c, Reader: c, Database: provider}
	endpoint := DatabaseEndpoint{Host: "db", Port: 5432, CA: []byte("ca")}
	first, e := storage.Ensure(ctx, m, endpoint)
	if e != nil {
		t.Fatal(e)
	}
	m.Generation++
	if e = storage.Suspend(ctx, m); e != nil {
		t.Fatal(e)
	}
	m.Generation++
	second, e := storage.Ensure(ctx, m, endpoint)
	if e != nil {
		t.Fatal(e)
	}
	if first.Name == second.Name || string(first.Data["connection.json"]) == string(second.Data["connection.json"]) {
		t.Fatal("resume reused old runtime credentials")
	}
	if e = c.Get(ctx, client.ObjectKeyFromObject(first), first); e != nil {
		t.Fatal("old Secret mutated instead of issuing a new immutable one", e)
	}
	if e = storage.Delete(ctx, m); e != nil {
		t.Fatal(e)
	}
	secrets := &core.SecretList{}
	if e = c.List(ctx, secrets); e != nil || len(secrets.Items) != 0 {
		t.Fatal("credential epochs survived database deletion", e)
	}
}

func TestStoppedConditionRequiresDatabaseExclusion(t *testing.T) {
	ctx := context.Background()
	m := fixture(t)
	m.Spec.Lifecycle.DesiredState = "Stopped"
	c := fakeClient(t, m)
	provider := &epochDatabase{}
	r := Reconciler{Client: c, StorageFactory: func(context.Context, *v1.EvolveMemory) (*StorageManager, DatabaseEndpoint, error) {
		return &StorageManager{Client: c, Reader: c, Database: provider}, DatabaseEndpoint{}, nil
	}}
	for range 2 {
		if _, e := r.Reconcile(ctx, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(m)}); e != nil {
			t.Fatal(e)
		}
	}
	if e := c.Get(ctx, client.ObjectKeyFromObject(m), m); e != nil {
		t.Fatal(e)
	}
	if !provider.stopped || !meta.IsStatusConditionTrue(m.Status.Conditions, "Stopped") {
		t.Fatal("stopped without verified database exclusion")
	}
}

func TestProvisioningTargetBinding(t *testing.T) {
	server := httptest.NewTLSServer(nil)
	defer server.Close()
	ca := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: server.Certificate().Raw})
	m := fixture(t)
	secret := &core.Secret{}
	secret.Name = m.Spec.Storage.Postgres.ProvisioningSecretRef.Name
	secret.Namespace = m.Namespace
	secret.Data = map[string][]byte{"host": []byte("postgres.example"), "port": []byte("5432"), "dbname": []byte("control"), "username": []byte("provisioner"), "password": []byte("admin-password"), "ca.crt": ca}
	c := fakeClient(t, m, secret)
	r := Reconciler{Client: c, Reader: c}
	ctx := context.Background()
	storage, _, e := r.storage(ctx, m)
	if e != nil {
		t.Fatal(e)
	}
	provider := storage.Database.(*database.Provisioner)
	if provider.Config.TLSConfig.InsecureSkipVerify || provider.Config.TLSConfig.ServerName != "postgres.example" || len(provider.Config.Fallbacks) != 0 {
		t.Fatal("database TLS can downgrade")
	}
	m.Status.Storage.ProvisioningBinding = storage.BindingID
	secret.Data["password"] = []byte("rotated-admin-password")
	if e = c.Update(ctx, secret); e != nil {
		t.Fatal(e)
	}
	if _, _, e = r.storage(ctx, m); e != nil {
		t.Fatal("provisioner password rotation changed target binding", e)
	}
	secret.Data["dbname"] = []byte("different-control")
	if e = c.Update(ctx, secret); e != nil {
		t.Fatal(e)
	}
	if _, _, e = r.storage(ctx, m); e == nil {
		t.Fatal("mutable Secret redirected allocation/deletion")
	}
}

func (d databaseStub) Ensure(_ context.Context, u, p string) (database.Allocation, error) {
	return d.ensure(u, p)
}
func (d databaseStub) Delete(_ context.Context, u string) error { return d.delete(u) }

func TestStorageCredentialLifecycle(t *testing.T) {
	ctx := context.Background()
	m := fixture(t)
	c := fakeClient(t, m)
	endpoint := DatabaseEndpoint{Host: "postgres.example", Port: 5432, CA: []byte("test-ca")}
	key := types.NamespacedName{Namespace: m.Namespace, Name: RuntimeSecretName(m.UID)}
	password := ""
	deleteErr := errors.New("database blocked")
	storage := StorageManager{Client: c, Reader: c, Database: databaseStub{
		ensure: func(uid, received string) (database.Allocation, error) {
			var persisted core.Secret
			if e := c.Get(ctx, key, &persisted); e != nil {
				t.Fatal("database called before Secret persisted", e)
			}
			if password != "" && password != received {
				t.Fatal("retry changed password")
			}
			password = received
			return database.Names(uid), nil
		},
		delete: func(uid string) error {
			var persisted core.Secret
			if e := c.Get(ctx, key, &persisted); e != nil {
				t.Fatal("credentials removed before database deletion", e)
			}
			return deleteErr
		},
	}}
	first, e := storage.Ensure(ctx, m, endpoint)
	if e != nil {
		t.Fatal(e)
	}
	second, e := storage.Ensure(ctx, m, endpoint)
	if e != nil {
		t.Fatal(e)
	}
	if string(first.Data["connection.json"]) != string(second.Data["connection.json"]) || len(password) < 40 || len(first.Data) != 2 {
		t.Fatal("unexpected generated credentials")
	}
	endpoint.Host = "different.example"
	if _, e = storage.Ensure(ctx, m, endpoint); !errors.Is(e, ErrCredentials) {
		t.Fatal("endpoint change silently accepted", e)
	}
	if e = storage.Delete(ctx, m); !errors.Is(e, deleteErr) {
		t.Fatal(e)
	}
	if e = c.Get(ctx, key, &core.Secret{}); e != nil {
		t.Fatal("failed deletion removed credentials", e)
	}
	deleteErr = nil
	if e = storage.Delete(ctx, m); e != nil {
		t.Fatal(e)
	}
	if e = c.Get(ctx, key, &core.Secret{}); !apierrors.IsNotFound(e) {
		t.Fatal("successful database cleanup retained credentials", e)
	}
}

func TestStorageRefusesForeignSecret(t *testing.T) {
	ctx := context.Background()
	m := fixture(t)
	c := fakeClient(t, m)
	foreign := &core.Secret{}
	foreign.Name = RuntimeSecretName(m.UID)
	foreign.Namespace = m.Namespace
	if e := c.Create(ctx, foreign); e != nil {
		t.Fatal(e)
	}
	storage := StorageManager{Client: c, Reader: c, Database: databaseStub{
		ensure: func(string, string) (database.Allocation, error) {
			t.Fatal("unowned credentials reached database")
			return database.Allocation{}, nil
		},
		delete: func(string) error { t.Fatal("unowned credentials reached deletion"); return nil },
	}}
	if _, e := storage.Ensure(ctx, m, DatabaseEndpoint{Host: "db", Port: 5432, CA: []byte("ca")}); !errors.Is(e, ErrCredentials) {
		t.Fatal(e)
	}
	if e := storage.Delete(ctx, m); !errors.Is(e, ErrCredentials) {
		t.Fatal(e)
	}
	if e := c.Get(ctx, client.ObjectKeyFromObject(foreign), &core.Secret{}); e != nil {
		t.Fatal(e)
	}
}
