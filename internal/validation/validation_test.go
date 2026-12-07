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
