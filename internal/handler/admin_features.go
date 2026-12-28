package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"unicode"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/features"
)

type AdminFeaturesResponse struct {
	Features map[string]features.FeatureState `json:"features"`
}

type adminFeatureOverrideRequest struct {
	Enabled        *bool  `json:"enabled"`
	Reason         string `json:"reason"`
	IdempotencyKey string `json:"idempotency_key"`
}

type adminFeatureOverrideResponse struct {
	FeatureKey string `json:"feature_key"`
	RegionID   string `json:"region_id"`
	Enabled    *bool  `json:"enabled,omitempty"`
	Cleared    bool   `json:"cleared,omitempty"`
	Effective  bool   `json:"effective"`
}

func isKnownFeatureKey(feature string) bool {
	for _, known := range features.All {
		if feature == known {
			return true
		}
	}
	return false
}

func validateAdminFeatureAndRegion(feature, regionID string) (string, string, error) {
	feature = strings.TrimSpace(feature)
	if !isKnownFeatureKey(feature) {
		return feature, regionID, fmt.Errorf("feature must be one of %s", strings.Join(features.All, ", "))
	}
	regionID = strings.TrimSpace(regionID)
	if regionID == "" || len(regionID) > 128 {
		return feature, regionID, errors.New("region_id must be 1..128 characters")
	}
	for _, r := range regionID {
		if unicode.IsControl(r) || unicode.IsSpace(r) {
			return feature, regionID, errors.New("region_id contains invalid characters")
		}
	}
	return feature, regionID, nil
}

func (h *AdminHandler) invalidateFeatureResolver() {
	if inv, ok := h.featureFlags.(interface{ Invalidate() }); ok {
		inv.Invalidate()
	}
}

// AdminListFeatures godoc
//
//	@Summary		Inspect feature flags and region overrides
//	@Description	Scoped admin/support read (features:read or features:write) of every shared feature's env default and explicit region_features overrides. Audited.
//	@Tags			admin-features
//	@Produce		json
//	@Security		BearerAuth
//	@Success		200	{object}	AdminFeaturesResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Admin/support feature access required"
//	@Failure		500	{object}	ErrorResponse	"Failed to load feature flags"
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
		out[feature] = features.FeatureState{Enabled: enabled, Regions: map[string]bool{}}
	}
	if h.adminFeatures != nil {
		rows, err := h.adminFeatures.ListRegionFeatures(c.Request.Context())
		if err != nil {
			auditFailure(c, h.auditor, "feature.admin.list", "feature_flag", "all", err, nil)
			writeAdminError(c, err, "feature override not found", "", "failed to load feature flags")
			return
		}
		for _, row := range rows {
			state, ok := out[row.FeatureKey]
			if !ok {
				continue
			}
			state.Regions[row.RegionID] = row.Enabled
			out[row.FeatureKey] = state
		}
	} else if h.featureFlags != nil {
		for _, feature := range features.All {
			state := out[feature]
			state.Regions = h.featureFlags.RegionOverrides(feature)
			out[feature] = state
		}
	}
	auditSuccess(c, h.auditor, "feature.admin.list", "feature_flag", "all", map[string]any{
		"feature_count": len(out),
	})
	c.JSON(http.StatusOK, AdminFeaturesResponse{Features: out})
}

// AdminSetFeatureOverride godoc
//
//	@Summary		Set a per-region feature flag override
//	@Description	Admin-only (features:write) upsert of region_features with explicit reason and Idempotency-Key; invalidates the shared resolver cache. Audited.
//	@Tags			admin-features
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			feature			path		string							true	"Feature key (tips, pgrouting)"
//	@Param			regionId		path		string							true	"Region id (from routing_regions)"
//	@Param			Idempotency-Key	header		string							false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminFeatureOverrideRequest	true	"Override value and operator reason"
//	@Success		200				{object}	adminFeatureOverrideResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin feature write access required"
//	@Failure		404				{object}	ErrorResponse	"Region not found"
//	@Failure		409				{object}	ErrorResponse	"Feature override conflict"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to update feature override"
//	@Router			/api/v1/admin/features/{feature}/regions/{regionId} [put]
func (h *AdminHandler) AdminSetFeatureOverride(c *gin.Context) {
	actor := actorFromContext(c)
	feature, regionID, validErr := validateAdminFeatureAndRegion(c.Param("feature"), c.Param("regionId"))
	if failAuthz(c, authz.CanManageAdminFeatures(actor), authzErrorMessages{
		forbidden:       "admin feature write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "feature.override.set", "feature_flag", feature, map[string]any{"region_id": regionID})
		return
	}
	if validErr != nil {
		auditFailure(c, h.auditor, "feature.override.set", "feature_flag", feature, validErr, map[string]any{"region_id": regionID})
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", validErr.Error(), validErr)
		return
	}
	var req adminFeatureOverrideRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-features]") {
		auditFailure(c, h.auditor, "feature.override.set", "feature_flag", feature, errors.New("malformed request body"), map[string]any{"region_id": regionID})
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "feature.override.set", "feature_flag", feature,
			errors.New("missing operator reason or idempotency key"), map[string]any{"region_id": regionID})
		return
	}
	if req.Enabled == nil {
		err := errors.New("enabled is required")
		auditFailure(c, h.auditor, "feature.override.set", "feature_flag", feature, err, map[string]any{"region_id": regionID})
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "enabled is required", err)
		return
	}
	if h.adminFeatures == nil {
		err := errors.New("admin feature repository is not configured")
		auditFailure(c, h.auditor, "feature.override.set", "feature_flag", feature, err, map[string]any{"region_id": regionID})
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update feature override", err)
		return
	}
	row, err := h.adminFeatures.SetRegionFeature(c.Request.Context(), feature, regionID, *req.Enabled)
	if err != nil {
		auditFailure(c, h.auditor, "feature.override.set", "feature_flag", feature, err, map[string]any{
			"region_id": regionID, "enabled": *req.Enabled, "reason": req.Reason,
		})
		writeAdminError(c, err, "region not found", "feature override conflict", "failed to update feature override")
		return
	}
	if flags, ok := h.featureFlags.(*features.Flags); ok {
		flags.SetOverride(feature, regionID, *req.Enabled)
	}
	h.invalidateFeatureResolver()
	effective := false
	if h.featureFlags != nil {
		effective = h.featureFlags.IsEnabled(feature, regionID)
	}
	auditSuccess(c, h.auditor, "feature.override.set", "feature_flag", feature, map[string]any{
		"region_id": regionID, "enabled": *req.Enabled, "effective": effective, "reason": req.Reason,
	})
	enabled := row.Enabled
	c.JSON(http.StatusOK, adminFeatureOverrideResponse{
		FeatureKey: feature, RegionID: regionID, Enabled: &enabled, Effective: effective,
	})
}

// AdminDeleteFeatureOverride godoc
//
//	@Summary		Clear a per-region feature flag override
//	@Description	Admin-only (features:write) idempotent removal of a region_features row with explicit reason and Idempotency-Key; falls back to the env default and invalidates the shared resolver cache. Audited.
//	@Tags			admin-features
//	@Produce		json
//	@Security		BearerAuth
//	@Param			feature			path		string	true	"Feature key (tips, pgrouting)"
//	@Param			regionId		path		string	true	"Region id"
//	@Param			reason			query		string	true	"Operator reason"
//	@Param			Idempotency-Key	header		string	false	"Idempotency key"
//	@Success		200				{object}	adminFeatureOverrideResponse
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin feature write access required"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to clear feature override"
//	@Router			/api/v1/admin/features/{feature}/regions/{regionId} [delete]
func (h *AdminHandler) AdminDeleteFeatureOverride(c *gin.Context) {
	actor := actorFromContext(c)
	feature, regionID, validErr := validateAdminFeatureAndRegion(c.Param("feature"), c.Param("regionId"))
	if failAuthz(c, authz.CanManageAdminFeatures(actor), authzErrorMessages{
		forbidden:       "admin feature write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "feature.override.clear", "feature_flag", feature, map[string]any{"region_id": regionID})
		return
	}
	if validErr != nil {
		auditFailure(c, h.auditor, "feature.override.clear", "feature_flag", feature, validErr, map[string]any{"region_id": regionID})
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", validErr.Error(), validErr)
		return
	}
	reason := strings.TrimSpace(c.Query("reason"))
	if _, ok := requireAdminMutationContext(c, reason, ""); !ok {
		auditFailure(c, h.auditor, "feature.override.clear", "feature_flag", feature,
			errors.New("missing operator reason or idempotency key"), map[string]any{"region_id": regionID})
		return
	}
	if h.adminFeatures == nil {
		err := errors.New("admin feature repository is not configured")
		auditFailure(c, h.auditor, "feature.override.clear", "feature_flag", feature, err, map[string]any{"region_id": regionID})
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to clear feature override", err)
		return
	}
	cleared, err := h.adminFeatures.DeleteRegionFeature(c.Request.Context(), feature, regionID)
	if err != nil {
		auditFailure(c, h.auditor, "feature.override.clear", "feature_flag", feature, err, map[string]any{
			"region_id": regionID, "reason": reason,
		})
		writeAdminError(c, err, "feature override not found", "", "failed to clear feature override")
		return
	}
	if flags, ok := h.featureFlags.(*features.Flags); ok {
		flags.ClearOverride(feature, regionID)
	}
	h.invalidateFeatureResolver()
	effective := false
	if h.featureFlags != nil {
		effective = h.featureFlags.IsEnabled(feature, regionID)
	}
	auditSuccess(c, h.auditor, "feature.override.clear", "feature_flag", feature, map[string]any{
		"region_id": regionID, "cleared": cleared, "effective": effective, "reason": reason,
	})
	c.JSON(http.StatusOK, adminFeatureOverrideResponse{
		FeatureKey: feature, RegionID: regionID, Cleared: true, Effective: effective,
	})
}
