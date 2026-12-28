package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/features"
)

type AdminFeaturesResponse struct {
	Features map[string]features.FeatureState `json:"features"`
}

// AdminListFeatures godoc
//
//	@Summary		Inspect global feature flags
//	@Description	Scoped admin/support read (features:read or features:write) of every global feature flag's env default. Feature flags are global-only; per-region overrides are not supported for now. Audited.
//	@Tags			admin-features
//	@Produce		json
//	@Security		BearerAuth
//	@Success		200	{object}	AdminFeaturesResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Admin/support feature access required"
//	@Router			/api/v1/admin/features [get]
func (h *AdminHandler) AdminListFeatures(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAdminFeatures(actor), authzErrorMessages{
		forbidden:       "admin/support feature access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "feature.admin.list", "feature_flag", "all", nil)
		return
	}
	out := make(map[string]features.FeatureState, len(features.All))
	for _, feature := range features.All {
		enabled := false
		if h.featureFlags != nil {
			enabled = h.featureFlags.DefaultEnabled(feature)
		}
		out[feature] = features.FeatureState{Enabled: enabled}
	}
	auditSuccess(c, h.auditor, "feature.admin.list", "feature_flag", "all", map[string]any{
		"feature_count": len(out),
	})
	c.JSON(http.StatusOK, AdminFeaturesResponse{Features: out})
}
