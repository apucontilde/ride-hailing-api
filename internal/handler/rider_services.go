package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

const (
	maxPaymentMethodBodyBytes = 64 * 1024
	maxPreferencesBytes       = 16 * 1024
	maxTipAmountMajor         = int64(10000)
	maxTipBodyBytes           = 64 * 1024
)

// bindStrictJSON decodes a JSON body while rejecting unknown fields (e.g. a
// card number or CVV a client must never send here) and out-of-range payloads.
// Validation-style failures answer 422 VALIDATION_ERROR naming the public
// field; malformed JSON stays a 400 BAD_REQUEST, matching bindJSON.
func bindStrictJSON(c *gin.Context, dst any, maxBytes int64, logCtx string) bool {
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, maxBytes+1))
	if err != nil {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed request body",
			fmt.Errorf("%s read body: %w", logCtx, err))
		return false
	}
	if int64(len(body)) > maxBytes {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Request body too large",
			fmt.Errorf("%s body exceeds %d bytes", logCtx, maxBytes))
		return false
	}

	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		var typeErr *json.UnmarshalTypeError
		if errors.As(err, &typeErr) {
			field := typeErr.Field
			if field != "" {
				fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid "+field,
					fmt.Errorf("%s %w", logCtx, err))
				return false
			}
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid request body",
				fmt.Errorf("%s %w", logCtx, err))
			return false
		}
		if field := unknownJSONField(err); field != "" {
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid "+field,
				fmt.Errorf("%s %w", logCtx, err))
			return false
		}
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed request body",
			fmt.Errorf("%s %w", logCtx, err))
		return false
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed request body",
			fmt.Errorf("%s trailing data: %v", logCtx, err))
		return false
	}
	return true
}

func unknownJSONField(err error) string {
	const prefix = "json: unknown field "
	if err == nil || !strings.HasPrefix(err.Error(), prefix) {
		return ""
	}
	return strings.Trim(strings.TrimPrefix(err.Error(), prefix), `"`)
}

type paymentMethodRequest struct {
	MethodType string `json:"method_type"`
	Brand      string `json:"brand"`
	Last4      string `json:"last4"`
	ExpMonth   *int   `json:"exp_month"`
	ExpYear    *int   `json:"exp_year"`
}

func isFourDigits(s string) bool {
	if len(s) != 4 {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// paymentMethodValidationError is the single error type returned by
// validatePaymentMethodRequest. Message is the public 422 text; cause carries
// the server-side detail (never sent to the client) attached to fail().
type paymentMethodValidationError struct {
	Message string
	cause   error
}

func (e *paymentMethodValidationError) Error() string { return e.Message }
func (e *paymentMethodValidationError) Unwrap() error { return e.cause }

func invalidPaymentMethod(message string, cause error) *paymentMethodValidationError {
	return &paymentMethodValidationError{Message: message, cause: cause}
}

// validatePaymentMethodRequest enforces the safe-metadata contract: card
// last4 must be exactly 4 digits and the card expiry month must not precede
// the current UTC month (a card is valid through the end of its expiry month);
// wallet accepts optional metadata but still validates any provided value. Full
// PAN/CVV/provider secrets have no request fields at all.
func validatePaymentMethodRequest(req *paymentMethodRequest) (model.PaymentMethod, *paymentMethodValidationError) {
	var pm model.PaymentMethod
	methodType := strings.TrimSpace(req.MethodType)
	if methodType == "" {
		return pm, invalidPaymentMethod("method_type is required", fmt.Errorf("[payment-methods] missing method_type"))
	}
	if methodType != "card" && methodType != "wallet" {
		return pm, invalidPaymentMethod("Invalid method_type", fmt.Errorf("[payment-methods] invalid method_type=%q", req.MethodType))
	}

	brand := strings.TrimSpace(req.Brand)
	if utf8.RuneCountInString(brand) > 32 {
		return pm, invalidPaymentMethod("Invalid brand", fmt.Errorf("[payment-methods] brand exceeds 32 characters"))
	}
	last4 := strings.TrimSpace(req.Last4)
	now := time.Now().UTC()
	nowYear := now.Year()

	if methodType == "card" {
		if !isFourDigits(last4) {
			return pm, invalidPaymentMethod("Invalid last4", fmt.Errorf("[payment-methods] card last4 must be exactly 4 digits"))
		}
		if req.ExpMonth == nil || *req.ExpMonth < 1 || *req.ExpMonth > 12 {
			return pm, invalidPaymentMethod("Invalid exp_month", fmt.Errorf("[payment-methods] card exp_month must be 1..12"))
		}
		if req.ExpYear == nil || *req.ExpYear < nowYear {
			return pm, invalidPaymentMethod("Invalid exp_year", fmt.Errorf("[payment-methods] card exp_year must be %d or later", nowYear))
		}
		if !CardExpiryValid(*req.ExpMonth, *req.ExpYear, now) {
			return pm, invalidPaymentMethod("Invalid expiry", fmt.Errorf("[payment-methods] card expiry must be current or later in UTC"))
		}
	} else {
		if last4 != "" && !isFourDigits(last4) {
			return pm, invalidPaymentMethod("Invalid last4", fmt.Errorf("[payment-methods] wallet last4 must be 4 digits when present"))
		}
		if req.ExpMonth != nil && (*req.ExpMonth < 1 || *req.ExpMonth > 12) {
			return pm, invalidPaymentMethod("Invalid exp_month", fmt.Errorf("[payment-methods] exp_month must be 1..12"))
		}
		if req.ExpYear != nil && *req.ExpYear < nowYear {
			return pm, invalidPaymentMethod("Invalid exp_year", fmt.Errorf("[payment-methods] exp_year must be %d or later", nowYear))
		}
	}

	pm.MethodType = methodType
	pm.Brand = brand
	pm.Last4 = last4
	pm.ExpMonth = req.ExpMonth
	pm.ExpYear = req.ExpYear
	return pm, nil
}

// ListPaymentMethods godoc
//
//	@Summary		List rider payment methods
//	@Description	Returns the authenticated rider's stored non-sensitive payment-method metadata, newest first. Each item carries its additive is_default flag (at most one true).
//	@Tags			rider
//	@Produce		json
//	@Security		BearerAuth
//	@Success		200	{object}	PaymentMethodListResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Rider access required"
//	@Failure		500	{object}	ErrorResponse	"Failed to load payment methods"
//	@Router			/api/v1/rider/payment-methods [get]
func (h *PlatformHandler) ListPaymentMethods(c *gin.Context) {
	if h.paymentMethods == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load payment methods",
			errors.New("payment method repository is not configured"))
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanAccessRiderSelf(actor), authzErrorMessages{
		forbidden:       "rider access required",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	methods, err := h.paymentMethods.ListByRider(actor.UserID)
	if err != nil {
		respondRepo(c, err, "", "", "failed to load payment methods")
		return
	}
	if methods == nil {
		methods = []model.PaymentMethod{}
	}
	c.JSON(http.StatusOK, PaymentMethodListResponse{PaymentMethods: methods})
}

// CreatePaymentMethod godoc
//
//	@Summary		Add a rider payment method
//	@Description	Stores safe display metadata for a card or wallet (always created with is_default: false). Full PAN/CVV/provider secrets are rejected.
//	@Tags			rider
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			body	body		paymentMethodRequest	true	"Payment method metadata"
//	@Success		201		{object}	PaymentMethodResponse
//	@Failure		400		{object}	ErrorResponse	"Malformed request body"
//	@Failure		401		{object}	ErrorResponse	"Authentication required"
//	@Failure		403		{object}	ErrorResponse	"Rider access required"
//	@Failure		422		{object}	ErrorResponse	"Validation error"
//	@Failure		500		{object}	ErrorResponse	"Failed to save payment method"
//	@Router			/api/v1/rider/payment-methods [post]
func (h *PlatformHandler) CreatePaymentMethod(c *gin.Context) {
	if h.paymentMethods == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to save payment method",
			errors.New("payment method repository is not configured"))
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanAccessRiderSelf(actor), authzErrorMessages{
		forbidden:       "rider access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "payment_method.create", "payment_method", "new", nil)
		return
	}

	var req paymentMethodRequest
	if !bindStrictJSON(c, &req, maxPaymentMethodBodyBytes, "[payment-methods]") {
		auditFailure(c, h.auditor, "payment_method.create", "payment_method", "new", errors.New("malformed request body"), nil)
		return
	}
	pm, verr := validatePaymentMethodRequest(&req)
	if verr != nil {
		auditFailure(c, h.auditor, "payment_method.create", "payment_method", "new", verr, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", verr.Message, verr)
		return
	}

	if err := h.paymentMethods.CreatePaymentMethod(actor.UserID, &pm); err != nil {
		auditFailure(c, h.auditor, "payment_method.create", "payment_method", "new", err, map[string]any{"method_type": pm.MethodType})
		respondRepo(c, err, "", "", "failed to save payment method")
		return
	}
	auditSuccess(c, h.auditor, "payment_method.create", "payment_method", pm.ID, map[string]any{
		"method_type": pm.MethodType,
		"brand":       pm.Brand,
		"last4":       pm.Last4,
	})
	c.JSON(http.StatusCreated, PaymentMethodResponse{
		Message:       "payment method added",
		PaymentMethod: pm,
	})
}

// DeletePaymentMethod godoc
//
//	@Summary		Delete a rider payment method
//	@Description	Deletes an owned payment method. Returns 409 when the method is referenced by an active ride or a pending/failed payment. Deleting the default method leaves the rider with no default (no automatic promotion).
//	@Tags			rider
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id	path		string	true	"Payment method ID (UUID)"
//	@Success		200	{object}	MessageResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Rider access required"
//	@Failure		404	{object}	ErrorResponse	"Payment method not found"
//	@Failure		409	{object}	ErrorResponse	"Payment method is used by a ride"
//	@Failure		422	{object}	ErrorResponse	"Invalid payment method id"
//	@Failure		500	{object}	ErrorResponse	"Failed to delete payment method"
//	@Router			/api/v1/rider/payment-methods/{id} [delete]
func (h *PlatformHandler) DeletePaymentMethod(c *gin.Context) {
	if h.paymentMethods == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to delete payment method",
			errors.New("payment method repository is not configured"))
		return
	}
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid payment method id",
			fmt.Errorf("[payment-methods] invalid payment method id=%q", id))
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanAccessRiderSelf(actor), authzErrorMessages{
		forbidden:       "rider access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "payment_method.delete", "payment_method", id, nil)
		return
	}
	method, err := h.paymentMethods.FindByRiderAndID(actor.UserID, id)
	if err != nil {
		auditFailure(c, h.auditor, "payment_method.delete", "payment_method", id, err, nil)
		respondRepo(c, err, "payment method not found", "payment method is used by a ride", "failed to delete payment method")
		return
	}
	if method == nil {
		err := errors.New("payment method repository returned nil method")
		auditFailure(c, h.auditor, "payment_method.delete", "payment_method", id, err, nil)
		fail(c, http.StatusNotFound, "NOT_FOUND", "payment method not found", err)
		return
	}
	if failAuthz(c, authz.CanManagePaymentMethod(actor, *method), authzErrorMessages{
		hidden:          "payment method not found",
		forbidden:       "forbidden",
		invalidState:    "payment method is not in a valid state",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "payment_method.delete", "payment_method", id, nil)
		return
	}
	if err := h.paymentMethods.DeletePaymentMethod(actor.UserID, id); err != nil {
		auditFailure(c, h.auditor, "payment_method.delete", "payment_method", id, err, nil)
		respondRepo(c, err, "payment method not found", "payment method is used by a ride", "failed to delete payment method")
		return
	}
	auditSuccess(c, h.auditor, "payment_method.delete", "payment_method", id, map[string]any{
		"method_type": method.MethodType,
		"brand":       method.Brand,
		"last4":       method.Last4,
	})
	c.JSON(http.StatusOK, MessageResponse{Message: "payment method deleted"})
}

// rejectNonEmptyBody enforces the no-body contract of SetDefaultPaymentMethod:
// an absent or empty body is accepted, while any non-empty body (including
// "{}" or malformed JSON) is rejected.
func rejectNonEmptyBody(c *gin.Context, logCtx string) error {
	if c.Request.Body == nil {
		return nil
	}
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, 1))
	if err != nil {
		return fmt.Errorf("%s read body: %w", logCtx, err)
	}
	if len(body) > 0 {
		return fmt.Errorf("%s non-empty request body is not allowed", logCtx)
	}
	return nil
}

// SetDefaultPaymentMethod godoc
//
//	@Summary		Mark a rider payment method as default
//	@Description	Marks an owned payment method as the rider's single default. No request body is accepted (absent or empty only; any non-empty body is 400 BAD_REQUEST). Requires Idempotency-Key. Repeating the same target is an idempotent no-op; choosing a different owned method atomically moves the default (last-write-wins, no expected_version/409 stale path). Deleting the default leaves no default.
//	@Tags			rider
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id				path		string	true	"Payment method ID (UUID)"
//	@Param			Idempotency-Key	header		string	true	"Idempotency key"
//	@Success		200				{object}	PaymentMethodResponse
//	@Failure		400				{object}	ErrorResponse	"Request body must be empty"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Rider access required"
//	@Failure		404				{object}	ErrorResponse	"Payment method not found"
//	@Failure		422				{object}	ErrorResponse	"Invalid payment method id or missing/invalid Idempotency-Key"
//	@Failure		500				{object}	ErrorResponse	"Failed to update default payment method"
//	@Router			/api/v1/rider/payment-methods/{id}/default [put]
func (h *PlatformHandler) SetDefaultPaymentMethod(c *gin.Context) {
	if h.paymentMethods == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update default payment method",
			errors.New("payment method repository is not configured"))
		return
	}
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid payment method id",
			fmt.Errorf("[payment-methods] invalid payment method id=%q", id))
		return
	}
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanAccessRiderSelf(actor), authzErrorMessages{
		forbidden:       "rider access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "payment_method.default", "payment_method", id, nil)
		return
	}
	if berr := rejectNonEmptyBody(c, "[payment-methods]"); berr != nil {
		auditFailure(c, h.auditor, "payment_method.default", "payment_method", id, berr, nil)
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Request body must be empty", berr)
		return
	}
	method, err := h.paymentMethods.FindByRiderAndID(actor.UserID, id)
	if err != nil {
		auditFailure(c, h.auditor, "payment_method.default", "payment_method", id, err, nil)
		if errors.Is(err, repository.ErrNotFound) {
			fail(c, http.StatusNotFound, "NOT_FOUND", "payment method not found", err)
		} else {
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update default payment method", err)
		}
		return
	}
	if method == nil {
		nilMethodErr := errors.New("payment method repository returned nil method")
		auditFailure(c, h.auditor, "payment_method.default", "payment_method", id, nilMethodErr, nil)
		fail(c, http.StatusNotFound, "NOT_FOUND", "payment method not found", nilMethodErr)
		return
	}
	if failAuthz(c, authz.CanManagePaymentMethod(actor, *method), authzErrorMessages{
		hidden:          "payment method not found",
		forbidden:       "forbidden",
		invalidState:    "payment method is not in a valid state",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "payment_method.default", "payment_method", id, nil)
		return
	}
	updated, err := h.paymentMethods.SetDefaultPaymentMethod(actor.UserID, id)
	if err != nil {
		auditFailure(c, h.auditor, "payment_method.default", "payment_method", id, err, nil)
		if errors.Is(err, repository.ErrNotFound) {
			fail(c, http.StatusNotFound, "NOT_FOUND", "payment method not found", err)
		} else {
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update default payment method", err)
		}
		return
	}
	if updated == nil {
		nilUpdatedErr := errors.New("payment method repository returned nil default method")
		auditFailure(c, h.auditor, "payment_method.default", "payment_method", id, nilUpdatedErr, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update default payment method", nilUpdatedErr)
		return
	}
	auditSuccess(c, h.auditor, "payment_method.default", "payment_method", id, map[string]any{
		"method_type": updated.MethodType,
		"brand":       updated.Brand,
		"last4":       updated.Last4,
	})
	c.JSON(http.StatusOK, PaymentMethodResponse{
		Message:       "default payment method updated",
		PaymentMethod: *updated,
	})
}

// GetPreferences godoc
//
//	@Summary		Get rider preferences
//	@Description	Returns the authenticated rider's stored preferences object; a rider with no stored preferences gets {}.
//	@Tags			rider
//	@Produce		json
//	@Security		BearerAuth
//	@Success		200	{object}	PreferencesResponse
//	@Header			200	{string}	X-Entity-Version	"Current optimistic-concurrency version of the preferences object (omitted before the first save)"
//	@Failure		500	{object}	ErrorResponse		"Failed to load preferences"
//	@Router			/api/v1/rider/me/preferences [get]
//
// A rider with no stored row gets the empty object, never null or 404.
func (h *PlatformHandler) GetPreferences(c *gin.Context) {
	if h.preferences == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load preferences",
			errors.New("preferences repository is not configured"))
		return
	}
	userValue, _ := c.Get("user_id")
	userID, _ := userValue.(string)
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanAccessSelf(actor, userID), authzErrorMessages{
		hidden:          "user not found",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	var (
		raw     json.RawMessage
		version int64
		err     error
	)
	if vrepo, ok := h.preferences.(versionedPreferencesRepository); ok {
		raw, version, err = vrepo.GetWithVersion(actor.UserID)
	} else {
		raw, err = h.preferences.Get(actor.UserID)
	}
	if err != nil {
		respondRepo(c, err, "", "", "failed to load preferences")
		return
	}
	prefs := map[string]any{}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &prefs); err != nil {
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load preferences", err)
			return
		}
	}
	if prefs == nil {
		prefs = map[string]any{}
	}
	setEntityVersionHeader(c, version)
	c.JSON(http.StatusOK, PreferencesResponse{Preferences: prefs, Version: version})
}

// PutPreferences godoc
//
//	@Summary		Store rider preferences
//	@Description	Replaces the authenticated rider's opaque preferences object (JSON object, max 16 KiB).
//	@Tags			rider
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			body				body		map[string]interface{}	true	"Preferences object"
//	@Param			X-Expected-Version	header		string					false	"Optimistic-concurrency version"
//	@Param			If-Match			header		string					false	"Optimistic-concurrency version (weak/version= forms accepted)"
//	@Param			expected_version	query		string					false	"Optimistic-concurrency version; alternative to headers"
//	@Success		200					{object}	PreferencesResponse
//	@Header			200					{string}	X-Entity-Version	"Current optimistic-concurrency version after the save"
//	@Failure		400					{object}	ErrorResponse		"Malformed request body"
//	@Failure		409					{object}	ErrorResponse		"Preferences were modified (stale version)"
//	@Failure		422					{object}	ErrorResponse		"Preferences must be a JSON object of 16 KiB or less"
//	@Failure		500					{object}	ErrorResponse		"Failed to save preferences"
//	@Router			/api/v1/rider/me/preferences [put]
//
// The preference object is opaque, but it must be a JSON object no larger than 16 KiB.
func (h *PlatformHandler) PutPreferences(c *gin.Context) {
	if h.preferences == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to save preferences",
			errors.New("preferences repository is not configured"))
		return
	}
	userValue, _ := c.Get("user_id")
	userID, _ := userValue.(string)
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanAccessSelf(actor, userID), authzErrorMessages{
		hidden:          "user not found",
		unauthenticated: "authentication required",
	}, nil) {
		return
	}
	expectedVersion, ok := parseExpectedVersion(c, nil)
	if !ok {
		return
	}

	body, err := io.ReadAll(io.LimitReader(c.Request.Body, maxPreferencesBytes+1))
	if err != nil {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed request body",
			fmt.Errorf("[preferences] read body: %w", err))
		return
	}
	if len(body) > maxPreferencesBytes {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Preferences must be 16 KiB or less",
			fmt.Errorf("[preferences] payload exceeds %d bytes", maxPreferencesBytes))
		return
	}

	var value any
	dec := json.NewDecoder(bytes.NewReader(body))
	if decodeErr := dec.Decode(&value); decodeErr != nil {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed request body",
			fmt.Errorf("[preferences] decode: %w", decodeErr))
		return
	}
	if decodeErr := dec.Decode(&struct{}{}); decodeErr != io.EOF {
		fail(c, http.StatusBadRequest, "BAD_REQUEST", "Malformed request body",
			fmt.Errorf("[preferences] trailing data: %v", decodeErr))
		return
	}
	if _, ok := value.(map[string]any); !ok {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Preferences must be a JSON object", nil)
		return
	}

	var (
		raw     json.RawMessage
		version int64
	)
	if vrepo, ok := h.preferences.(versionedPreferencesRepository); ok {
		raw, version, err = vrepo.UpsertIfVersion(actor.UserID, json.RawMessage(body), expectedVersion)
	} else {
		raw, err = h.preferences.Upsert(actor.UserID, json.RawMessage(body))
	}
	if err != nil {
		if errors.Is(err, repository.ErrStaleVersion) || errors.Is(err, repository.ErrConflict) {
			fail(c, http.StatusConflict, "CONFLICT", "preferences were modified; refresh and retry", err)
			return
		}
		respondRepo(c, err, "", "", "failed to save preferences")
		return
	}
	prefs := map[string]any{}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &prefs); err != nil {
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to save preferences", err)
			return
		}
	}
	if prefs == nil {
		prefs = map[string]any{}
	}
	setEntityVersionHeader(c, version)
	c.JSON(http.StatusOK, PreferencesResponse{Preferences: prefs, Version: version})
}
