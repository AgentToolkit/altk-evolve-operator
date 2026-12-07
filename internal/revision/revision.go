package revision

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	v1 "github.com/AgentToolkit/altk-evolve-operator/api/v1alpha1"
	"github.com/AgentToolkit/altk-evolve-operator/internal/catalog"
	core "k8s.io/api/core/v1"
	"sort"
)

// Desired deliberately excludes Secret data, including low entropy credentials.
func Desired(spec v1.EvolveMemorySpec, release catalog.Release, secrets []core.Secret) string {
	type ref struct{ Name, UID, Version string }
	refs := make([]ref, 0, len(secrets))
	for _, s := range secrets {
		refs = append(refs, ref{s.Name, string(s.UID), s.ResourceVersion})
	}
	sort.Slice(refs, func(i, j int) bool { return refs[i].Name < refs[j].Name })
	// Set-valued lists must not cause rollouts when their order changes.
	if spec.Learning != nil {
		spec.Learning = spec.Learning.DeepCopy()
		sort.Strings(spec.Learning.AllowedProfiles)
	}
	spec.Auth.Audiences = append([]string(nil), spec.Auth.Audiences...)
	sort.Strings(spec.Auth.Audiences)
	spec.Network.ClientNamespaceNames = append([]string(nil), spec.Network.ClientNamespaceNames...)
	sort.Strings(spec.Network.ClientNamespaceNames)
	spec.Network.EgressCIDRs = append([]string(nil), spec.Network.EgressCIDRs...)
	sort.Strings(spec.Network.EgressCIDRs)
	b, _ := json.Marshal(struct {
		Spec    v1.EvolveMemorySpec
		Release catalog.Release
		Refs    []ref
	}{spec, release, refs})
	sum := sha256.Sum256(b)
	return "rev-" + hex.EncodeToString(sum[:])
}
