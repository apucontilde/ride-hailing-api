package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/lib/pq"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

type adminArchiveRequest struct {
	Reason         string `json:"reason"`
	IdempotencyKey string `json:"idempotency_key"`
}

type AdminCancellationReasonListResponse struct {
	Reasons []model.CancellationReason `json:"reasons"`
}

type AdminCancellationReasonResponse struct {
	CancellationReason model.CancellationReason `json:"cancellation_reason"`
}

type AdminCancellationFeePolicyListResponse struct {
	FeePolicies []model.CancellationFeePolicy `json:"fee_policies"`
}

type AdminCancellationFeePolicyResponse struct {
	CancellationFeePolicy model.CancellationFeePolicy `json:"cancellation_fee_policy"`
}

type adminCancellationReasonRequest struct {
	Code              string     `json:"code"`
	RegionID          string     `json:"region_id"`
	Label             string     `json:"label"`
	Actor             string     `json:"actor"`
	FaultParty        string     `json:"fault_party"`
	AppliesToStatuses []string   `json:"applies_to_statuses"`
	Active            *bool      `json:"active"`
	EffectiveFrom     *time.Time `json:"effective_from"`
	EffectiveTo       *time.Time `json:"effective_to"`
	Reason            string     `json:"reason"`
	IdempotencyKey    string     `json:"idempotency_key"`
}

type adminCancellationFeePolicyRequest struct {
	RegionID           string     `json:"region_id"`
	Code               string     `json:"code"`
	Name               string     `json:"name"`
	Currency           string     `json:"currency"`
	ReasonCode         string     `json:"reason_code"`
	LiableParty        string     `json:"liable_party"`
	FeeType            string     `json:"fee_type"`
	FixedMinor         int64      `json:"fixed_minor"`
	RateBps            int        `json:"rate_bps"`
	MaxFeeMinor        int64      `json:"max_fee_minor"`
	MinFareMinor       int64      `json:"min_fare_minor"`
	FreeWindowS        int        `json:"free_window_s"`
	DriverArrivedWaitS int        `json:"driver_arrived_wait_s"`
	ChargeOnStatuses   []string   `json:"charge_on_statuses"`
	EffectiveFrom      *time.Time `json:"effective_from"`
	EffectiveTo        *time.Time `json:"effective_to"`
	Reason             string     `json:"reason"`
	IdempotencyKey     string     `json:"idempotency_key"`
}

func cancellationReasonFromRequest(req adminCancellationReasonRequest) *model.CancellationReason {
	out := &model.CancellationReason{
		Code: req.Code, RegionID: req.RegionID, Label: req.Label,
		Actor: req.Actor, FaultParty: req.FaultParty,
		AppliesToStatuses: pq.StringArray(append([]string(nil), req.AppliesToStatuses...)),
		Active:            true,
		EffectiveTo:       req.EffectiveTo,
	}
	if req.Active != nil {
		out.Active = *req.Active
	}
	if req.EffectiveFrom != nil && !req.EffectiveFrom.IsZero() {
		out.EffectiveFrom = req.EffectiveFrom.UTC()
	}
	return out
}

func cancellationFeePolicyFromRequest(req adminCancellationFeePolicyRequest) *model.CancellationFeePolicy {
	out := &model.CancellationFeePolicy{
		RegionID: req.RegionID, Code: req.Code, Name: req.Name,
		Currency: req.Currency, ReasonCode: req.ReasonCode, LiableParty: req.LiableParty,
		FeeType: req.FeeType, FixedMinor: req.FixedMinor, RateBps: req.RateBps,
		MaxFeeMinor: req.MaxFeeMinor, MinFareMinor: req.MinFareMinor,
		FreeWindowS: req.FreeWindowS, DriverArrivedWaitS: req.DriverArrivedWaitS,
		ChargeOnStatuses: pq.StringArray(append([]string(nil), req.ChargeOnStatuses...)),
		EffectiveTo:      req.EffectiveTo,
	}
	if req.EffectiveFrom != nil && !req.EffectiveFrom.IsZero() {
		out.EffectiveFrom = req.EffectiveFrom.UTC()
	}
	return out
}

func parseAdminCatalogTime(raw string) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, nil
	}
	t, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return time.Time{}, errors.New("at must be an RFC3339 timestamp")
	}
	return t.UTC(), nil
}

// AdminListCancellationReasons godoc
//
//	@Summary		Inspect cancellation reason catalog
//	@Description	Scoped admin/support read (cancellations:read or cancellations:write) of effective cancellation reasons for an optional region and at timestamp. Audited.
//	@Tags			admin-catalog
//	@Produce		json
//	@Security		BearerAuth
//	@Param			region_id	query		string	false	"Optional region override scope"
//	@Param			at			query		string	false	"Evaluation timestamp (RFC3339, default now)"	format(date-time)
//	@Success		200			{object}	AdminCancellationReasonListResponse
//	@Failure		401			{object}	ErrorResponse	"Authentication required"
//	@Failure		403			{object}	ErrorResponse	"Admin/support cancellation catalog access required"
//	@Failure		422			{object}	ErrorResponse	"Validation error"
//	@Failure		500			{object}	ErrorResponse	"Failed to load cancellation reasons"
//	@Router			/api/v1/admin/cancellation-reasons [get]
func (h *AdminHandler) AdminListCancellationReasons(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadCancellationCatalog(actor), authzErrorMessages{
		forbidden:       "admin/support cancellation catalog access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "catalog.cancellation_reasons.read", "cancellation_reason", "list", nil)
		return
	}
	at, err := parseAdminCatalogTime(c.Query("at"))
	if err != nil {
		auditFailure(c, h.auditor, "catalog.cancellation_reasons.read", "cancellation_reason", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	if h.cancellations == nil {
		svcErr := errors.New("cancellation service is not configured")
		auditFailure(c, h.auditor, "catalog.cancellation_reasons.read", "cancellation_reason", "list", svcErr, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load cancellation reasons", svcErr)
		return
	}
	regionID := strings.TrimSpace(c.Query("region_id"))
	reasons, err := h.cancellations.ListReasons(c.Request.Context(), regionID, at)
	if err != nil {
		auditFailure(c, h.auditor, "catalog.cancellation_reasons.read", "cancellation_reason", "list", err, nil)
		writeAdminError(c, err, "cancellation reason not found", "", "failed to load cancellation reasons")
		return
	}
	if reasons == nil {
		reasons = []model.CancellationReason{}
	}
	auditSuccess(c, h.auditor, "catalog.cancellation_reasons.read", "cancellation_reason", "list", map[string]any{
		"region_id": regionID, "result_count": len(reasons),
	})
	c.JSON(http.StatusOK, AdminCancellationReasonListResponse{Reasons: reasons})
}

// AdminListCancellationFeePolicies godoc
//
//	@Summary		Inspect cancellation fee policy catalog
//	@Description	Scoped admin/support read (cancellations:read or cancellations:write) of effective region cancellation fee policies at an optional timestamp. Audited.
//	@Tags			admin-catalog
//	@Produce		json
//	@Security		BearerAuth
//	@Param			region_id	query		string	false	"Region scope"
//	@Param			at			query		string	false	"Evaluation timestamp (RFC3339, default now)"	format(date-time)
//	@Success		200			{object}	AdminCancellationFeePolicyListResponse
//	@Failure		401			{object}	ErrorResponse	"Authentication required"
//	@Failure		403			{object}	ErrorResponse	"Admin/support cancellation catalog access required"
//	@Failure		422			{object}	ErrorResponse	"Validation error"
//	@Failure		500			{object}	ErrorResponse	"Failed to load cancellation fee policies"
//	@Router			/api/v1/admin/cancellation-fee-policies [get]
func (h *AdminHandler) AdminListCancellationFeePolicies(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadCancellationCatalog(actor), authzErrorMessages{
		forbidden:       "admin/support cancellation catalog access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "catalog.cancellation_fee_policies.read", "cancellation_fee_policy", "list", nil)
		return
	}
	at, err := parseAdminCatalogTime(c.Query("at"))
	if err != nil {
		auditFailure(c, h.auditor, "catalog.cancellation_fee_policies.read", "cancellation_fee_policy", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	if h.cancellations == nil {
		svcErr := errors.New("cancellation service is not configured")
		auditFailure(c, h.auditor, "catalog.cancellation_fee_policies.read", "cancellation_fee_policy", "list", svcErr, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load cancellation fee policies", svcErr)
		return
	}
	regionID := strings.TrimSpace(c.Query("region_id"))
	policies, err := h.cancellations.ListFeePolicies(c.Request.Context(), regionID, at)
	if err != nil {
		auditFailure(c, h.auditor, "catalog.cancellation_fee_policies.read", "cancellation_fee_policy", "list", err, nil)
		writeAdminError(c, err, "cancellation fee policy not found", "", "failed to load cancellation fee policies")
		return
	}
	if policies == nil {
		policies = []model.CancellationFeePolicy{}
	}
	auditSuccess(c, h.auditor, "catalog.cancellation_fee_policies.read", "cancellation_fee_policy", "list", map[string]any{
		"region_id": regionID, "result_count": len(policies),
	})
	c.JSON(http.StatusOK, AdminCancellationFeePolicyListResponse{FeePolicies: policies})
}

// AdminCreateCancellationReason godoc
//
//	@Summary		Author a new cancellation reason catalog row
//	@Description	Admin-only (cancellations:write) creation of a global or region-override cancellation reason. Requires operator reason + Idempotency-Key; validated against model catalog rules. Audited.
//	@Tags			admin-catalog
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			Idempotency-Key	header		string							false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminCancellationReasonRequest	true	"Cancellation reason config + operator reason"
//	@Success		201				{object}	AdminCancellationReasonResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin cancellation catalog write access required"
//	@Failure		409				{object}	ErrorResponse	"Duplicate active reason or version conflict"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to create cancellation reason"
//	@Router			/api/v1/admin/cancellation-reasons [post]
func (h *AdminHandler) AdminCreateCancellationReason(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanManageCancellationCatalog(actor), authzErrorMessages{
		forbidden:       "admin cancellation catalog write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "catalog.cancellation_reason.create", "cancellation_reason", "new", nil)
		return
	}
	var req adminCancellationReasonRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-cancellation-reason]") {
		auditFailure(c, h.auditor, "catalog.cancellation_reason.create", "cancellation_reason", "new",
			errors.New("malformed request body"), nil)
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "catalog.cancellation_reason.create", "cancellation_reason", "new",
			errors.New("missing operator reason or idempotency key"), nil)
		return
	}
	if h.cancellations == nil {
		err := errors.New("cancellation service is not configured")
		auditFailure(c, h.auditor, "catalog.cancellation_reason.create", "cancellation_reason", "new", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to create cancellation reason", err)
		return
	}
	created, err := h.cancellations.CreateCancellationReason(c.Request.Context(), cancellationReasonFromRequest(req))
	if err != nil {
		auditFailure(c, h.auditor, "catalog.cancellation_reason.create", "cancellation_reason", "new", err,
			map[string]any{"reason": req.Reason, "code": req.Code})
		writeAdminError(c, err, "cancellation reason not found", "cancellation reason already exists or conflicts",
			"failed to create cancellation reason")
		return
	}
	auditSuccess(c, h.auditor, "catalog.cancellation_reason.create", "cancellation_reason", created.ID, map[string]any{
		"code": created.Code, "region_id": created.RegionID, "reason": req.Reason,
	})
	c.JSON(http.StatusCreated, AdminCancellationReasonResponse{CancellationReason: *created})
}

// AdminVersionCancellationReason godoc
//
//	@Summary		Append a new effective-dated cancellation reason version
//	@Description	Admin-only (cancellations:write) versioned reason update closing the prior active row and appending a successor in one transaction. Requires operator reason + Idempotency-Key. Audited.
//	@Tags			admin-catalog
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			Idempotency-Key	header		string							false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminCancellationReasonRequest	true	"New reason version + operator reason"
//	@Success		201				{object}	AdminCancellationReasonResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin cancellation catalog write access required"
//	@Failure		409				{object}	ErrorResponse	"Version conflict"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to version cancellation reason"
//	@Router			/api/v1/admin/cancellation-reasons/versions [post]
func (h *AdminHandler) AdminVersionCancellationReason(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanManageCancellationCatalog(actor), authzErrorMessages{
		forbidden:       "admin cancellation catalog write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "catalog.cancellation_reason.version", "cancellation_reason", "new", nil)
		return
	}
	var req adminCancellationReasonRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-cancellation-reason-version]") {
		auditFailure(c, h.auditor, "catalog.cancellation_reason.version", "cancellation_reason", "new",
			errors.New("malformed request body"), nil)
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "catalog.cancellation_reason.version", "cancellation_reason", "new",
			errors.New("missing operator reason or idempotency key"), nil)
		return
	}
	if h.cancellations == nil {
		err := errors.New("cancellation service is not configured")
		auditFailure(c, h.auditor, "catalog.cancellation_reason.version", "cancellation_reason", "new", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to version cancellation reason", err)
		return
	}
	created, err := h.cancellations.VersionCancellationReason(c.Request.Context(), cancellationReasonFromRequest(req))
	if err != nil {
		auditFailure(c, h.auditor, "catalog.cancellation_reason.version", "cancellation_reason", "new", err,
			map[string]any{"reason": req.Reason, "code": req.Code})
		writeAdminError(c, err, "cancellation reason not found", "cancellation reason version conflicts",
			"failed to version cancellation reason")
		return
	}
	auditSuccess(c, h.auditor, "catalog.cancellation_reason.version", "cancellation_reason", created.ID, map[string]any{
		"code": created.Code, "region_id": created.RegionID, "reason": req.Reason,
	})
	c.JSON(http.StatusCreated, AdminCancellationReasonResponse{CancellationReason: *created})
}

// AdminArchiveCancellationReason godoc
//
//	@Summary		Archive a cancellation reason
//	@Description	Admin-only (cancellations:write) archive closing the active reason row at the archive timestamp. Requires operator reason + Idempotency-Key. Audited.
//	@Tags			admin-catalog
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id				path		string				true	"Cancellation reason ID (UUID)"
//	@Param			Idempotency-Key	header		string				false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminArchiveRequest	true	"Operator reason"
//	@Success		200				{object}	AdminCancellationReasonResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin cancellation catalog write access required"
//	@Failure		409				{object}	ErrorResponse	"Reason cannot be archived (already archived or unknown)"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to archive cancellation reason"
//	@Router			/api/v1/admin/cancellation-reasons/{id}/archive [post]
func (h *AdminHandler) AdminArchiveCancellationReason(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanManageCancellationCatalog(actor), authzErrorMessages{
		forbidden:       "admin cancellation catalog write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "catalog.cancellation_reason.archive", "cancellation_reason", c.Param("id"), nil)
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if !uuidRE.MatchString(id) {
		err := fmt.Errorf("invalid cancellation reason id %q", id)
		auditFailure(c, h.auditor, "catalog.cancellation_reason.archive", "cancellation_reason", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid cancellation reason id", err)
		return
	}
	var req adminArchiveRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-cancellation-reason-archive]") {
		auditFailure(c, h.auditor, "catalog.cancellation_reason.archive", "cancellation_reason", id,
			errors.New("malformed request body"), nil)
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "catalog.cancellation_reason.archive", "cancellation_reason", id,
			errors.New("missing operator reason or idempotency key"), nil)
		return
	}
	if h.cancellations == nil {
		err := errors.New("cancellation service is not configured")
		auditFailure(c, h.auditor, "catalog.cancellation_reason.archive", "cancellation_reason", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to archive cancellation reason", err)
		return
	}
	archived, err := h.cancellations.ArchiveCancellationReason(c.Request.Context(), id, time.Now().UTC())
	if err != nil {
		auditFailure(c, h.auditor, "catalog.cancellation_reason.archive", "cancellation_reason", id, err,
			map[string]any{"reason": req.Reason})
		writeAdminError(c, err, "cancellation reason not found", "cancellation reason cannot be archived",
			"failed to archive cancellation reason")
		return
	}
	auditSuccess(c, h.auditor, "catalog.cancellation_reason.archive", "cancellation_reason", id, map[string]any{
		"code": archived.Code, "reason": req.Reason,
	})
	c.JSON(http.StatusOK, AdminCancellationReasonResponse{CancellationReason: *archived})
}

// AdminCreateCancellationFeePolicy godoc
//
//	@Summary		Create a new cancellation fee policy version
//	@Description	Admin-only (cancellations:write) creates a new effective-dated region policy (closing the prior active version for the same key) with integer-minor amounts and region-currency validation. Requires operator reason + Idempotency-Key. Audited.
//	@Tags			admin-catalog
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			Idempotency-Key	header		string								false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminCancellationFeePolicyRequest	true	"Fee policy config + operator reason"
//	@Success		201				{object}	AdminCancellationFeePolicyResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin cancellation catalog write access required"
//	@Failure		409				{object}	ErrorResponse	"Policy conflict"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to create cancellation fee policy"
//	@Router			/api/v1/admin/cancellation-fee-policies [post]
func (h *AdminHandler) AdminCreateCancellationFeePolicy(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanManageCancellationCatalog(actor), authzErrorMessages{
		forbidden:       "admin cancellation catalog write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "catalog.cancellation_fee_policy.create", "cancellation_fee_policy", "new", nil)
		return
	}
	var req adminCancellationFeePolicyRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-cancellation-policy]") {
		auditFailure(c, h.auditor, "catalog.cancellation_fee_policy.create", "cancellation_fee_policy", "new",
			errors.New("malformed request body"), nil)
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "catalog.cancellation_fee_policy.create", "cancellation_fee_policy", "new",
			errors.New("missing operator reason or idempotency key"), nil)
		return
	}
	if h.cancellations == nil {
		err := errors.New("cancellation service is not configured")
		auditFailure(c, h.auditor, "catalog.cancellation_fee_policy.create", "cancellation_fee_policy", "new", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to create cancellation fee policy", err)
		return
	}
	created, err := h.cancellations.CreateCancellationFeePolicy(c.Request.Context(), cancellationFeePolicyFromRequest(req))
	if err != nil {
		auditFailure(c, h.auditor, "catalog.cancellation_fee_policy.create", "cancellation_fee_policy", "new", err,
			map[string]any{"reason": req.Reason, "region_id": req.RegionID, "code": req.Code})
		writeAdminError(c, err, "cancellation fee policy not found", "cancellation fee policy conflicts",
			"failed to create cancellation fee policy")
		return
	}
	auditSuccess(c, h.auditor, "catalog.cancellation_fee_policy.create", "cancellation_fee_policy", created.ID, map[string]any{
		"region_id": created.RegionID, "code": created.Code, "currency": created.Currency,
		"fee_type": created.FeeType, "reason": req.Reason,
	})
	c.JSON(http.StatusCreated, AdminCancellationFeePolicyResponse{CancellationFeePolicy: *created})
}

// AdminArchiveCancellationFeePolicy godoc
//
//	@Summary		Archive a cancellation fee policy
//	@Description	Admin-only (cancellations:write) archive closing the effective policy at the archive timestamp. Requires operator reason + Idempotency-Key. Audited.
//	@Tags			admin-catalog
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id				path		string				true	"Cancellation fee policy ID (UUID)"
//	@Param			Idempotency-Key	header		string				false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminArchiveRequest	true	"Operator reason"
//	@Success		200				{object}	AdminCancellationFeePolicyResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin cancellation catalog write access required"
//	@Failure		409				{object}	ErrorResponse	"Policy cannot be archived (already archived or unknown)"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to archive cancellation fee policy"
//	@Router			/api/v1/admin/cancellation-fee-policies/{id}/archive [post]
func (h *AdminHandler) AdminArchiveCancellationFeePolicy(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanManageCancellationCatalog(actor), authzErrorMessages{
		forbidden:       "admin cancellation catalog write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "catalog.cancellation_fee_policy.archive", "cancellation_fee_policy", c.Param("id"), nil)
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if !uuidRE.MatchString(id) {
		err := fmt.Errorf("invalid cancellation fee policy id %q", id)
		auditFailure(c, h.auditor, "catalog.cancellation_fee_policy.archive", "cancellation_fee_policy", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid cancellation fee policy id", err)
		return
	}
	var req adminArchiveRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-cancellation-policy-archive]") {
		auditFailure(c, h.auditor, "catalog.cancellation_fee_policy.archive", "cancellation_fee_policy", id,
			errors.New("malformed request body"), nil)
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "catalog.cancellation_fee_policy.archive", "cancellation_fee_policy", id,
			errors.New("missing operator reason or idempotency key"), nil)
		return
	}
	if h.cancellations == nil {
		err := errors.New("cancellation service is not configured")
		auditFailure(c, h.auditor, "catalog.cancellation_fee_policy.archive", "cancellation_fee_policy", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to archive cancellation fee policy", err)
		return
	}
	archived, err := h.cancellations.ArchiveCancellationFeePolicy(c.Request.Context(), id, time.Now().UTC())
	if err != nil {
		auditFailure(c, h.auditor, "catalog.cancellation_fee_policy.archive", "cancellation_fee_policy", id, err,
			map[string]any{"reason": req.Reason})
		writeAdminError(c, err, "cancellation fee policy not found", "cancellation fee policy cannot be archived",
			"failed to archive cancellation fee policy")
		return
	}
	auditSuccess(c, h.auditor, "catalog.cancellation_fee_policy.archive", "cancellation_fee_policy", id, map[string]any{
		"region_id": archived.RegionID, "code": archived.Code, "reason": req.Reason,
	})
	c.JSON(http.StatusOK, AdminCancellationFeePolicyResponse{CancellationFeePolicy: *archived})
}

// AdminPromotionView is the admin promotion catalog projection. CurrentUses and
// archive timestamps are included for operations; no redemption PII or
// idempotency keys are exposed.
type AdminPromotionView struct {
	ID                   string     `json:"id"`
	Code                 string     `json:"code"`
	Slug                 string     `json:"slug"`
	Name                 string     `json:"name"`
	Description          string     `json:"description"`
	RegionID             string     `json:"region_id"`
	Currency             string     `json:"currency"`
	DiscountType         string     `json:"discount_type" enums:"fixed_cents,percentage_bps"`
	DiscountCents        int64      `json:"discount_cents"`
	DiscountBps          int        `json:"discount_bps"`
	MaxDiscountCents     int64      `json:"max_discount_cents"`
	MinFareCents         int64      `json:"min_fare_cents"`
	EligibleVehicleTypes []string   `json:"eligible_vehicle_types"`
	NewRidersOnly        bool       `json:"new_riders_only"`
	EffectiveFrom        time.Time  `json:"effective_from"`
	EffectiveTo          *time.Time `json:"effective_to"`
	Active               bool       `json:"active"`
	ArchivedAt           *time.Time `json:"archived_at,omitempty"`
	MaxRedemptions       int        `json:"max_redemptions"`
	PerRiderLimit        int        `json:"per_rider_limit"`
	CurrentUses          int        `json:"current_uses"`
	CreatedAt            time.Time  `json:"created_at"`
	UpdatedAt            time.Time  `json:"updated_at"`
}

type AdminPromotionListResponse struct {
	Promotions []AdminPromotionView `json:"promotions"`
	NextCursor string               `json:"next_cursor,omitempty"`
}

type AdminPromotionResponse struct {
	Promotion AdminPromotionView `json:"promotion"`
}

type adminPromotionRequest struct {
	Code                 string     `json:"code"`
	Slug                 string     `json:"slug"`
	Name                 string     `json:"name"`
	Description          string     `json:"description"`
	RegionID             string     `json:"region_id"`
	Currency             string     `json:"currency"`
	DiscountType         string     `json:"discount_type"`
	DiscountCents        int64      `json:"discount_cents"`
	DiscountBps          int        `json:"discount_bps"`
	MaxDiscountCents     int64      `json:"max_discount_cents"`
	MinFareCents         int64      `json:"min_fare_cents"`
	EligibleVehicleTypes []string   `json:"eligible_vehicle_types"`
	NewRidersOnly        bool       `json:"new_riders_only"`
	EffectiveFrom        *time.Time `json:"effective_from"`
	EffectiveTo          *time.Time `json:"effective_to"`
	Active               *bool      `json:"active"`
	MaxRedemptions       int        `json:"max_redemptions"`
	PerRiderLimit        int        `json:"per_rider_limit"`
	Reason               string     `json:"reason"`
	IdempotencyKey       string     `json:"idempotency_key"`
}

func adminPromotionView(p *model.Promotion) AdminPromotionView {
	vehicles := []string(p.EligibleVehicleTypes)
	if vehicles == nil {
		vehicles = []string{}
	}
	return AdminPromotionView{
		ID: p.ID, Code: p.Code, Slug: p.Slug, Name: p.Name, Description: p.Description,
		RegionID: p.RegionID, Currency: p.Currency, DiscountType: p.DiscountType,
		DiscountCents: p.DiscountCents, DiscountBps: p.DiscountBps,
		MaxDiscountCents: p.MaxDiscountCents, MinFareCents: p.MinFareCents,
		EligibleVehicleTypes: vehicles, NewRidersOnly: p.NewRidersOnly,
		EffectiveFrom: p.EffectiveFrom, EffectiveTo: p.EffectiveTo,
		Active: p.Active, ArchivedAt: p.ArchivedAt, MaxRedemptions: p.MaxRedemptions,
		PerRiderLimit: p.PerRiderLimit, CurrentUses: p.CurrentUses,
		CreatedAt: p.CreatedAt, UpdatedAt: p.UpdatedAt,
	}
}

func promotionFromAdminRequest(req adminPromotionRequest, base *model.Promotion) *model.Promotion {
	out := &model.Promotion{
		Code: req.Code, Slug: req.Slug, Name: req.Name, Description: req.Description,
		RegionID: req.RegionID, Currency: req.Currency, DiscountType: req.DiscountType,
		DiscountCents: req.DiscountCents, DiscountBps: req.DiscountBps,
		MaxDiscountCents: req.MaxDiscountCents, MinFareCents: req.MinFareCents,
		EligibleVehicleTypes: pq.StringArray(append([]string(nil), req.EligibleVehicleTypes...)),
		NewRidersOnly:        req.NewRidersOnly,
		EffectiveTo:          req.EffectiveTo,
		Active:               true,
		MaxRedemptions:       req.MaxRedemptions,
		PerRiderLimit:        req.PerRiderLimit,
	}
	if req.Active != nil {
		out.Active = *req.Active
	}
	if req.EffectiveFrom != nil && !req.EffectiveFrom.IsZero() {
		out.EffectiveFrom = req.EffectiveFrom.UTC()
	}
	if base != nil {
		out.ID = base.ID
		out.CreatedAt = base.CreatedAt
		out.UpdatedAt = base.UpdatedAt
		out.CurrentUses = base.CurrentUses
		out.ArchivedAt = base.ArchivedAt
		if req.Active == nil {
			out.Active = base.Active
		}
		if out.EffectiveFrom.IsZero() {
			out.EffectiveFrom = base.EffectiveFrom
		}
	}
	return out
}

func writeAdminPromotionError(c *gin.Context, err error, internal string) {
	var verr *service.ValidationError
	if errors.As(err, &verr) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", verr.Message, err)
		return
	}
	switch {
	case errors.Is(err, repository.ErrInvalidAdminCursor):
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid cursor", err)
	case errors.Is(err, model.ErrPromotionNotFound), errors.Is(err, repository.ErrNotFound):
		fail(c, http.StatusNotFound, "NOT_FOUND", "promotion not found", err)
	case errors.Is(err, model.ErrPromotionInvalidConfig), errors.Is(err, model.ErrPromotionInvalidRequest):
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid promotion configuration", err)
	case errors.Is(err, repository.ErrConflict), errors.Is(err, model.ErrPromotionIdempotencyConflict):
		fail(c, http.StatusConflict, "CONFLICT", "promotion already exists or conflicts", err)
	case errors.Is(err, model.ErrPromotionInactive), errors.Is(err, model.ErrPromotionExpired),
		errors.Is(err, model.ErrPromotionNotStarted), errors.Is(err, model.ErrPromotionRegionMismatch),
		errors.Is(err, model.ErrPromotionCurrencyMismatch), errors.Is(err, model.ErrPromotionVehicleIneligible):
		fail(c, http.StatusConflict, "CONFLICT", "promotion cannot be changed", err)
	default:
		fail(c, http.StatusInternalServerError, "INTERNAL", internal, err)
	}
}

// AdminListPromotions godoc
//
//	@Summary		List promotions for admin/support operations
//	@Description	Scoped admin/support read (promotions:read or promotions:write) of all promotion catalog rows including inactive/archived, with bounded filters and cursor pagination newest-first. Audited.
//	@Tags			admin-catalog
//	@Produce		json
//	@Security		BearerAuth
//	@Param			region_id	query		string	false	"Region scope (exact match)"
//	@Param			code		query		string	false	"Exact promo code lookup (case-insensitive)"
//	@Param			active		query		bool	false	"Filter by active flag"
//	@Param			cursor		query		string	false	"Opaque keyset cursor from next_cursor"
//	@Param			limit		query		int		false	"Page size (default 50, max 200)"	default(50)
//	@Success		200			{object}	AdminPromotionListResponse
//	@Failure		401			{object}	ErrorResponse	"Authentication required"
//	@Failure		403			{object}	ErrorResponse	"Admin/support promotion access required"
//	@Failure		422			{object}	ErrorResponse	"Validation error"
//	@Failure		500			{object}	ErrorResponse	"Failed to load promotions"
//	@Router			/api/v1/admin/promotions [get]
func (h *AdminHandler) AdminListPromotions(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAdminPromotions(actor), authzErrorMessages{
		forbidden:       "admin/support promotion access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "promotion.admin.list", "promotion", "list", nil)
		return
	}
	if !globalFeatureEnabled(h.featureFlags, features.FeaturePromotions) {
		fail(c, http.StatusNotFound, "NOT_FOUND", "promotions are not available", nil)
		return
	}
	repo := h.adminPromotions()
	if repo == nil {
		err := errors.New("admin promotion repository is not configured")
		auditFailure(c, h.auditor, "promotion.admin.list", "promotion", "list", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load promotions", err)
		return
	}
	var filter repository.AdminPromotionFilter
	filter.RegionID = strings.TrimSpace(c.Query("region_id"))
	filter.Code = strings.TrimSpace(c.Query("code"))
	if raw := strings.TrimSpace(c.Query("active")); raw != "" {
		active, err := strconv.ParseBool(raw)
		if err != nil {
			auditFailure(c, h.auditor, "promotion.admin.list", "promotion", "list", err, nil)
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "active must be a boolean", err)
			return
		}
		filter.Active = &active
	}
	limit, err := parseAdminLimit(c)
	if err != nil {
		auditFailure(c, h.auditor, "promotion.admin.list", "promotion", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	filter.Limit = limit
	filter.Cursor = strings.TrimSpace(c.Query("cursor"))
	page, err := repo.ListPromotionsForAdmin(c.Request.Context(), filter)
	if err != nil {
		auditFailure(c, h.auditor, "promotion.admin.list", "promotion", "list", err, nil)
		writeAdminPromotionError(c, err, "failed to load promotions")
		return
	}
	views := make([]AdminPromotionView, 0, len(page.Promotions))
	for i := range page.Promotions {
		views = append(views, adminPromotionView(&page.Promotions[i]))
	}
	auditSuccess(c, h.auditor, "promotion.admin.list", "promotion", "list", map[string]any{
		"region_id": filter.RegionID, "limit": filter.Limit,
		"has_cursor": filter.Cursor != "", "result_count": len(views),
	})
	c.JSON(http.StatusOK, AdminPromotionListResponse{Promotions: views, NextCursor: page.NextCursor})
}

// AdminGetPromotion godoc
//
//	@Summary		Inspect a promotion for admin/support operations
//	@Description	Scoped admin/support read of one promotion catalog row including inactive/archived state. Unknown ids are 404. Audited.
//	@Tags			admin-catalog
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id	path		string	true	"Promotion ID (UUID)"
//	@Success		200	{object}	AdminPromotionResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Admin/support promotion access required"
//	@Failure		404	{object}	ErrorResponse	"Promotion not found"
//	@Failure		422	{object}	ErrorResponse	"Invalid promotion id"
//	@Failure		500	{object}	ErrorResponse	"Failed to load promotion"
//	@Router			/api/v1/admin/promotions/{id} [get]
func (h *AdminHandler) AdminGetPromotion(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAdminPromotions(actor), authzErrorMessages{
		forbidden:       "admin/support promotion access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "promotion.admin.read", "promotion", c.Param("id"), nil)
		return
	}
	if !globalFeatureEnabled(h.featureFlags, features.FeaturePromotions) {
		fail(c, http.StatusNotFound, "NOT_FOUND", "promotions are not available", nil)
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if !uuidRE.MatchString(id) {
		err := fmt.Errorf("invalid promotion id %q", id)
		auditFailure(c, h.auditor, "promotion.admin.read", "promotion", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid promotion id", err)
		return
	}
	repo := h.adminPromotions()
	if repo == nil {
		err := errors.New("admin promotion repository is not configured")
		auditFailure(c, h.auditor, "promotion.admin.read", "promotion", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load promotion", err)
		return
	}
	promotion, err := repo.FindPromotionByID(c.Request.Context(), id)
	if err != nil {
		auditFailure(c, h.auditor, "promotion.admin.read", "promotion", id, err, nil)
		writeAdminPromotionError(c, err, "failed to load promotion")
		return
	}
	auditSuccess(c, h.auditor, "promotion.admin.read", "promotion", id, map[string]any{
		"code": promotion.Code, "active": promotion.Active,
	})
	c.JSON(http.StatusOK, AdminPromotionResponse{Promotion: adminPromotionView(promotion)})
}

// AdminCreatePromotion godoc
//
//	@Summary		Create a promotion
//	@Description	Admin-only (promotions:write) creation via the validated promotion service hook. Requires operator reason + Idempotency-Key; money is integer cents/bps and currency must match the region. Audited.
//	@Tags			admin-catalog
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			Idempotency-Key	header		string					false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminPromotionRequest	true	"Promotion config + operator reason"
//	@Success		201				{object}	AdminPromotionResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin promotion write access required"
//	@Failure		409				{object}	ErrorResponse	"Promotion code already exists or conflicts"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to create promotion"
//	@Router			/api/v1/admin/promotions [post]
func (h *AdminHandler) AdminCreatePromotion(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanManageAdminPromotions(actor), authzErrorMessages{
		forbidden:       "admin promotion write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "promotion.admin.create", "promotion", "new", nil)
		return
	}
	if !globalFeatureEnabled(h.featureFlags, features.FeaturePromotions) {
		fail(c, http.StatusNotFound, "NOT_FOUND", "promotions are not available", nil)
		return
	}
	var req adminPromotionRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-promotions]") {
		auditFailure(c, h.auditor, "promotion.admin.create", "promotion", "new",
			errors.New("malformed request body"), nil)
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "promotion.admin.create", "promotion", "new",
			errors.New("missing operator reason or idempotency key"), nil)
		return
	}
	if h.promotionService == nil {
		err := errors.New("promotion service is not configured")
		auditFailure(c, h.auditor, "promotion.admin.create", "promotion", "new", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to create promotion", err)
		return
	}
	created, err := h.promotionService.CreatePromotion(c.Request.Context(), promotionFromAdminRequest(req, nil))
	if err != nil {
		auditFailure(c, h.auditor, "promotion.admin.create", "promotion", "new", err,
			map[string]any{"code": req.Code, "reason": req.Reason})
		writeAdminPromotionError(c, err, "failed to create promotion")
		return
	}
	auditSuccess(c, h.auditor, "promotion.admin.create", "promotion", created.ID, map[string]any{
		"code": created.Code, "region_id": created.RegionID, "reason": req.Reason,
	})
	c.JSON(http.StatusCreated, AdminPromotionResponse{Promotion: adminPromotionView(created)})
}

// AdminUpdatePromotion godoc
//
//	@Summary		Update a promotion
//	@Description	Admin-only (promotions:write) edit via the validated promotion service hook; redemption history is never mutated. Requires operator reason + Idempotency-Key. Audited.
//	@Tags			admin-catalog
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id				path		string					true	"Promotion ID (UUID)"
//	@Param			Idempotency-Key	header		string					false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminPromotionRequest	true	"Promotion config + operator reason"
//	@Success		200				{object}	AdminPromotionResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin promotion write access required"
//	@Failure		404				{object}	ErrorResponse	"Promotion not found"
//	@Failure		409				{object}	ErrorResponse	"Promotion conflict"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to update promotion"
//	@Router			/api/v1/admin/promotions/{id} [put]
func (h *AdminHandler) AdminUpdatePromotion(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanManageAdminPromotions(actor), authzErrorMessages{
		forbidden:       "admin promotion write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "promotion.admin.update", "promotion", c.Param("id"), nil)
		return
	}
	if !globalFeatureEnabled(h.featureFlags, features.FeaturePromotions) {
		fail(c, http.StatusNotFound, "NOT_FOUND", "promotions are not available", nil)
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if !uuidRE.MatchString(id) {
		err := fmt.Errorf("invalid promotion id %q", id)
		auditFailure(c, h.auditor, "promotion.admin.update", "promotion", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid promotion id", err)
		return
	}
	var req adminPromotionRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-promotions-update]") {
		auditFailure(c, h.auditor, "promotion.admin.update", "promotion", id,
			errors.New("malformed request body"), nil)
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "promotion.admin.update", "promotion", id,
			errors.New("missing operator reason or idempotency key"), nil)
		return
	}
	if h.promotionService == nil {
		err := errors.New("promotion service is not configured")
		auditFailure(c, h.auditor, "promotion.admin.update", "promotion", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update promotion", err)
		return
	}
	repo := h.adminPromotions()
	if repo == nil {
		err := errors.New("admin promotion repository is not configured")
		auditFailure(c, h.auditor, "promotion.admin.update", "promotion", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update promotion", err)
		return
	}
	existing, err := repo.FindPromotionByID(c.Request.Context(), id)
	if err != nil {
		auditFailure(c, h.auditor, "promotion.admin.update", "promotion", id, err, nil)
		writeAdminPromotionError(c, err, "failed to update promotion")
		return
	}
	updated, err := h.promotionService.UpdatePromotion(c.Request.Context(), promotionFromAdminRequest(req, existing))
	if err != nil {
		auditFailure(c, h.auditor, "promotion.admin.update", "promotion", id, err,
			map[string]any{"reason": req.Reason})
		writeAdminPromotionError(c, err, "failed to update promotion")
		return
	}
	auditSuccess(c, h.auditor, "promotion.admin.update", "promotion", id, map[string]any{
		"code": updated.Code, "active": updated.Active, "reason": req.Reason,
	})
	c.JSON(http.StatusOK, AdminPromotionResponse{Promotion: adminPromotionView(updated)})
}

// AdminArchivePromotion godoc
//
//	@Summary		Archive a promotion
//	@Description	Admin-only (promotions:write) soft-archive via the promotion service hook; archived promotions fail closed on list/apply. Requires operator reason + Idempotency-Key. Audited.
//	@Tags			admin-catalog
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id				path		string				true	"Promotion ID (UUID)"
//	@Param			Idempotency-Key	header		string				false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminArchiveRequest	true	"Operator reason"
//	@Success		200				{object}	AdminPromotionResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin promotion write access required"
//	@Failure		404				{object}	ErrorResponse	"Promotion not found"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to archive promotion"
//	@Router			/api/v1/admin/promotions/{id}/archive [post]
func (h *AdminHandler) AdminArchivePromotion(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanManageAdminPromotions(actor), authzErrorMessages{
		forbidden:       "admin promotion write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "promotion.admin.archive", "promotion", c.Param("id"), nil)
		return
	}
	if !globalFeatureEnabled(h.featureFlags, features.FeaturePromotions) {
		fail(c, http.StatusNotFound, "NOT_FOUND", "promotions are not available", nil)
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if !uuidRE.MatchString(id) {
		err := fmt.Errorf("invalid promotion id %q", id)
		auditFailure(c, h.auditor, "promotion.admin.archive", "promotion", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid promotion id", err)
		return
	}
	var req adminArchiveRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-promotions-archive]") {
		auditFailure(c, h.auditor, "promotion.admin.archive", "promotion", id,
			errors.New("malformed request body"), nil)
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "promotion.admin.archive", "promotion", id,
			errors.New("missing operator reason or idempotency key"), nil)
		return
	}
	if h.promotionService == nil {
		err := errors.New("promotion service is not configured")
		auditFailure(c, h.auditor, "promotion.admin.archive", "promotion", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to archive promotion", err)
		return
	}
	archived, err := h.promotionService.ArchivePromotion(c.Request.Context(), id)
	if err != nil {
		auditFailure(c, h.auditor, "promotion.admin.archive", "promotion", id, err,
			map[string]any{"reason": req.Reason})
		writeAdminPromotionError(c, err, "failed to archive promotion")
		return
	}
	auditSuccess(c, h.auditor, "promotion.admin.archive", "promotion", id, map[string]any{
		"code": archived.Code, "reason": req.Reason,
	})
	c.JSON(http.StatusOK, AdminPromotionResponse{Promotion: adminPromotionView(archived)})
}
