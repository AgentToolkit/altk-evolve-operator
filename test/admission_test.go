package test

import (
	"context"
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	core "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"os"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/envtest"
	"sigs.k8s.io/yaml"
	"testing"
)

func TestAdmission(t *testing.T) {
	if os.Getenv("KUBEBUILDER_ASSETS") == "" {
		t.Skip("set KUBEBUILDER_ASSETS; make envtest downloads isolated API-server binaries")
	}
	e := &envtest.Environment{CRDDirectoryPaths: []string{"../config/crd/bases"}, ErrorIfCRDPathMissing: true}
	cfg, err := e.Start()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := e.Stop(); err != nil {
			t.Error(err)
		}
	})
	scheme := runtime.NewScheme()
	_ = core.AddToScheme(scheme)
	_ = v1.AddToScheme(scheme)
	c, err := client.New(cfg, client.Options{Scheme: scheme})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	ns := &core.Namespace{ObjectMeta: metav1.ObjectMeta{Name: "admission-test"}}
	if err = c.Create(ctx, ns); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile("../config/samples/evolvememory.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var original v1.EvolveMemory
	if err = yaml.Unmarshal(data, &original); err != nil {
		t.Fatal(err)
	}
	original.Namespace = ns.Name
	original.Spec.Runtime.MinReplicas = 0
	original.Spec.Runtime.MaxReplicas = 0
	original.Spec.Runtime.Concurrency = 0
	original.Spec.Lifecycle.DesiredState = ""
	original.Spec.Lifecycle.DataDeletionPolicy = ""
	if err = c.Create(ctx, &original); err != nil {
		t.Fatal(err)
	}
	if original.Spec.Runtime.MinReplicas != 2 || original.Spec.Runtime.MaxReplicas != 10 || original.Spec.Runtime.Concurrency != 4 || original.Spec.Lifecycle.DesiredState != "Running" || original.Spec.Lifecycle.DataDeletionPolicy != "Delete" {
		t.Fatal("replicas default missing")
	}
	t.Run("immutable-binding", func(t *testing.T) {
		m := original.DeepCopy()
		m.Spec.Storage.BindingID = "12345678-1234-1234-1234-123456789abc"
		if err = c.Update(ctx, m); err == nil {
			t.Fatal("binding change admitted")
		}
	})
	t.Run("autoscaling-bounds", func(t *testing.T) {
		m := original.DeepCopy()
		m.Spec.Runtime.MinReplicas = 5
		m.Spec.Runtime.MaxReplicas = 4
		if err = c.Update(ctx, m); err == nil {
			t.Fatal("inverted autoscaling bounds admitted")
		}
	})
	t.Run("immutable-provisioner", func(t *testing.T) {
		m := original.DeepCopy()
		m.Spec.Storage.Postgres.ProvisioningSecretRef.Name = "different"
		if err = c.Update(ctx, m); err == nil {
			t.Fatal("provisioning target reference changed")
		}
	})
	t.Run("retain-policy-rejected", func(t *testing.T) {
		m := original.DeepCopy()
		m.Spec.Lifecycle.DataDeletionPolicy = "Retain"
		if err = c.Update(ctx, m); err == nil {
			t.Fatal("superseded retain policy admitted")
		}
	})
	t.Run("immutable-issuer", func(t *testing.T) {
		m := original.DeepCopy()
		m.Spec.Auth.IssuerURL = "https://other.example.com"
		if err = c.Update(ctx, m); err == nil {
			t.Fatal("issuer change admitted")
		}
	})
	t.Run("universal-egress", func(t *testing.T) {
		m := original.DeepCopy()
		m.Spec.Network.EgressCIDRs = []string{"0.0.0.0/0"}
		if err = c.Update(ctx, m); err == nil {
			t.Fatal("universal egress admitted")
		}
	})
	t.Run("empty-audience", func(t *testing.T) {
		m := original.DeepCopy()
		m.Name = "bad-audience"
		m.ResourceVersion = ""
		m.UID = ""
		m.Spec.Auth.Audiences = []string{""}
		if err = c.Create(ctx, m); err == nil {
			t.Fatal("empty audience admitted")
		}
	})
	t.Run("local-auth-mode", func(t *testing.T) {
		m := original.DeepCopy()
		m.Name = "local-mode"
		m.ResourceVersion = ""
		m.UID = ""
		m.Spec.Auth = v1.EvolveMemorySpecAuth{Mode:"Local", LocalUserID:"local-owner"}
		if err := c.Create(ctx,m); err != nil { t.Fatal(err) }
		bad := m.DeepCopy(); bad.Spec.Auth.LocalUserID = "other"
		if err := c.Update(ctx,bad); err == nil { t.Fatal("local identity mutation admitted") }
		bad = m.DeepCopy(); bad.Name = "mixed-auth"; bad.ResourceVersion = ""; bad.UID = ""; bad.Spec.Auth.IssuerURL = "https://issuer.example"
		if err := c.Create(ctx,bad); err == nil { t.Fatal("mixed authentication accepted") }
	})
	t.Run("learning-defaults-and-transitions", func(t *testing.T) {
		m := original.DeepCopy()
		m.Name = "learning"
		m.ResourceVersion = ""
		m.UID = ""
		m.Spec.Learning = &v1.EvolveMemorySpecLearning{}
		if err := c.Create(ctx, m); err != nil {
			t.Fatal(err)
		}
		l := m.Spec.Learning
		if l.Enabled || l.ApplicationID != "defaultapplication" || l.HistoryMode != "external" || l.InputTTLSeconds == nil || *l.InputTTLSeconds != 86400 || l.LeaseSeconds == nil || *l.LeaseSeconds != 60 || l.MaxAttempts == nil || *l.MaxAttempts != 3 || l.MaxInputBytes == nil || *l.MaxInputBytes != 1048576 {
			t.Fatalf("learning defaults incorrect: %+v", l)
		}
		for name, change := range map[string]func(*v1.EvolveMemory){
			"missing-allowlist": func(v *v1.EvolveMemory) { v.Spec.Learning.Enabled = true },
            "source-without-learning": func(v *v1.EvolveMemory) { v.Spec.SourcesSecretRef = &v1.EvolveMemorySpecModelCredentialsSecretRef{Name:"sources"} },
			"identity-change":           func(v *v1.EvolveMemory) { v.Spec.Learning.ApplicationID = "otherapplication" },
			"remove-settings":           func(v *v1.EvolveMemory) { v.Spec.Learning = nil },
			"lease-above-runtime-bound": func(v *v1.EvolveMemory) { value := int32(601); v.Spec.Learning.LeaseSeconds = &value },
			"duplicate-profile":         func(v *v1.EvolveMemory) { v.Spec.Learning.AllowedProfiles = []string{"facts", "facts"} },
			"blank-profile":             func(v *v1.EvolveMemory) { v.Spec.Learning.AllowedProfiles = []string{" "} },
		} {
			t.Run(name, func(t *testing.T) {
				bad := m.DeepCopy()
				change(bad)
				if err := c.Update(ctx, bad); err == nil {
					t.Fatal("invalid learning transition admitted")
				}
			})
		}
		m.Spec.Learning.Enabled = true
		m.Spec.Learning.HistoryMode = "managed"
		m.Spec.Learning.AllowedProfiles = []string{"facts"}
		if err := c.Update(ctx, m); err != nil {
			t.Fatal("valid enable failed:", err)
		}
		m.Spec.Learning.Enabled = false
		if err := c.Update(ctx, m); err != nil {
			t.Fatal("disable failed:", err)
		}
	})
	t.Run("status-subresource", func(t *testing.T) {
		m := original.DeepCopy()
		m.Status.AppliedRevision = "forged"
		if err = c.Update(ctx, m); err != nil {
			t.Fatal(err)
		}
		if m.Status.AppliedRevision != "" {
			t.Fatal("spec writer changed status")
		}
	})
}
