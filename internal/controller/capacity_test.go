package controller

import (
	"context"
	"github.com/AgentToolkit/altk-evolve-operator/internal/render"
	apps "k8s.io/api/apps/v1"
	core "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"testing"
)

func TestEveryReplicaMustAcknowledgeRevision(t *testing.T) {
	m := fixture(t)
	m.Status.DesiredRevision = "revision"
	deployment := &apps.Deployment{ObjectMeta: render.Meta(m, "-runtime")}
	deployment.UID = "deployment"
	rs := &apps.ReplicaSet{ObjectMeta: metav1.ObjectMeta{Name: "runtime-rs", Namespace: m.Namespace, UID: "rs",
		OwnerReferences: []metav1.OwnerReference{*metav1.NewControllerRef(deployment, schema.GroupVersionKind{Group: "apps", Version: "v1", Kind: "Deployment"})}}}
	pod := func(name string) *core.Pod {
		return &core.Pod{ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: m.Namespace, UID: types.UID(name),
			Labels: map[string]string{render.UIDLabel: string(m.UID)}, Annotations: map[string]string{"evolve.agenttoolkit.github.io/revision": "revision"},
			OwnerReferences: []metav1.OwnerReference{*metav1.NewControllerRef(rs, schema.GroupVersionKind{Group: "apps", Version: "v1", Kind: "ReplicaSet"})}},
			Spec: core.PodSpec{Containers: []core.Container{{Name: "runtime", Image: "runtime:test"}}}, Status: core.PodStatus{Conditions: []core.PodCondition{{Type: core.PodReady, Status: core.ConditionTrue}}}}
	}
	first, second := pod("first"), pod("second")
	c := fakeClient(t, m, deployment, rs, first, second)
	r := Reconciler{Client: c}
	ctx := context.Background()
	for _, uids := range [][]types.UID{{"first"}, {"first", "first"}, {"first", "unknown"}} {
		if r.replicasVerified(ctx, m, Evidence{ReplicaUIDs: uids}, "runtime:test", 2) {
			t.Fatal("incomplete/duplicate acknowledgement accepted")
		}
	}
	evidence := Evidence{ReplicaUIDs: []types.UID{"first", "second"}}
	if !r.replicasVerified(ctx, m, evidence, "runtime:test", 2) {
		t.Fatal("complete owned rollout rejected")
	}
	second.Annotations["evolve.agenttoolkit.github.io/revision"] = "old"
	if e := c.Update(ctx, second); e != nil {
		t.Fatal(e)
	}
	if r.replicasVerified(ctx, m, evidence, "runtime:test", 2) {
		t.Fatal("old replica passed rollout verification")
	}
}
