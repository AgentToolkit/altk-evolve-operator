// Package catalog holds optional tested defaults. Administrator-selected images
// do not require catalog membership; this is not an image admission allowlist.
package catalog

import "regexp"

type Release struct {
	Version, Image, EvolveVersion, Schema, EmbeddingFingerprint string
	// UpgradeFrom is an explicit compatibility allowlist, not semantic-version inference.
	UpgradeFrom []string
}

func (r Release) Valid() bool {
	return r.Version != "" && r.EvolveVersion != "" && r.Schema != "" && r.EmbeddingFingerprint != "" && regexp.MustCompile(`^.+@sha256:[0-9a-f]{64}$`).MatchString(r.Image)
}
func (r Release) Accepts(from string) bool {
	if from == "" || from == r.Version {
		return true
	}
	for _, v := range r.UpgradeFrom {
		if v == from {
			return true
		}
	}
	return false
}

// Released stays empty until authenticated runtime/storage acceptance gates pass.
// The design's 0.1.0 was illustrative, not a released artifact.
var Released = map[string]Release{}
