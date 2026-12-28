package handler

import "ride-hailing-api/internal/features"

// globalFeatureEnabled resolves a deployment-wide opt-in feature through the
// shared resolver. A nil resolver is fail-closed.
func globalFeatureEnabled(resolver features.Resolver, feature string) bool {
	if resolver == nil {
		return false
	}
	return resolver.IsEnabled(feature)
}
