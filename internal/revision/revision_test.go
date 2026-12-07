package revision

import (
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/catalog"
	core "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"testing"
)

func TestSecretVersionsNotValues(t *testing.T) {
	s := v1.EvolveMemorySpec{}
	r := catalog.Release{}
	secrets := []core.Secret{{ObjectMeta: metav1.ObjectMeta{Name: "db", UID: "uid", ResourceVersion: "1"}, Data: map[string][]byte{"password": []byte("low-entropy")}}}
	a := Desired(s, r, secrets)
	secrets[0].Data["password"] = []byte("different")
	if Desired(s, r, secrets) != a {
		t.Fatal("secret data entered revision")
	}
	secrets[0].ResourceVersion = "2"
	if Desired(s, r, secrets) == a {
		t.Fatal("rotation did not change revision")
	}
	if Desired(s, r, secrets) != Desired(s, r, secrets) {
		t.Fatal("revision unstable")
	}
}
func TestSetOrdering(t *testing.T) {
	s := v1.EvolveMemorySpec{}
	s.Auth.Audiences = []string{"a", "b"}
	a := Desired(s, catalog.Release{}, nil)
	s.Auth.Audiences = []string{"b", "a"}
	if Desired(s, catalog.Release{}, nil) != a {
		t.Fatal("set order changes revision")
	}
}

func TestLearningProfileSetRevisionAndDeepCopy(t *testing.T) {
	spec := v1.EvolveMemorySpec{Learning: &v1.EvolveMemorySpecLearning{Enabled: true, AllowedProfiles: []string{"z", "a"}}}
	first := Desired(spec, catalog.Release{}, nil)
	if spec.Learning.AllowedProfiles[0] != "z" {
		t.Fatal("revision hashing mutated caller")
	}
	clone := spec.DeepCopy()
	clone.Learning.AllowedProfiles = []string{"a", "z"}
	if Desired(*clone, catalog.Release{}, nil) != first {
		t.Fatal("profile set ordering rolled the runtime")
	}
	clone.Learning.AllowedProfiles[0] = "different"
	if spec.Learning.AllowedProfiles[0] != "z" || Desired(*clone, catalog.Release{}, nil) == first {
		t.Fatal("profile change not isolated or missing revision")
	}
	clone = spec.DeepCopy()
	clone.Learning.Enabled = false
	if Desired(*clone, catalog.Release{}, nil) == first {
		t.Fatal("disabling learning did not roll runtime")
	}
}
