package service

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
	"time"

	"ride-hailing-api/internal/config"
)

// PaymentProviderRequest is the explicit, deadline-bounded provider adapter
// request. Money is integer minor units and IdempotencyKey is the durable
// attempt/refund key persisted before any provider call.
type PaymentProviderRequest struct {
	PaymentID         string
	AttemptID         string
	RideID            string
	RiderID           string
	PaymentMethodID   string
	IdempotencyKey    string
	ProviderReference string
	AmountCents       int64
	Currency          string
	Reason            string
}

// PaymentProviderResult is a provider outcome. FailureCode is mapped to the
// fixed public code set before persisting; FailureDetail stays server-side.
type PaymentProviderResult struct {
	ProviderReference string
	FailureCode       string
	FailureDetail     string
}

// PaymentProviderAdapter is the full external-provider seam
// (api_plans/[payments]_payment_domain_model.md): authorize, capture, refund,
// void, status lookup and webhook verification. Implementations MUST honor the
// caller's context deadline and use IdempotencyKey for retry-safe operations.
type PaymentProviderAdapter interface {
	Authorize(ctx context.Context, req PaymentProviderRequest) (PaymentProviderResult, error)
	Capture(ctx context.Context, req PaymentProviderRequest) (PaymentProviderResult, error)
	Refund(ctx context.Context, req PaymentProviderRequest) (PaymentProviderResult, error)
	Void(ctx context.Context, req PaymentProviderRequest) (PaymentProviderResult, error)
	LookupStatus(ctx context.Context, req PaymentProviderRequest) (PaymentProviderResult, error)
}

// Webhook verification errors. Handlers map all of them to a public 401
// without revealing which check failed.
var (
	ErrWebhookSignatureInvalid  = errors.New("webhook signature is invalid")
	ErrWebhookTimestampInvalid  = errors.New("webhook timestamp is outside the allowed window")
	ErrWebhookSecretUnavailable = errors.New("webhook verification is not configured")
)

// PaymentWebhookVerifier verifies a provider callback's raw body, signature
// and timestamp before any database write.
type PaymentWebhookVerifier interface {
	Verify(provider string, rawBody []byte, signature, timestamp string, now time.Time) error
}

// HMACWebhookVerifier implements the shared HMAC-SHA256 provider contract:
// signature = hex(HMAC-SHA256(secret, timestamp + "." + rawBody)). A missing
// secret fails closed; missing/bad signatures and stale timestamps are
// rejected with errors that never echo the secret.
type HMACWebhookVerifier struct {
	secret    string
	tolerance time.Duration
	now       func() time.Time
}

func NewHMACWebhookVerifier(secret string, tolerance time.Duration) *HMACWebhookVerifier {
	if tolerance <= 0 {
		tolerance = config.DefaultPaymentWebhookTolerance
	}
	return &HMACWebhookVerifier{
		secret:    strings.TrimSpace(secret),
		tolerance: tolerance,
		now:       func() time.Time { return time.Now().UTC() },
	}
}

// NewHMACWebhookVerifierFromEnv builds the verifier from PAYMENT_WEBHOOK_*.
func NewHMACWebhookVerifierFromEnv() *HMACWebhookVerifier {
	cfg := config.PaymentWebhookConfigFromEnv()
	return NewHMACWebhookVerifier(cfg.Secret, cfg.Tolerance)
}

func (v *HMACWebhookVerifier) SetClock(now func() time.Time) {
	if v != nil && now != nil {
		v.now = now
	}
}

func (v *HMACWebhookVerifier) Verify(_ string, rawBody []byte, signature, timestamp string, now time.Time) error {
	if v == nil || strings.TrimSpace(v.secret) == "" {
		return ErrWebhookSecretUnavailable
	}
	tsRaw := strings.TrimSpace(timestamp)
	sigRaw := strings.TrimSpace(signature)
	if tsRaw == "" || sigRaw == "" {
		return ErrWebhookSignatureInvalid
	}
	ts, err := strconv.ParseInt(tsRaw, 10, 64)
	if err != nil {
		return ErrWebhookTimestampInvalid
	}
	checkNow := now
	if checkNow.IsZero() {
		if v.now != nil {
			checkNow = v.now()
		} else {
			checkNow = time.Now().UTC()
		}
	}
	diff := checkNow.Unix() - ts
	if diff < 0 {
		diff = -diff
	}
	if time.Duration(diff)*time.Second > v.tolerance {
		return ErrWebhookTimestampInvalid
	}
	sigRaw = strings.TrimPrefix(strings.ToLower(sigRaw), "sha256=")
	mac := hmac.New(sha256.New, []byte(v.secret))
	mac.Write([]byte(tsRaw))
	mac.Write([]byte("."))
	mac.Write(rawBody)
	expected := mac.Sum(nil)
	provided, err := hex.DecodeString(sigRaw)
	if err != nil || len(provided) != len(expected) {
		return ErrWebhookSignatureInvalid
	}
	if !hmac.Equal(provided, expected) {
		return ErrWebhookSignatureInvalid
	}
	return nil
}

// SignWebhookBody is the matching helper for tests/fake providers.
func SignWebhookBody(secret, timestamp string, rawBody []byte) string {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(timestamp))
	mac.Write([]byte("."))
	mac.Write(rawBody)
	return hex.EncodeToString(mac.Sum(nil))
}

// ProviderAdapterProcessor adapts a PaymentProviderAdapter to the legacy
// Charge-only PaymentProcessor seam by issuing a Capture with the caller's
// context deadline and idempotency key.
type ProviderAdapterProcessor struct {
	Adapter PaymentProviderAdapter
}

func (p ProviderAdapterProcessor) Charge(ctx context.Context, req ChargeRequest) (ChargeResult, error) {
	if p.Adapter == nil {
		return ChargeResult{}, ErrPaymentProcessorUnavailable
	}
	res, err := p.Adapter.Capture(ctx, PaymentProviderRequest{
		AttemptID:       req.AttemptID,
		RideID:          req.RideID,
		RiderID:         req.RiderID,
		PaymentMethodID: req.PaymentMethodID,
		IdempotencyKey:  req.IdempotencyKey,
		AmountCents:     req.AmountCents,
		Currency:        req.Currency,
	})
	return ChargeResult{
		ProviderChargeID: res.ProviderReference,
		FailureCode:      res.FailureCode,
		FailureDetail:    res.FailureDetail,
	}, err
}
