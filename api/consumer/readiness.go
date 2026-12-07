// Package consumer implements the public status predicate without private dependencies.
package consumer

import (
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"time"
)

// Ready requires local freshness; a transport must additionally verify its own
// last contact. Never accept copied status using observedGeneration alone.
func Ready(m *v1.EvolveMemory, now time.Time, maxAge time.Duration) bool {
	if m.DeletionTimestamp != nil || m.Spec.Lifecycle.DesiredState == "Stopped" || m.Status.ObservedGeneration != m.Generation || m.Status.DesiredRevision == "" || m.Status.DesiredRevision != m.Status.AppliedRevision || m.Status.Runtime.Version != m.Spec.Runtime.Version {
		return false
	}
	stamp, e := time.Parse(time.RFC3339, m.Status.LastReconciledTime)
	if e != nil || stamp.After(now) || now.Sub(stamp) > maxAge {
		return false
	}
	for _, typ := range []string{"Accepted", "DependenciesReady", "StorageReady", "RuntimeReady", "Ready"} {
		c := meta.FindStatusCondition(m.Status.Conditions, typ)
		if c == nil || c.Status != metav1.ConditionTrue || c.ObservedGeneration != m.Generation {
			return false
		}
	}
	return true
}

// Stopped is the alternative convergence predicate for retained, stopped data.
// The producer may set it only after proving writer shutdown/fencing.
func Stopped(m *v1.EvolveMemory, now time.Time, maxAge time.Duration) bool {
	if m.DeletionTimestamp != nil || m.Spec.Lifecycle.DesiredState != "Stopped" || m.Status.ObservedGeneration != m.Generation {
		return false
	}
	stamp, e := time.Parse(time.RFC3339, m.Status.LastReconciledTime)
	if e != nil || stamp.After(now) || now.Sub(stamp) > maxAge {
		return false
	}
	stopped := meta.FindStatusCondition(m.Status.Conditions, "Stopped")
	ready := meta.FindStatusCondition(m.Status.Conditions, "Ready")
	return stopped != nil && stopped.Status == metav1.ConditionTrue && stopped.ObservedGeneration == m.Generation && ready != nil && ready.Status == metav1.ConditionFalse && ready.ObservedGeneration == m.Generation && ready.Reason == "Stopped"
}
