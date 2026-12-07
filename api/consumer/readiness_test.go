package consumer

import (
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"os"
	"sigs.k8s.io/yaml"
	"testing"
	"time"
)

func TestRejectStaleCopiedStatus(t *testing.T) {
	b, e := os.ReadFile("../../docs/handoff/examples/status.yaml")
	if e != nil {
		t.Fatal(e)
	}
	m := &v1.EvolveMemory{}
	_ = yaml.Unmarshal(b, m)
	m.Spec.Runtime.Version = "0.1.0"
	now, _ := time.Parse(time.RFC3339, m.Status.LastReconciledTime)
	if !Ready(m, now, time.Minute) {
		t.Fatal("valid example rejected")
	}
	if Ready(m, now.Add(2*time.Minute), time.Minute) {
		t.Fatal("stale status accepted")
	}
	m.Generation++
	if Ready(m, now, time.Minute) {
		t.Fatal("old generation accepted")
	}
	m.Generation--
	m.Status.DesiredRevision = "rotated-secret"
	if Ready(m, now, time.Minute) {
		t.Fatal("unapplied secret revision accepted")
	}
}
