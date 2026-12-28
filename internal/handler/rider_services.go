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

	"ride-hailing-api/internal/model"
)

const (
	maxPaymentMethodBodyBytes = 64 * 1024
	maxPreferencesBytes       = 16 * 1024
	maxTipAmount              = 10000.0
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

// validatePaymentMethodRequest enforces the safe-metadata contract: card
// last4 must be exactly 4 digits and card expiry must be present/current or
// later; wallet accepts optional metadata but still validates any provided
// value. Full PAN/CVV/provider secrets have no request fields at all.
func validatePaymentMethodRequest(req *paymentMethodRequest) (model.PaymentMethod, string, error) {
	var pm model.PaymentMethod
	methodType := strings.TrimSpace(req.MethodType)
	if methodType == "" {
		return pm, "method_type is required", fmt.Errorf("[payment-methods] missing method_type")
	}
	if methodType != "card" && methodType != "wallet" {
		return pm, "Invalid method_type", fmt.Errorf("[payment-methods] invalid method_type=%q", req.MethodType)
	}

	brand := strings.TrimSpace(req.Brand)
	if utf8.RuneCountInString(brand) > 32 {
		return pm, "Invalid brand", fmt.Errorf("[payment-methods] brand exceeds 32 characters")
	}
	last4 := strings.TrimSpace(req.Last4)
	nowYear := time.Now().UTC().Year()

	if methodType == "card" {
		if !isFourDigits(last4) {
			return pm, "Invalid last4", fmt.Errorf("[payment-methods] card last4 must be exactly 4 digits")
		}
		if req.ExpMonth == nil || *req.ExpMonth < 1 || *req.ExpMonth > 12 {
			return pm, "Invalid exp_month", fmt.Errorf("[payment-methods] card exp_month must be 1..12")
		}
		if req.ExpYear == nil || *req.ExpYear < nowYear {
			return pm, "Invalid exp_year", fmt.Errorf("[payment-methods] card exp_year must be %d or later", nowYear)
		}
	} else {
		if last4 != "" && !isFourDigits(last4) {
			return pm, "Invalid last4", fmt.Errorf("[payment-methods] wallet last4 must be 4 digits when present")
		}
		if req.ExpMonth != nil && (*req.ExpMonth < 1 || *req.ExpMonth > 12) {
			return pm, "Invalid exp_month", fmt.Errorf("[payment-methods] exp_month must be 1..12")
		}
		if req.ExpYear != nil && *req.ExpYear < nowYear {
			return pm, "Invalid exp_year", fmt.Errorf("[payment-methods] exp_year must be %d or later", nowYear)
		}
	}

	pm.MethodType = methodType
	pm.Brand = brand
	pm.Last4 = last4
	pm.ExpMonth = req.ExpMonth
	pm.ExpYear = req.ExpYear
	return pm, "", nil
}

// ListPaymentMethods serves GET /api/v1/rider/payment-methods.
func (h *PlatformHandler) ListPaymentMethods(c *gin.Context) {
	if h.paymentMethods == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load payment methods",
			errors.New("payment method repository is not configured"))
		return
	}
	userID, _ := c.Get("user_id")
	methods, err := h.paymentMethods.ListByRider(userID.(string))
	if err != nil {
		respondRepo(c, err, "", "", "failed to load payment methods")
		return
	}
	if methods == nil {
		methods = []model.PaymentMethod{}
	}
	c.JSON(http.StatusOK, gin.H{"payment_methods": methods})
}

// CreatePaymentMethod serves POST /api/v1/rider/payment-methods.
func (h *PlatformHandler) CreatePaymentMethod(c *gin.Context) {
	if h.paymentMethods == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to save payment method",
			errors.New("payment method repository is not configured"))
		return
	}
	userID, _ := c.Get("user_id")

	var req paymentMethodRequest
	if !bindStrictJSON(c, &req, maxPaymentMethodBodyBytes, "[payment-methods]") {
		return
	}
	pm, msg, cause := validatePaymentMethodRequest(&req)
	if cause != nil || msg != "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", msg, cause)
		return
	}

	if err := h.paymentMethods.CreatePaymentMethod(userID.(string), &pm); err != nil {
		respondRepo(c, err, "", "", "failed to save payment method")
		return
	}
	c.JSON(http.StatusCreated, gin.H{
		"message":        "payment method added",
		"payment_method": pm,
	})
}

// DeletePaymentMethod serves DELETE /api/v1/rider/payment-methods/:id.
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
	userID, _ := c.Get("user_id")
	if err := h.paymentMethods.DeletePaymentMethod(userID.(string), id); err != nil {
		respondRepo(c, err, "payment method not found", "payment method is used by a ride", "failed to delete payment method")
		return
	}
	c.JSON(http.StatusOK, gin.H{"message": "payment method deleted"})
}

// GetPreferences serves GET /api/v1/rider/me/preferences. A rider with no
// stored row gets the empty object, never null or 404.
func (h *PlatformHandler) GetPreferences(c *gin.Context) {
	if h.preferences == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load preferences",
			errors.New("preferences repository is not configured"))
		return
	}
	userID, _ := c.Get("user_id")
	raw, err := h.preferences.Get(userID.(string))
	if err != nil {
		respondRepo(c, err, "", "", "failed to load preferences")
		return
	}
	if len(raw) == 0 {
		raw = json.RawMessage(`{}`)
	}
	c.JSON(http.StatusOK, gin.H{"preferences": raw})
}

// PutPreferences serves PUT /api/v1/rider/me/preferences. The preference
// object is opaque, but it must be a JSON object no larger than 16 KiB.
func (h *PlatformHandler) PutPreferences(c *gin.Context) {
	if h.preferences == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to save preferences",
			errors.New("preferences repository is not configured"))
		return
	}
	userID, _ := c.Get("user_id")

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

	raw, err := h.preferences.Upsert(userID.(string), json.RawMessage(body))
	if err != nil {
		respondRepo(c, err, "", "", "failed to save preferences")
		return
	}
	if len(raw) == 0 {
		raw = json.RawMessage(`{}`)
	}
	c.JSON(http.StatusOK, gin.H{"preferences": raw})
}
