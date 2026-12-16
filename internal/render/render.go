package render

import (
	"encoding/json"
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/catalog"
	"github.com/AgentToolkit/altk-evolve-operator/internal/database"
	apps "k8s.io/api/apps/v1"
	autoscaling "k8s.io/api/autoscaling/v2"
	core "k8s.io/api/core/v1"
	netv1 "k8s.io/api/networking/v1"
	policy "k8s.io/api/policy/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sort"
	"strconv"
)

const UIDLabel = "evolve.agenttoolkit.github.io/owner-uid"
const BindingAnnotation = "evolve.agenttoolkit.github.io/binding-id"
const GenerationAnnotation = "evolve.agenttoolkit.github.io/generation"

func Meta(m *v1.EvolveMemory, suffix string) metav1.ObjectMeta {
	return metav1.ObjectMeta{Name: m.Name + suffix, Namespace: m.Namespace, Annotations: map[string]string{GenerationAnnotation: strconv.FormatInt(m.Generation, 10)}, Labels: map[string]string{UIDLabel: string(m.UID)}, OwnerReferences: []metav1.OwnerReference{*metav1.NewControllerRef(m, v1.GroupVersion.WithKind("EvolveMemory"))}}
}

// Objects is pure: credentials are referenced, never serialized into generated configuration.
// DNS and probe-source peers are installation policy, never inferred as universal egress.
func Objects(m *v1.EvolveMemory, r catalog.Release, revision string, dns, probes []netv1.NetworkPolicyPeer) []client.Object {
	labels := map[string]string{UIDLabel: string(m.UID)}
	runtimeConfig := map[string]any{
		"redaction": m.Spec.Redaction, "semantic_redaction": ptr.Deref(m.Spec.SemanticRedaction, true), "namespace": m.Spec.NamespaceID, "instance_id": m.Spec.TenantID, "issuer": m.Spec.Auth.IssuerURL, "audiences": m.Spec.Auth.Audiences,
		"observation":     map[string]string{"revision": revision, "binding_id": m.Spec.Storage.BindingID, "image": r.Image},
		"postgres_secret": "/run/secrets/postgres/connection.json", "embedding_model": "BAAI/bge-small-en-v1.5", "concurrency": m.Spec.Runtime.Concurrency,
	}
	if m.Spec.Auth.Mode == "Local" {
		runtimeConfig["auth_mode"] = "Local"
		runtimeConfig["local_user_id"] = m.Spec.Auth.LocalUserID
		delete(runtimeConfig, "issuer")
		delete(runtimeConfig, "audiences")
	}
	if learning := m.Spec.Learning; learning != nil {
		applicationID, historyMode := learning.ApplicationID, learning.HistoryMode
		if applicationID == "" {
			applicationID = "defaultapplication"
		}
		if historyMode == "" {
			historyMode = "external"
		}
		runtimeConfig["application_id"] = applicationID
		runtimeConfig["history_mode"] = historyMode
		profiles := append([]string{}, learning.AllowedProfiles...)
		sort.Strings(profiles)
		runtimeConfig["learning"] = map[string]any{
			"enabled": learning.Enabled, "allowed_profiles": profiles,
			"input_ttl_seconds": ptr.Deref(learning.InputTTLSeconds, 86400),
			"max_attempts":      ptr.Deref(learning.MaxAttempts, 3),
			"lease_seconds":     ptr.Deref(learning.LeaseSeconds, 60),
			"max_input_bytes":   ptr.Deref(learning.MaxInputBytes, 1048576),
		}
	}
	if m.Spec.SourcesSecretRef != nil {
		runtimeConfig["sources_secret"] = "/run/secrets/sources/sources.json"
	}
	config, _ := json.Marshal(runtimeConfig)
	cm := &core.ConfigMap{ObjectMeta: Meta(m, "-config"), Data: map[string]string{"runtime.json": string(config)}}
	sa := &core.ServiceAccount{ObjectMeta: Meta(m, "-runtime"), AutomountServiceAccountToken: ptr.To(false)}
	service := &core.Service{ObjectMeta: Meta(m, "-api"), Spec: core.ServiceSpec{Type: core.ServiceTypeClusterIP, Selector: labels, Ports: []core.ServicePort{{Name: "https", Port: 443, TargetPort: intstr.FromInt32(8443)}}}}

	volumes := []core.Volume{{Name: "config", VolumeSource: core.VolumeSource{ConfigMap: &core.ConfigMapVolumeSource{LocalObjectReference: core.LocalObjectReference{Name: cm.Name}}}}, {Name: "tmp", VolumeSource: core.VolumeSource{EmptyDir: &core.EmptyDirVolumeSource{SizeLimit: ptr.To(resource.MustParse("128Mi"))}}}}
	mounts := []core.VolumeMount{{Name: "config", MountPath: "/etc/evolve", ReadOnly: true}, {Name: "tmp", MountPath: "/tmp"}}
	runtimeSecret := m.Status.Storage.RuntimeSecretName
	if runtimeSecret == "" {
		runtimeSecret = "evolve-db-" + database.Names(string(m.UID)).Role[3:]
	}
	for _, s := range []struct{ name, ref string }{{"postgres", runtimeSecret}, {"model", m.Spec.Model.CredentialsSecretRef.Name}, {"tls", m.Spec.Service.TlsSecretRef.Name}} {
		volumes = append(volumes, core.Volume{Name: s.name, VolumeSource: core.VolumeSource{Secret: &core.SecretVolumeSource{SecretName: s.ref, DefaultMode: ptr.To[int32](0444)}}})
		mounts = append(mounts, core.VolumeMount{Name: s.name, MountPath: "/run/secrets/" + s.name, ReadOnly: true})
	}
	probe := func(path string) *core.Probe {
		return &core.Probe{ProbeHandler: core.ProbeHandler{HTTPGet: &core.HTTPGetAction{Path: path, Port: intstr.FromInt32(8443), Scheme: core.URISchemeHTTPS}}, PeriodSeconds: 10, TimeoutSeconds: 2, FailureThreshold: 3}
	}
	startup := probe("/readyz")
	startup.FailureThreshold = 60
	resources := core.ResourceRequirements{Requests: core.ResourceList{core.ResourceCPU: resource.MustParse("250m"), core.ResourceMemory: resource.MustParse("1Gi")}, Limits: core.ResourceList{core.ResourceMemory: resource.MustParse("4Gi")}}
	raw, _ := json.Marshal(m.Spec.Resources)
	if m.Spec.Resources != nil {
		// Merge supplied resources over defaults so HPA always has a CPU request.
		_ = json.Unmarshal(raw, &resources)
	}

	deployment := &apps.Deployment{ObjectMeta: Meta(m, "-runtime"), Spec: apps.DeploymentSpec{MinReadySeconds: 10, ProgressDeadlineSeconds: ptr.To[int32](600), Strategy: apps.DeploymentStrategy{Type: apps.RollingUpdateDeploymentStrategyType, RollingUpdate: &apps.RollingUpdateDeployment{MaxSurge: ptr.To(intstr.FromInt32(1)), MaxUnavailable: ptr.To(intstr.FromInt32(0))}}, Selector: &metav1.LabelSelector{MatchLabels: labels}, Template: core.PodTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: labels, Annotations: map[string]string{"evolve.agenttoolkit.github.io/revision": revision}}, Spec: core.PodSpec{TopologySpreadConstraints: []core.TopologySpreadConstraint{{MaxSkew: 1, TopologyKey: "kubernetes.io/hostname", WhenUnsatisfiable: core.ScheduleAnyway, LabelSelector: &metav1.LabelSelector{MatchLabels: labels}}}, ServiceAccountName: sa.Name, AutomountServiceAccountToken: ptr.To(false), TerminationGracePeriodSeconds: ptr.To[int64](120), SecurityContext: &core.PodSecurityContext{RunAsNonRoot: ptr.To(true), SeccompProfile: &core.SeccompProfile{Type: core.SeccompProfileTypeRuntimeDefault}}, Volumes: volumes, Containers: []core.Container{{Name: "runtime", Image: r.Image, Args: []string{"--config=/etc/evolve/runtime.json", "--tls-cert=/run/secrets/tls/tls.crt", "--tls-key=/run/secrets/tls/tls.key"}, Ports: []core.ContainerPort{{Name: "https", ContainerPort: 8443}}, Env: []core.EnvVar{{Name: "EVOLVE_POD_UID", ValueFrom: &core.EnvVarSource{FieldRef: &core.ObjectFieldSelector{FieldPath: "metadata.uid"}}}, {Name: "HOME", Value: "/tmp"}, {Name: "EVOLVE_MODEL_NAME", Value: m.Spec.Model.Name}, {Name: "OPENAI_BASE_URL", Value: m.Spec.Model.BaseURL}, {Name: "OPENAI_API_KEY", ValueFrom: &core.EnvVarSource{SecretKeyRef: &core.SecretKeySelector{LocalObjectReference: core.LocalObjectReference{Name: m.Spec.Model.CredentialsSecretRef.Name}, Key: "apiKey"}}}, {Name: "PGSSLMODE", Value: "verify-full"}, {Name: "PGSSLROOTCERT", Value: "/run/secrets/postgres/ca.crt"}}, VolumeMounts: mounts, Resources: resources, SecurityContext: &core.SecurityContext{AllowPrivilegeEscalation: ptr.To(false), ReadOnlyRootFilesystem: ptr.To(true), Capabilities: &core.Capabilities{Drop: []core.Capability{"ALL"}}}, LivenessProbe: probe("/livez"), ReadinessProbe: probe("/readyz"), StartupProbe: startup}}}}}}
	if m.Spec.SourcesSecretRef != nil {
		pod := &deployment.Spec.Template.Spec
		pod.Volumes = append(pod.Volumes, core.Volume{Name: "sources", VolumeSource: core.VolumeSource{Secret: &core.SecretVolumeSource{SecretName: m.Spec.SourcesSecretRef.Name}}})
		pod.Containers[0].VolumeMounts = append(pod.Containers[0].VolumeMounts, core.VolumeMount{Name: "sources", MountPath: "/run/secrets/sources", ReadOnly: true})
	}
	if m.Spec.Auth.CABundleSecretRef != nil {
		pod := &deployment.Spec.Template.Spec
		pod.Volumes = append(pod.Volumes, core.Volume{Name: "https-ca", VolumeSource: core.VolumeSource{Secret: &core.SecretVolumeSource{SecretName: m.Spec.Auth.CABundleSecretRef.Name}}})
		pod.Containers[0].VolumeMounts = append(pod.Containers[0].VolumeMounts, core.VolumeMount{Name: "https-ca", MountPath: "/run/secrets/https-ca", ReadOnly: true})
		pod.Containers[0].Env = append(pod.Containers[0].Env, core.EnvVar{Name: "SSL_CERT_FILE", Value: "/run/secrets/https-ca/ca.crt"})
	}
	hpa := &autoscaling.HorizontalPodAutoscaler{ObjectMeta: Meta(m, "-runtime"), Spec: autoscaling.HorizontalPodAutoscalerSpec{
		ScaleTargetRef: autoscaling.CrossVersionObjectReference{APIVersion: "apps/v1", Kind: "Deployment", Name: deployment.Name},
		MinReplicas:    ptr.To(m.Spec.Runtime.MinReplicas), MaxReplicas: m.Spec.Runtime.MaxReplicas,
		Metrics:  []autoscaling.MetricSpec{{Type: autoscaling.ResourceMetricSourceType, Resource: &autoscaling.ResourceMetricSource{Name: core.ResourceCPU, Target: autoscaling.MetricTarget{Type: autoscaling.UtilizationMetricType, AverageUtilization: ptr.To[int32](70)}}}},
		Behavior: &autoscaling.HorizontalPodAutoscalerBehavior{ScaleDown: &autoscaling.HPAScalingRules{StabilizationWindowSeconds: ptr.To[int32](300)}},
	}}
	pdb := &policy.PodDisruptionBudget{ObjectMeta: Meta(m, "-runtime"), Spec: policy.PodDisruptionBudgetSpec{MaxUnavailable: ptr.To(intstr.FromInt32(1)), Selector: &metav1.LabelSelector{MatchLabels: labels}, UnhealthyPodEvictionPolicy: ptr.To(policy.AlwaysAllow)}}
	np := &netv1.NetworkPolicy{ObjectMeta: Meta(m, "-runtime"), Spec: netv1.NetworkPolicySpec{PodSelector: metav1.LabelSelector{MatchLabels: labels}, PolicyTypes: []netv1.PolicyType{netv1.PolicyTypeIngress, netv1.PolicyTypeEgress}}}
	sources := []netv1.NetworkPolicyPeer{{PodSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"app": "evolve-memory-operator"}}}}
	for _, n := range m.Spec.Network.ClientNamespaceNames {
		sources = append(sources, netv1.NetworkPolicyPeer{NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"kubernetes.io/metadata.name": n}}})
	}
	np.Spec.Ingress = []netv1.NetworkPolicyIngressRule{{From: sources, Ports: []netv1.NetworkPolicyPort{{Protocol: ptr.To(core.ProtocolTCP), Port: ptr.To(intstr.FromInt32(8443))}}}}
	if len(probes) > 0 {
		np.Spec.Ingress = append(np.Spec.Ingress, netv1.NetworkPolicyIngressRule{From: probes, Ports: []netv1.NetworkPolicyPort{{Protocol: ptr.To(core.ProtocolTCP), Port: ptr.To(intstr.FromInt32(8443))}}})
	}
	for _, cidr := range m.Spec.Network.EgressCIDRs {
		np.Spec.Egress = append(np.Spec.Egress, netv1.NetworkPolicyEgressRule{To: []netv1.NetworkPolicyPeer{{IPBlock: &netv1.IPBlock{CIDR: cidr}}}})
	}
	if len(dns) > 0 {
		np.Spec.Egress = append(np.Spec.Egress, netv1.NetworkPolicyEgressRule{To: dns, Ports: []netv1.NetworkPolicyPort{{Protocol: ptr.To(core.ProtocolUDP), Port: ptr.To(intstr.FromInt32(53))}, {Protocol: ptr.To(core.ProtocolTCP), Port: ptr.To(intstr.FromInt32(53))}}})
	}
	return []client.Object{cm, sa, service, np, deployment, hpa, pdb}
}
