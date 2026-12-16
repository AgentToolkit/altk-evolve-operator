// +kubebuilder:object:generate=true
// +groupName=evolve.agenttoolkit.github.io
package v1alpha1

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"sigs.k8s.io/controller-runtime/pkg/scheme"
)

var GroupVersion = schema.GroupVersion{Group: "evolve.agenttoolkit.github.io", Version: "v1alpha1"}
var SchemeBuilder = &scheme.Builder{GroupVersion: GroupVersion}
var AddToScheme = SchemeBuilder.AddToScheme

// +kubebuilder:validation:XValidation:rule="self.maxReplicas >= self.minReplicas",message="maxReplicas must be at least minReplicas."
type EvolveMemorySpecRuntime struct {
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=64
	// +kubebuilder:validation:Pattern="^[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?$"
	Version string `json:"version"`
	// Image may be administrator-selected; no mandatory release catalog.
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=1024
	// +optional
	Image string `json:"image,omitempty"`
	// +kubebuilder:validation:Minimum=2
	// +kubebuilder:validation:Maximum=32
	// +kubebuilder:default=2
	// +optional
	MinReplicas int32 `json:"minReplicas,omitempty"`
	// +kubebuilder:validation:Minimum=2
	// +kubebuilder:validation:Maximum=100
	// +kubebuilder:default=10
	// +optional
	MaxReplicas int32 `json:"maxReplicas,omitempty"`
	// +kubebuilder:validation:Minimum=1
	// +kubebuilder:validation:Maximum=32
	// +kubebuilder:default=4
	// +optional
	Concurrency int32 `json:"concurrency,omitempty"`
}
type EvolveMemorySpecStoragePostgresProvisioningSecretRef struct {
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=253
	// +kubebuilder:validation:Pattern="^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$"
	Name string `json:"name"`
}
type EvolveMemorySpecStoragePostgres struct {
	ProvisioningSecretRef EvolveMemorySpecStoragePostgresProvisioningSecretRef `json:"provisioningSecretRef"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=63
	TemplateDatabase string `json:"templateDatabase"`
}
type EvolveMemorySpecStorage struct {
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=36
	// +kubebuilder:validation:Pattern="^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
	// +kubebuilder:validation:XValidation:rule="self == oldSelf",message="Field is immutable in v1alpha1; migration requires a separate workflow."
	BindingID string `json:"bindingID"`
	// +kubebuilder:validation:XValidation:rule="self == oldSelf",message="Database binding is immutable; use a migration workflow."
	Postgres EvolveMemorySpecStoragePostgres `json:"postgres"`
}
type EvolveMemorySpecModelCredentialsSecretRef struct {
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=253
	// +kubebuilder:validation:Pattern="^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$"
	Name string `json:"name"`
}
type EvolveMemorySpecModel struct {
	// +kubebuilder:validation:Enum="OpenAICompatible"
	// +kubebuilder:default="OpenAICompatible"
	// +optional
	Provider string `json:"provider,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=256
	Name string `json:"name"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=2048
	// +kubebuilder:validation:Pattern="^https://[^\\s/@?#]+(/[^\\s?#]*)?$"
	BaseURL              string                                    `json:"baseURL"`
	CredentialsSecretRef EvolveMemorySpecModelCredentialsSecretRef `json:"credentialsSecretRef"`
}
type EvolveMemorySpecEmbedding struct {
	// +kubebuilder:validation:Enum="bge-small-en-v1.5"
	Profile string `json:"profile"`
}

// +kubebuilder:validation:MinLength=1
// +kubebuilder:validation:MaxLength=256
type EvolveMemorySpecAuthAudiencesItem = string

// +kubebuilder:validation:XValidation:rule="self.mode == 'Local' ? (has(self.localUserID) && !has(self.issuerURL) && !has(self.audiences)) : (has(self.issuerURL) && has(self.audiences) && !has(self.localUserID))",message="Local requires a fixed localUserID only; OIDC requires issuerURL and audiences only."
type EvolveMemorySpecAuth struct {
	// Mode is explicit; Local is a single-owner deployment without authentication.
	// +kubebuilder:validation:Enum=OIDC;Local
	// +kubebuilder:default=OIDC
	// +optional
	Mode string `json:"mode,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=256
	// +kubebuilder:validation:Pattern="^[^\\s]+$"
	// +kubebuilder:validation:XValidation:rule="self != 'default' && self != 'default_user'",message="An explicit local identity is required."
	// +optional
	LocalUserID string `json:"localUserID,omitempty"`
	// CABundleSecretRef optionally supplies ca.crt for outbound HTTPS trust.
	// The bundle must include every CA required by the issuer and model endpoint.
	// +optional
	CABundleSecretRef *EvolveMemorySpecModelCredentialsSecretRef `json:"caBundleSecretRef,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=2048
	// +kubebuilder:validation:Pattern="^https://[^\\s/@?#]+(/[^\\s?#]*)?$"
	// +optional
	IssuerURL string `json:"issuerURL,omitempty"`
	// +kubebuilder:validation:MinItems=1
	// +kubebuilder:validation:MaxItems=8
	// +listType=set
	// +optional
	Audiences []EvolveMemorySpecAuthAudiencesItem `json:"audiences,omitempty"`
}
type EvolveMemorySpecServiceTlsSecretRef struct {
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=253
	// +kubebuilder:validation:Pattern="^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$"
	Name string `json:"name"`
}
type EvolveMemorySpecService struct {
	TlsSecretRef EvolveMemorySpecServiceTlsSecretRef `json:"tlsSecretRef"`
}

// +kubebuilder:validation:MinLength=1
// +kubebuilder:validation:MaxLength=63
// +kubebuilder:validation:Pattern="^[a-z0-9]([-a-z0-9]*[a-z0-9])?$"
type EvolveMemorySpecNetworkClientNamespaceNamesItem = string

// +kubebuilder:validation:MinLength=1
// +kubebuilder:validation:MaxLength=64
// +kubebuilder:validation:Pattern="^[0-9A-Fa-f:.]+/[0-9]{1,3}$"
// +kubebuilder:validation:XValidation:rule="!self.endsWith('/0')",message="Universal egress is not allowed by this API."
type EvolveMemorySpecNetworkEgressCIDRsItem = string
type EvolveMemorySpecNetwork struct {
	// +kubebuilder:validation:MinItems=1
	// +kubebuilder:validation:MaxItems=32
	// +listType=set
	ClientNamespaceNames []EvolveMemorySpecNetworkClientNamespaceNamesItem `json:"clientNamespaceNames"`
	// +kubebuilder:validation:MinItems=1
	// +kubebuilder:validation:MaxItems=32
	// +listType=set
	EgressCIDRs []EvolveMemorySpecNetworkEgressCIDRsItem `json:"egressCIDRs"`
}
type EvolveMemorySpecRetention struct {
	// +kubebuilder:default=false
	// +optional
	SchedulerEnabled bool `json:"schedulerEnabled,omitempty"`
}

// EvolveMemorySpecLearning is an opt-in preview configuration. When absent, the
// operator preserves the legacy runtime configuration without new settings.
// ApplicationID and HistoryMode are deployment-wide runtime semantics even
// though they are grouped here for backwards-compatible feature opt-in.
// +kubebuilder:validation:XValidation:rule="!self.enabled || (has(self.allowedProfiles) && self.allowedProfiles.size() > 0)",message="Enabled learning requires an explicit profile allowlist."
type EvolveMemorySpecLearning struct {
	// +kubebuilder:default=false
	// +optional
	Enabled bool `json:"enabled,omitempty"`
	// ApplicationID is a trusted fixed identity, never a submission selector.
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=256
	// +kubebuilder:validation:Pattern="^[^\\s]+$"
	// +kubebuilder:default="defaultapplication"
	// +kubebuilder:validation:XValidation:rule="self == oldSelf",message="Application identity is immutable once configured."
	// +optional
	ApplicationID string `json:"applicationID,omitempty"`
	// Managed stores conversation history; external keeps the configured source authoritative.
	// +kubebuilder:validation:Enum="external";"managed"
	// +kubebuilder:default="external"
	// +optional
	HistoryMode string `json:"historyMode,omitempty"`
	// AllowedProfiles names profiles already provisioned in this runtime.
	// +kubebuilder:validation:MaxItems=64
	// +listType=set
	// +optional
	AllowedProfiles []LearningProfileID `json:"allowedProfiles,omitempty"`
	// +kubebuilder:validation:Minimum=60
	// +kubebuilder:validation:Maximum=604800
	// +kubebuilder:default=86400
	// +optional
	InputTTLSeconds *int32 `json:"inputTTLSeconds,omitempty"`
	// +kubebuilder:validation:Minimum=1
	// +kubebuilder:validation:Maximum=10
	// +kubebuilder:default=3
	// +optional
	MaxAttempts *int32 `json:"maxAttempts,omitempty"`
	// +kubebuilder:validation:Minimum=10
	// +kubebuilder:validation:Maximum=600
	// +kubebuilder:default=60
	// +optional
	LeaseSeconds *int32 `json:"leaseSeconds,omitempty"`
	// +kubebuilder:validation:Minimum=16384
	// +kubebuilder:validation:Maximum=4194304
	// +kubebuilder:default=1048576
	// +optional
	MaxInputBytes *int32 `json:"maxInputBytes,omitempty"`
}

// +kubebuilder:validation:MinLength=1
// +kubebuilder:validation:MaxLength=256
// +kubebuilder:validation:Pattern="^[^\\s]+$"
type LearningProfileID = string

type EvolveMemorySpecLifecycle struct {
	// +kubebuilder:validation:Enum="Running";"Stopped"
	// +kubebuilder:default="Running"
	// +optional
	DesiredState string `json:"desiredState,omitempty"`
	// +kubebuilder:validation:Enum="Delete"
	// +kubebuilder:default="Delete"
	// +optional
	DataDeletionPolicy string `json:"dataDeletionPolicy,omitempty"`
}
type EvolveMemorySpecResourcesRequests struct {
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=32
	// +optional
	Cpu string `json:"cpu,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=32
	// +optional
	Memory string `json:"memory,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=32
	// +optional
	EphemeralStorage string `json:"ephemeral-storage,omitempty"`
}
type EvolveMemorySpecResourcesLimits struct {
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=32
	// +optional
	Cpu string `json:"cpu,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=32
	// +optional
	Memory string `json:"memory,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=32
	// +optional
	EphemeralStorage string `json:"ephemeral-storage,omitempty"`
}
type EvolveMemorySpecResources struct {
	// +optional
	Requests EvolveMemorySpecResourcesRequests `json:"requests,omitempty"`
	// +optional
	Limits EvolveMemorySpecResourcesLimits `json:"limits,omitempty"`
}

// +kubebuilder:validation:XValidation:rule="!has(oldSelf.learning) || has(self.learning)",message="Once configured, learning settings must remain present; disable learning with enabled=false."
// +kubebuilder:validation:XValidation:rule="!has(self.sourcesSecretRef) || (has(self.learning) && self.learning.enabled && self.learning.historyMode == 'external')",message="Sources require enabled external-history learning."
type EvolveMemorySpec struct {
	// SourcesSecretRef contains sources.json with administrator-configured connector credentials and bindings.
	// +optional
	SourcesSecretRef *EvolveMemorySpecModelCredentialsSecretRef `json:"sourcesSecretRef,omitempty"`
	// Redaction masks structured personal identifiers and credentials on writes and LLM egress.
	// +kubebuilder:default=false
	// +optional
	Redaction bool `json:"redaction,omitempty"`
	// SemanticRedaction adds READI to the identifier and secret filters when redaction is enabled.
	// +kubebuilder:default=true
	// +optional
	SemanticRedaction *bool `json:"semanticRedaction,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=63
	// +kubebuilder:validation:Pattern="^[a-z0-9]([a-z0-9-]*[a-z0-9])?$"
	// +kubebuilder:validation:XValidation:rule="self == oldSelf",message="Field is immutable in v1alpha1; migration requires a separate workflow."
	TenantID string `json:"tenantID"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=63
	// +kubebuilder:validation:Pattern="^[a-z0-9]([a-z0-9-]*[a-z0-9])?$"
	// +kubebuilder:validation:XValidation:rule="self == oldSelf",message="Field is immutable in v1alpha1; migration requires a separate workflow."
	// +kubebuilder:validation:XValidation:rule="self != 'default' && self != 'default_user'",message="A real non-placeholder Evolve namespace is required."
	NamespaceID string                  `json:"namespaceID"`
	Runtime     EvolveMemorySpecRuntime `json:"runtime"`
	Storage     EvolveMemorySpecStorage `json:"storage"`
	Model       EvolveMemorySpecModel   `json:"model"`
	// +kubebuilder:validation:XValidation:rule="self == oldSelf",message="Field is immutable in v1alpha1; migration requires a separate workflow."
	Embedding EvolveMemorySpecEmbedding `json:"embedding"`
	// +kubebuilder:validation:XValidation:rule="self.mode == oldSelf.mode && (self.mode == 'Local' ? self.localUserID == oldSelf.localUserID : (self.issuerURL == oldSelf.issuerURL && self.audiences.size() == oldSelf.audiences.size() && self.audiences.all(a, a in oldSelf.audiences)))",message="Authentication mode and identity binding are immutable in v1alpha1."
	Auth    EvolveMemorySpecAuth    `json:"auth"`
	Service EvolveMemorySpecService `json:"service"`
	Network EvolveMemorySpecNetwork `json:"network"`
	// +kubebuilder:default={"schedulerEnabled":false}
	// +optional
	Retention EvolveMemorySpecRetention `json:"retention,omitempty"`
	// Learning requires a runtime image implementing the learning settings protocol.
	// Absence preserves compatibility with runtimes that reject unknown settings.
	// +optional
	Learning *EvolveMemorySpecLearning `json:"learning,omitempty"`
	// +kubebuilder:default={"desiredState":"Running","dataDeletionPolicy":"Delete"}
	// +optional
	Lifecycle EvolveMemorySpecLifecycle `json:"lifecycle,omitempty"`
	// +optional
	Resources *EvolveMemorySpecResources `json:"resources,omitempty"`
}
type EvolveMemoryStatusRuntime struct {
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=64
	// +optional
	Version string `json:"version,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=64
	// +optional
	EvolveVersion string `json:"evolveVersion,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=1024
	// +optional
	Image string `json:"image,omitempty"`
}
type EvolveMemoryStatusStorage struct {
	// +optional
	RuntimeSecretName string `json:"runtimeSecretName,omitempty"`
	// +optional
	ProvisioningBinding string `json:"provisioningBinding,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=36
	// +optional
	BindingID string `json:"bindingID,omitempty"`
	// +optional
	Initialized bool `json:"initialized,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=253
	// +optional
	PvcName string `json:"pvcName,omitempty"`
}
type EvolveMemoryStatusEndpoint struct {
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=2048
	// +kubebuilder:validation:Pattern="^https://[^\\s/@?#]+(/[^\\s?#]*)?$"
	// +optional
	Url string `json:"url,omitempty"`
}
type EvolveMemoryStatus struct {
	// +kubebuilder:validation:Minimum=0
	// +kubebuilder:validation:Format="int64"
	// +optional
	ObservedGeneration int64 `json:"observedGeneration,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=128
	// +optional
	DesiredRevision string `json:"desiredRevision,omitempty"`
	// +kubebuilder:validation:MinLength=1
	// +kubebuilder:validation:MaxLength=128
	// +optional
	AppliedRevision string `json:"appliedRevision,omitempty"`
	// +kubebuilder:validation:Format="date-time"
	// +optional
	LastReconciledTime string `json:"lastReconciledTime,omitempty"`
	// +optional
	Runtime EvolveMemoryStatusRuntime `json:"runtime,omitempty"`
	// +optional
	Storage EvolveMemoryStatusStorage `json:"storage,omitempty"`
	// +optional
	Endpoint EvolveMemoryStatusEndpoint `json:"endpoint,omitempty"`
	// +kubebuilder:validation:MaxItems=32
	// +listType=map
	// +listMapKey=type
	// +optional
	Conditions []metav1.Condition `json:"conditions,omitempty"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:scope=Namespaced,shortName=emem
// +kubebuilder:validation:XValidation:rule="self.metadata.name.size() <= 40 && self.metadata.name.matches('^[a-z]([-a-z0-9]*[a-z0-9])?$')",message="EvolveMemory names must be lowercase DNS labels starting with a letter, at most 40 characters."
type EvolveMemory struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`
	Spec              EvolveMemorySpec   `json:"spec"`
	Status            EvolveMemoryStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true
type EvolveMemoryList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []EvolveMemory `json:"items"`
}

func init() { SchemeBuilder.Register(&EvolveMemory{}, &EvolveMemoryList{}) }
