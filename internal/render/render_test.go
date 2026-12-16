package render

import (
	"encoding/json"
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/catalog"
	apps "k8s.io/api/apps/v1"
	autoscaling "k8s.io/api/autoscaling/v2"
	core "k8s.io/api/core/v1"
	netv1 "k8s.io/api/networking/v1"
	policy "k8s.io/api/policy/v1"
	"k8s.io/utils/ptr"
	"os"
	"sigs.k8s.io/yaml"
	"testing"
)

func TestSecurityAndRetention(t *testing.T) {
	b, e := os.ReadFile("../../config/samples/evolvememory.yaml")
	if e != nil {
		t.Fatal(e)
	}
	m := &v1.EvolveMemory{}
	if e = yaml.Unmarshal(b, m); e != nil {
		t.Fatal(e)
	}
	m.UID = "owner"
	objects := Objects(m, catalog.Release{Image: "test-only"}, "revision", nil, nil)
	for _, o := range objects {
		switch x := o.(type) {
		case *apps.Deployment:
			pod := x.Spec.Template.Spec
			if *pod.AutomountServiceAccountToken || !*pod.SecurityContext.RunAsNonRoot || !*pod.Containers[0].SecurityContext.ReadOnlyRootFilesystem {
				t.Fatal("unsafe pod")
			}
			if x.Spec.Replicas != nil {
				t.Fatal("SSA renderer must not own HPA replicas")
			}
			if len(pod.TopologySpreadConstraints) != 1 || pod.TopologySpreadConstraints[0].WhenUnsatisfiable != core.ScheduleAnyway {
				t.Fatal("capacity-aware spreading missing")
			}
			if x.Spec.Strategy.RollingUpdate.MaxUnavailable.IntVal != 0 || x.Spec.Strategy.RollingUpdate.MaxSurge.IntVal != 1 {
				t.Fatal("unsafe rollout capacity")
			}
			if pod.SecurityContext.RunAsUser != nil || pod.SecurityContext.FSGroup != nil {
				t.Fatal("fixed UID/group prevents assigned OpenShift identities")
			}
			for _, volume := range pod.Volumes {
				if volume.PersistentVolumeClaim != nil {
					t.Fatal("runtime still depends on local persistent storage")
				}
				if volume.Secret != nil && volume.Secret.SecretName == m.Spec.Storage.Postgres.ProvisioningSecretRef.Name {
					t.Fatal("provisioner credentials leaked into pod")
				}
			}
			if pod.Containers[0].StartupProbe.HTTPGet.Path != "/readyz" || pod.Containers[0].ReadinessProbe.HTTPGet.Scheme != core.URISchemeHTTPS {
				t.Fatal("runtime probe contract mismatch")
			}
		case *autoscaling.HorizontalPodAutoscaler:
			if *x.Spec.MinReplicas != 2 || x.Spec.MaxReplicas != 10 || x.Spec.ScaleTargetRef.Kind != "Deployment" {
				t.Fatal("autoscaling bounds/target mismatch")
			}
		case *policy.PodDisruptionBudget:
			if x.Spec.MaxUnavailable.IntVal != 1 {
				t.Fatal("disruption budget mismatch")
			}
		case *netv1.NetworkPolicy:
			for _, r := range x.Spec.Egress {
				if len(r.To) == 0 {
					t.Fatal("unrestricted egress")
				}
			}
		case *core.ConfigMap:
			if len(x.Data) != 1 {
				t.Fatal("unexpected generated config")
			}
			var config map[string]any
			if e := json.Unmarshal([]byte(x.Data["runtime.json"]), &config); e != nil {
				t.Fatal(e)
			}
			if config["postgres_secret"] != "/run/secrets/postgres/connection.json" || config["namespace"] != m.Spec.NamespaceID || config["spec"] != nil {
				t.Fatal("runtime config contract mismatch")
			}
		}
	}
}

func TestOptionalOutboundTrustBundle(t *testing.T) {
	m := &v1.EvolveMemory{}
	m.Name, m.Namespace, m.UID = "memory", "test", "owner"
	m.Spec.Auth.CABundleSecretRef = &v1.EvolveMemorySpecModelCredentialsSecretRef{Name: "issuer-ca"}
	for _, object := range Objects(m, catalog.Release{Image: "test"}, "revision", nil, nil) {
		deployment, ok := object.(*apps.Deployment)
		if !ok {
			continue
		}
		pod := deployment.Spec.Template.Spec
		foundVolume, foundMount, foundEnv := false, false, false
		for _, volume := range pod.Volumes {
			if volume.Name == "https-ca" {
				foundVolume = volume.Secret != nil && volume.Secret.SecretName == "issuer-ca"
			}
		}
		for _, mount := range pod.Containers[0].VolumeMounts {
			if mount.Name == "https-ca" {
				foundMount = mount.ReadOnly && mount.MountPath == "/run/secrets/https-ca"
			}
		}
		for _, env := range pod.Containers[0].Env {
			if env.Name == "SSL_CERT_FILE" {
				foundEnv = env.Value == "/run/secrets/https-ca/ca.crt"
			}
		}
		if !foundVolume || !foundMount || !foundEnv {
			t.Fatal("optional HTTPS trust bundle is not mounted and configured")
		}
	}
}

func TestLearningConfigurationIsExplicitAndBounded(t *testing.T) {
	m := &v1.EvolveMemory{}
	configFor := func() map[string]any {
		t.Helper()
		for _, object := range Objects(m, catalog.Release{Image: "test"}, "revision", nil, nil) {
			if cm, ok := object.(*core.ConfigMap); ok {
				var config map[string]any
				if err := json.Unmarshal([]byte(cm.Data["runtime.json"]), &config); err != nil {
					t.Fatal(err)
				}
				return config
			}
		}
		t.Fatal("missing runtime config")
		return nil
	}
	legacy := configFor()
	for _, key := range []string{"learning", "application_id", "history_mode"} {
		if _, exists := legacy[key]; exists {
			t.Fatalf("omitted feature added legacy-incompatible key %s", key)
		}
	}
	m.Spec.Learning = &v1.EvolveMemorySpecLearning{}
	config := configFor()
	learning := config["learning"].(map[string]any)
	if config["application_id"] != "defaultapplication" || config["history_mode"] != "external" || learning["enabled"] != false {
		t.Fatalf("default opt-in configuration incorrect: %v", config)
	}
	if learning["input_ttl_seconds"] != float64(86400) || learning["lease_seconds"] != float64(60) || learning["max_attempts"] != float64(3) || learning["max_input_bytes"] != float64(1048576) {
		t.Fatalf("runtime defaults diverged: %v", learning)
	}
	if profiles, ok := learning["allowed_profiles"].([]any); !ok || len(profiles) != 0 {
		t.Fatal("empty allowlist must render [] rather than null")
	}
	ttl, attempts, lease, size := int32(600), int32(5), int32(120), int32(32768)
	m.Spec.Learning = &v1.EvolveMemorySpecLearning{Enabled: true, ApplicationID: "customer-agent", HistoryMode: "external", AllowedProfiles: []string{"facts-v1"}, InputTTLSeconds: &ttl, MaxAttempts: &attempts, LeaseSeconds: &lease, MaxInputBytes: &size}
	config = configFor()
	learning = config["learning"].(map[string]any)
	if config["application_id"] != "customer-agent" || learning["enabled"] != true || learning["input_ttl_seconds"] != float64(ttl) || learning["lease_seconds"] != float64(lease) || learning["max_attempts"] != float64(attempts) || learning["max_input_bytes"] != float64(size) || learning["allowed_profiles"].([]any)[0] != "facts-v1" {
		t.Fatal("explicit settings lost during rendering")
	}
}

func TestLocalAuthAndSourceSecretRendering(t *testing.T) {
	data, _ := os.ReadFile("../../config/samples/evolvememory.yaml")
	m := &v1.EvolveMemory{}
	_ = yaml.Unmarshal(data, m)
	m.Spec.Auth = v1.EvolveMemorySpecAuth{Mode: "Local", LocalUserID: "local-owner"}
	m.Spec.SourcesSecretRef = &v1.EvolveMemorySpecModelCredentialsSecretRef{Name: "source-credentials"}
	objects := Objects(m, catalog.Release{Image: "test"}, "rev", nil, nil)
	for _, obj := range objects {
		switch value := obj.(type) {
		case *core.ConfigMap:
			var config map[string]any
			_ = json.Unmarshal([]byte(value.Data["runtime.json"]), &config)
			if config["auth_mode"] != "Local" || config["local_user_id"] != "local-owner" || config["issuer"] != nil || config["sources_secret"] != "/run/secrets/sources/sources.json" {
				t.Fatal("local/source configuration incorrect")
			}
		case *apps.Deployment:
			found := false
			for _, volume := range value.Spec.Template.Spec.Volumes {
				if volume.Name == "sources" && volume.Secret.SecretName == "source-credentials" {
					found = true
				}
			}
			if !found {
				t.Fatal("source secret not mounted")
			}
		}
	}
}

func TestSemanticProtectionPreservesIdentifierFilters(t *testing.T) {
	for _, semantic := range []*bool{nil, ptr.To(true), ptr.To(false)} {
		data, _ := os.ReadFile("../../config/samples/evolvememory.yaml")
		m := &v1.EvolveMemory{}
		if err := yaml.Unmarshal(data, m); err != nil {
			t.Fatal(err)
		}
		m.Spec.Redaction = true
		m.Spec.SemanticRedaction = semantic
		found := false
		for _, obj := range Objects(m, catalog.Release{Image: "test"}, "rev", nil, nil) {
			if cm, ok := obj.(*core.ConfigMap); ok {
				var config map[string]any
				if err := json.Unmarshal([]byte(cm.Data["runtime.json"]), &config); err != nil {
					t.Fatal(err)
				}
				if config["redaction"] != true || config["semantic_redaction"] != ptr.Deref(semantic, true) {
					t.Fatal("protection settings lost during rendering")
				}
				found = true
			}
		}
		if !found {
			t.Fatal("missing runtime settings")
		}
	}
}
