package test

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/catalog"
	controller "github.com/AgentToolkit/altk-evolve-operator/internal/controller"
	"github.com/AgentToolkit/altk-evolve-operator/internal/database"
	apps "k8s.io/api/apps/v1"
	autoscaling "k8s.io/api/autoscaling/v2"
	coord "k8s.io/api/coordination/v1"
	core "k8s.io/api/core/v1"
	netv1 "k8s.io/api/networking/v1"
	policy "k8s.io/api/policy/v1"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	"math/big"
	"os"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/envtest"
	"sigs.k8s.io/yaml"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestControllerOnAPIServer(t *testing.T) {
	if os.Getenv("KUBEBUILDER_ASSETS") == "" {
		t.Skip("requires isolated envtest binaries")
	}
	e := &envtest.Environment{CRDDirectoryPaths: []string{"../config/crd/bases"}, ErrorIfCRDPathMissing: true}
	cfg, err := e.Start()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = e.Stop() })
	scheme := runtime.NewScheme()
	for _, add := range []func(*runtime.Scheme) error{v1.AddToScheme, core.AddToScheme, apps.AddToScheme, autoscaling.AddToScheme, policy.AddToScheme, coord.AddToScheme, netv1.AddToScheme} {
		_ = add(scheme)
	}
	c, err := client.New(cfg, client.Options{Scheme: scheme})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	ns := &core.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "controller-test"}}
	if err = c.Create(ctx, ns); err != nil {
		t.Fatal(err)
	}
	t.Run("atomic-create-precondition", func(t *testing.T) {
		cm := &core.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "create-precondition", Namespace: ns.Name}, Data: map[string]string{"value": "original"}}
		if e := c.Create(ctx, cm); e != nil {
			t.Fatal(e)
		}
		replacement := &core.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: cm.Name, Namespace: cm.Namespace}, Data: map[string]string{"value": "overwrite"}}
		if e := c.Create(ctx, replacement); e == nil {
			t.Fatal("create overwrote existing object")
		}
	})

	raw, _ := os.ReadFile("../config/samples/evolvememory.yaml")
	m := &v1.EvolveMemory{}
	_ = yaml.Unmarshal(raw, m)
	m.Namespace = ns.Name
	if err = c.Patch(ctx, m, client.Apply, client.FieldOwner("consumer-a")); err != nil {
		t.Fatal(err)
	}
	release := catalog.Release{Version: "0.1.0", Image: "test.invalid/runtime@sha256:" + strings.Repeat("a", 64), EvolveVersion: "test", Schema: "test", EmbeddingFingerprint: "test"}
	r := &controller.Reconciler{Client: c, Releases: map[string]catalog.Release{"0.1.0": release}}
	provisioner := &credentialDatabase{blockDelete: true}
	r.StorageFactory = func(context.Context, *v1.EvolveMemory) (*controller.StorageManager, controller.DatabaseEndpoint, error) {
		return &controller.StorageManager{Client: c, Reader: c, Database: provisioner}, controller.DatabaseEndpoint{Host: "postgres.example", Port: 5432, CA: []byte("fixture-ca")}, nil
	}
	reconcile := func() {
		t.Helper()
		if _, err := r.Reconcile(ctx, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(m)}); err != nil {
			t.Fatal(err)
		}
		if err := c.Get(ctx, client.ObjectKeyFromObject(m), m); err != nil {
			t.Fatal(err)
		}
	}
	reconcile()
	reconcile()
	if meta.FindStatusCondition(m.Status.Conditions, "DependenciesReady").Reason != "SecretMissing" {
		t.Fatal("missing dependency not reported")
	}
	key, _ := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	template := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "test"}, NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour), DNSNames: []string{m.Name + "-api." + m.Namespace + ".svc", m.Name + "-api." + m.Namespace + ".svc.cluster.local"}, IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageDigitalSignature}
	der, _ := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	crt := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	keyder, _ := x509.MarshalPKCS8PrivateKey(key)
	keypem := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyder})
	secrets := []core.Secret{{ObjectMeta: metav1.ObjectMeta{Name: "evolve-postgres", Namespace: ns.Name}, Data: map[string][]byte{"host": []byte("db.example.com"), "port": []byte("5432"), "dbname": []byte("memory"), "username": []byte("memory"), "password": []byte("test-only"), "ca.crt": crt}}, {ObjectMeta: metav1.ObjectMeta{Name: "evolve-model", Namespace: ns.Name}, Data: map[string][]byte{"apiKey": []byte("test-only")}}, {ObjectMeta: metav1.ObjectMeta{Name: "evolve-api-tls", Namespace: ns.Name}, Type: core.SecretTypeTLS, Data: map[string][]byte{"tls.crt": crt, "tls.key": keypem}}}
	for i := range secrets {
		if err = c.Create(ctx, &secrets[i]); err != nil {
			t.Fatal(err)
		}
	}
	reconcile()
	if m.Status.DesiredRevision == "" || m.Status.AppliedRevision != "" || meta.IsStatusConditionTrue(m.Status.Conditions, "Ready") {
		t.Fatal("resource creation misreported as runtime readiness")
	}
	before := m.Status.DesiredRevision
	sts := &apps.Deployment{}
	if err = c.Get(ctx, client.ObjectKey{Namespace: ns.Name, Name: m.Name + "-runtime"}, sts); err != nil {
		t.Fatal(err)
	}
	if sts.Spec.Replicas == nil || *sts.Spec.Replicas != 2 {
		t.Fatal("initial minimum capacity missing")
	}
	if err = c.Patch(ctx, sts, client.RawPatch(types.MergePatchType, []byte(`{"spec":{"replicas":7}}`)), client.FieldOwner("horizontal-pod-autoscaler")); err != nil {
		t.Fatal(err)
	}
	generation := sts.Generation
	reconcile()
	if err = c.Get(ctx, client.ObjectKeyFromObject(sts), sts); err != nil {
		t.Fatal(err)
	}
	if generation != sts.Generation || before != m.Status.DesiredRevision {
		t.Fatal("idempotent reconcile changed desired configuration")
	}
	if *sts.Spec.Replicas != 7 {
		t.Fatal("operator overwrote HPA decision")
	}
	if !meta.IsStatusConditionFalse(m.Status.Conditions, "AutoscalingReady") {
		t.Fatal("missing metrics not reported")
	}
	model := &secrets[1]
	model.Data["apiKey"] = []byte("rotated-test-only")
	if err = c.Update(ctx, model); err != nil {
		t.Fatal(err)
	}
	reconcile()
	if m.Status.DesiredRevision == before {
		t.Fatal("secret rotation missed")
	}
	t.Run("foreign-child-fields-not-forced", func(t *testing.T) {
		cm := &core.ConfigMap{}
		if e := c.Get(ctx, client.ObjectKey{Namespace: m.Namespace, Name: m.Name + "-config"}, cm); e != nil {
			t.Fatal(e)
		}
		original := cm.Data["runtime.json"]
		patch, _ := json.Marshal(map[string]any{"data": map[string]string{"runtime.json": "external-value"}})
		if e := c.Patch(ctx, cm, client.RawPatch(types.MergePatchType, patch), client.FieldOwner("external-editor")); e != nil {
			t.Fatal(e)
		}
		if _, e := r.Reconcile(ctx, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(m)}); e == nil {
			t.Fatal("foreign child field was silently forced")
		}
		if e := c.Get(ctx, client.ObjectKeyFromObject(cm), cm); e != nil {
			t.Fatal(e)
		}
		if cm.Data["runtime.json"] != "external-value" {
			t.Fatal("controller overwrote foreign data")
		}
		patch, _ = json.Marshal(map[string]any{"data": map[string]string{"runtime.json": original}})
		if e := c.Patch(ctx, cm, client.RawPatch(types.MergePatchType, patch), client.FieldOwner("external-editor")); e != nil {
			t.Fatal(e)
		}
	})
	reconcile()
	// SSA ownership must surface conflicts, never force spec ownership.
	desired := &v1.EvolveMemory{ObjectMeta: metav1.ObjectMeta{Name: m.Name, Namespace: m.Namespace}, Spec: m.DeepCopy().Spec}
	desired.TypeMeta = metav1.TypeMeta{APIVersion: v1.GroupVersion.String(), Kind: "EvolveMemory"}
	desired.ResourceVersion = ""
	desired.UID = ""
	desired.ManagedFields = nil
	desired.Status = v1.EvolveMemoryStatus{}
	desired.Spec.Model.Name = "consumer-a"
	if err = c.Patch(ctx, desired, client.Apply, client.FieldOwner("consumer-a")); err != nil {
		t.Fatal(err)
	}
	desired.ResourceVersion = ""
	desired.ManagedFields = nil
	desired.Spec.Model.Name = "consumer-b"
	if err = c.Patch(ctx, desired, client.Apply, client.FieldOwner("consumer-b")); err == nil {
		t.Fatal("competing SSA writer did not conflict")
	}
	t.Run("generated-credentials", func(t *testing.T) {
		provider := &credentialDatabase{}
		storage := controller.StorageManager{Client: c, Reader: c, Database: provider}
		endpoint := controller.DatabaseEndpoint{Host: "postgres.example", Port: 5432, CA: []byte("fixture-ca")}
		results := make(chan error, 2)
		var wg sync.WaitGroup
		for range 2 {
			wg.Go(func() { _, e := storage.Ensure(ctx, m, endpoint); results <- e })
		}
		wg.Wait()
		close(results)
		for e := range results {
			if e != nil {
				t.Fatal(e)
			}
		}
		secret := &core.Secret{}
		key := client.ObjectKey{Namespace: m.Namespace, Name: controller.RuntimeSecretName(m.UID)}
		if e := c.Get(ctx, key, secret); e != nil {
			t.Fatal(e)
		}
		secret.Data["connection.json"] = []byte("replacement")
		if e := c.Update(ctx, secret); e == nil {
			t.Fatal("API server accepted mutation of immutable credentials")
		}
		provider.blockDelete = true
		if e := storage.Delete(ctx, m); e == nil {
			t.Fatal("blocked database deletion reported success")
		}
		if e := c.Get(ctx, key, secret); e != nil {
			t.Fatal("blocked deletion removed Secret", e)
		}
		provider.blockDelete = false
		if e := storage.Delete(ctx, m); e != nil {
			t.Fatal(e)
		}
	})
	if err = c.Delete(ctx, m); err != nil {
		t.Fatal(err)
	}
	for range 3 {
		if _, err = r.Reconcile(ctx, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(m)}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err = r.Reconcile(ctx, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(m)}); err == nil {
		t.Fatal("blocked database deletion reported success")
	}
	if err = c.Get(ctx, client.ObjectKeyFromObject(m), m); err != nil {
		t.Fatal(err)
	}
	if meta.FindStatusCondition(m.Status.Conditions, "Ready").Reason != "DeletionBlocked" {
		t.Fatal("missing deletion failure evidence")
	}
	provisioner.blockDelete = false
	if _, err = r.Reconcile(ctx, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(m)}); err != nil {
		t.Fatal(err)
	}
}

type credentialDatabase struct {
	sync.Mutex
	password    string
	blockDelete bool
}

func (d *credentialDatabase) Ensure(_ context.Context, uid, password string) (database.Allocation, error) {
	d.Lock()
	defer d.Unlock()
	if d.password != "" && d.password != password {
		return database.Allocation{}, errors.New("competing reconcilers used different passwords")
	}
	d.password = password
	return database.Names(uid), nil
}
func (d *credentialDatabase) Delete(context.Context, string) error {
	if d.blockDelete {
		return errors.New("database deletion blocked")
	}
	return nil
}
