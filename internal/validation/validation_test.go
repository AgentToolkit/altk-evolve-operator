package validation

import (
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"os"
	"sigs.k8s.io/yaml"
	"testing"
)

func TestControllerOnlyValidation(t *testing.T) {
	b, e := os.ReadFile("../../config/samples/evolvememory.yaml")
	if e != nil {
		t.Fatal(e)
	}
	m := &v1.EvolveMemory{}
	_ = yaml.Unmarshal(b, m)
	if e = Spec(m.Spec); e != nil {
		t.Fatal(e)
	}
	for _, u := range []string{"https://user:password@example.com", "http://example.com", "https://127.0.0.1", "https://169.254.169.254", "https://localhost", "https://example.com?secret=value"} {
		s := m.DeepCopy().Spec
		s.Model.BaseURL = u
		if Spec(s) == nil {
			t.Fatalf("unsafe URL accepted: %s", u)
		}
	}
	for _, cidr := range []string{"192.0.2.1/999", "::/0", "0.0.0.0/0"} {
		s := m.DeepCopy().Spec
		s.Network.EgressCIDRs = []string{cidr}
		if Spec(s) == nil {
			t.Fatalf("unsafe CIDR accepted: %s", cidr)
		}
	}
	s := m.DeepCopy().Spec
	s.Resources.Requests.Memory = "8Gi"
	if Spec(s) == nil {
		t.Fatal("request above limit accepted")
	}
	s.Resources = nil
	if Spec(s) != nil {
		t.Fatal("omitted resources rejected")
	}
}

func TestLearningBoundsAndMode(t *testing.T) {
	i := func(v int32) *int32 { return &v }
	valid := &v1.EvolveMemorySpecLearning{Enabled: true, AllowedProfiles: []string{"facts"}}
	if err := learningSettings(valid); err != nil {
		t.Fatal(err)
	}
	cases := map[string]func(*v1.EvolveMemorySpecLearning){
		"no profiles":        func(l *v1.EvolveMemorySpecLearning) { l.AllowedProfiles = nil },
		"blank profile":      func(l *v1.EvolveMemorySpecLearning) { l.AllowedProfiles = []string{" "} },
		"duplicate profiles": func(l *v1.EvolveMemorySpecLearning) { l.AllowedProfiles = []string{"facts", "facts"} },
		"too many profiles":  func(l *v1.EvolveMemorySpecLearning) { l.AllowedProfiles = make([]string, 65) },
		"managed enabled":    func(l *v1.EvolveMemorySpecLearning) { l.HistoryMode = "managed" },
		"unknown history":    func(l *v1.EvolveMemorySpecLearning) { l.HistoryMode = "other" },
		"blank app":          func(l *v1.EvolveMemorySpecLearning) { l.ApplicationID = " " },
		"short ttl":          func(l *v1.EvolveMemorySpecLearning) { l.InputTTLSeconds = i(59) },
		"long ttl":           func(l *v1.EvolveMemorySpecLearning) { l.InputTTLSeconds = i(604801) },
		"zero attempts":      func(l *v1.EvolveMemorySpecLearning) { l.MaxAttempts = i(0) },
		"too many attempts":  func(l *v1.EvolveMemorySpecLearning) { l.MaxAttempts = i(11) },
		"short lease":        func(l *v1.EvolveMemorySpecLearning) { l.LeaseSeconds = i(9) },
		"long lease":         func(l *v1.EvolveMemorySpecLearning) { l.LeaseSeconds = i(601) },
		"small input":        func(l *v1.EvolveMemorySpecLearning) { l.MaxInputBytes = i(16383) },
		"large input":        func(l *v1.EvolveMemorySpecLearning) { l.MaxInputBytes = i(4194305) },
	}
	for name, change := range cases {
		t.Run(name, func(t *testing.T) {
			l := valid.DeepCopy()
			change(l)
			if learningSettings(l) == nil {
				t.Fatal("invalid learning setting accepted")
			}
		})
	}
	if err := learningSettings(&v1.EvolveMemorySpecLearning{HistoryMode: "managed"}); err != nil {
		t.Fatal("disabled managed configuration rejected:", err)
	}
}
