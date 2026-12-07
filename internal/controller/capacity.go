package controller

import (
	"context"
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/render"
	apps "k8s.io/api/apps/v1"
	autoscaling "k8s.io/api/autoscaling/v2"
	core "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

func podReady(p core.Pod) bool {
	if !p.DeletionTimestamp.IsZero() {
		return false
	}
	for _, c := range p.Status.Conditions {
		if c.Type == core.PodReady {
			return c.Status == core.ConditionTrue
		}
	}
	return false
}

// Every active replica must acknowledge the desired revision. One healthy pod
// behind a Service is not evidence that the entire rollout is complete.
func (r *Reconciler) replicasVerified(ctx context.Context, m *v1.EvolveMemory, e Evidence, image string, expected int32) bool {
	if len(e.ReplicaUIDs) != int(expected) {
		return false
	}
	acknowledged := map[types.UID]bool{}
	for _, uid := range e.ReplicaUIDs {
		if uid == "" || acknowledged[uid] {
			return false
		}
		acknowledged[uid] = true
	}
	deployment := &apps.Deployment{}
	if err := r.Get(ctx, types.NamespacedName{Namespace: m.Namespace, Name: m.Name + "-runtime"}, deployment); err != nil || !metav1.IsControlledBy(deployment, m) {
		return false
	}
	pods := &core.PodList{}
	if err := r.List(ctx, pods, client.InNamespace(m.Namespace), client.MatchingLabels{render.UIDLabel: string(m.UID)}); err != nil || len(pods.Items) != int(expected) {
		return false
	}
	for _, pod := range pods.Items {
		if !acknowledged[pod.UID] || !podReady(pod) || pod.Annotations["evolve.agenttoolkit.github.io/revision"] != m.Status.DesiredRevision || len(pod.Spec.Containers) != 1 || pod.Spec.Containers[0].Image != image {
			return false
		}
		owner := metav1.GetControllerOf(&pod)
		if owner == nil || owner.Kind != "ReplicaSet" {
			return false
		}
		rs := &apps.ReplicaSet{}
		if err := r.Get(ctx, types.NamespacedName{Namespace: m.Namespace, Name: owner.Name}, rs); err != nil || rs.UID != owner.UID || !metav1.IsControlledBy(rs, deployment) {
			return false
		}
	}
	return true
}

func (r *Reconciler) capacityConditions(ctx context.Context, m *v1.EvolveMemory) {
	hpa := &autoscaling.HorizontalPodAutoscaler{}
	active, able := false, false
	if r.Get(ctx, types.NamespacedName{Namespace: m.Namespace, Name: m.Name + "-runtime"}, hpa) == nil && hpa.Status.ObservedGeneration != nil && *hpa.Status.ObservedGeneration >= hpa.Generation {
		for _, c := range hpa.Status.Conditions {
			if c.Type == autoscaling.ScalingActive {
				active = c.Status == core.ConditionTrue
			}
			if c.Type == autoscaling.AbleToScale {
				able = c.Status == core.ConditionTrue
			}
		}
	}
	condition(m, "AutoscalingReady", active && able, "MetricsUnavailable", "Autoscaling has not confirmed usable metrics and scale access; minimum replicas remain configured.")
	if active && able {
		condition(m, "AutoscalingReady", true, "Available", "Autoscaling metrics and scale access are available.")
	}
	pods := &core.PodList{}
	nodes := map[string]bool{}
	if r.List(ctx, pods, client.InNamespace(m.Namespace), client.MatchingLabels{render.UIDLabel: string(m.UID)}) == nil {
		for _, pod := range pods.Items {
			if podReady(pod) && pod.Spec.NodeName != "" {
				nodes[pod.Spec.NodeName] = true
			}
		}
	}
	redundant := len(nodes) >= 2
	condition(m, "RedundancyReady", redundant, "InsufficientNodeSpread", "Ready replicas are not yet distributed across at least two nodes.")
	if redundant {
		condition(m, "RedundancyReady", true, "Available", "Ready replicas span at least two nodes.")
	}
	condition(m, "Degraded", !(active && able && redundant), "CapacityLimited", "Autoscaling or node redundancy is limited; inspect capacity conditions.")
	if active && able && redundant {
		condition(m, "Degraded", false, "Healthy", "Autoscaling and node redundancy are available.")
	}
}
