package controller

import (
	"context"
	"errors"
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/catalog"
	"github.com/AgentToolkit/altk-evolve-operator/internal/database"
	"github.com/AgentToolkit/altk-evolve-operator/internal/render"
	apps "k8s.io/api/apps/v1"
	autoscaling "k8s.io/api/autoscaling/v2"
	coord "k8s.io/api/coordination/v1"
	core "k8s.io/api/core/v1"
	policy "k8s.io/api/policy/v1"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"os"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/yaml"
	"strconv"
	"testing"
)

func fixture(t *testing.T) *v1.EvolveMemory {
	t.Helper()
	b, e := os.ReadFile("../../config/samples/evolvememory.yaml")
	if e != nil {
		t.Fatal(e)
	}
	m := &v1.EvolveMemory{}
	if e = yaml.Unmarshal(b, m); e != nil {
		t.Fatal(e)
	}
	m.UID = "test-owner"
	m.Generation = 7
	return m
}
func fakeClient(t *testing.T, objects ...client.Object) client.Client {
	s := runtime.NewScheme()
	_ = v1.AddToScheme(s)
	_ = core.AddToScheme(s)
	_ = coord.AddToScheme(s)
	_ = apps.AddToScheme(s)
	_ = autoscaling.AddToScheme(s)
	_ = policy.AddToScheme(s)
	return fake.NewClientBuilder().WithScheme(s).WithStatusSubresource(&v1.EvolveMemory{}, &apps.Deployment{}).WithObjects(objects...).Build()
}
func TestUnsupportedNeverProvisions(t *testing.T) {
	m := fixture(t)
	c := fakeClient(t, m)
	r := Reconciler{Client: c, Releases: catalog.Released}
	ctx := context.Background()
	if _, e := r.Reconcile(ctx, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(m)}); e != nil {
		t.Fatal(e)
	}
	_ = c.Get(ctx, client.ObjectKeyFromObject(m), m)
	if meta.IsStatusConditionTrue(m.Status.Conditions, "Ready") || meta.FindStatusCondition(m.Status.Conditions, "Accepted").Reason != "UnsupportedRuntimeVersion" || m.Status.ObservedGeneration != 7 {
		t.Fatalf("wrong status: %+v", m.Status)
	}
	var leases coord.LeaseList
	_ = c.List(ctx, &leases)
	if len(leases.Items) != 0 {
		t.Fatal("unsupported version allocated namespace")
	}
}

func TestAdministratorImageDoesNotRequireCatalog(t *testing.T) {
	m := fixture(t)
	m.Spec.Runtime.Image = "ghcr.io/example/custom-evolve:test"
	c := fakeClient(t, m)
	r := Reconciler{Client: c}
	ctx := context.Background()
	for range 2 {
		if _, e := r.Reconcile(ctx, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(m)}); e != nil {
			t.Fatal(e)
		}
	}
	if e := c.Get(ctx, client.ObjectKeyFromObject(m), m); e != nil {
		t.Fatal(e)
	}
	if !meta.IsStatusConditionTrue(m.Status.Conditions, "Accepted") {
		t.Fatal("administrator-selected image rejected without catalog")
	}
	if meta.IsStatusConditionTrue(m.Status.Conditions, "Ready") {
		t.Fatal("image selection alone implies readiness")
	}
}
func TestAllocationAtomicCreate(t *testing.T) {
	ctx := context.Background()
	a := fixture(t)
	b := a.DeepCopy()
	b.Name = "other"
	b.UID = "other-owner"
	r := Reconciler{Client: fakeClient(t)}
	win, e := r.claim(ctx, a)
	if e != nil || !win {
		t.Fatal(e)
	}
	win, e = r.claim(ctx, b)
	if e != nil || !win {
		t.Fatal("independent resource could not allocate")
	}
	c := a.DeepCopy()
	c.UID = "replacement-owner"
	win, e = r.claim(ctx, c)
	if e != nil || win {
		t.Fatal("replacement resource adopted old allocation")
	}
	win, e = r.claim(ctx, a)
	if e != nil || !win {
		t.Fatal("owner cannot reconcile")
	}
}
func TestAbsentPodDoesNotProveFencing(t *testing.T) {
	ctx := context.Background()
	m := fixture(t)
	m.Finalizers = []string{Finalizer}
	now := metav1.Now()
	m.DeletionTimestamp = &now
	c := fakeClient(t, m)
	r := Reconciler{Client: c}
	if _, e := r.Reconcile(ctx, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(m)}); e != nil {
		t.Fatal(e)
	}
	if e := c.Get(ctx, client.ObjectKeyFromObject(m), m); e != nil {
		t.Fatal("finalizer released without proof", e)
	}
	if meta.FindStatusCondition(m.Status.Conditions, "Ready").Reason != "DeletionBlocked" {
		t.Fatal("missing blocked condition")
	}
}

func TestStaleReconcileCannotRemoveNewerCompute(t *testing.T) {
	ctx := context.Background()
	old := fixture(t)
	current := old.DeepCopy()
	current.Generation++
	hpa := &autoscaling.HorizontalPodAutoscaler{ObjectMeta: render.Meta(current, "-runtime")}
	cm := &core.ConfigMap{ObjectMeta: render.Meta(current, "-config")}
	c := fakeClient(t, old, hpa, cm)
	r := Reconciler{Client: c}
	if _, e := r.shutdown(ctx, old, old.DeepCopy(), false); !errors.Is(e, database.ErrStale) {
		t.Fatal("stale stop accepted", e)
	}
	if e := c.Get(ctx, client.ObjectKeyFromObject(hpa), hpa); e != nil {
		t.Fatal("stale stop removed HPA", e)
	}
	stale := cm.DeepCopy()
	stale.Annotations[render.GenerationAnnotation] = strconv.FormatInt(old.Generation, 10)
	if e := r.applyChild(ctx, old, stale); !errors.Is(e, database.ErrStale) {
		t.Fatal("stale reconcile overwrote newer resource", e)
	}
}

func TestOptionalTrustBundleIsWatched(t *testing.T) {
	m := &v1.EvolveMemory{}
	m.Spec.Auth.CABundleSecretRef = &v1.EvolveMemorySpecModelCredentialsSecretRef{Name: "issuer-ca"}
	names := secretNames(m)
	if len(names) != 4 || names[3] != "issuer-ca" {
		t.Fatal("trust bundle changes must enqueue reconciliation")
	}
}
