package config

import (
	"os"
	"strings"
	"time"
)

// PaymentWebhookConfig holds the provider webhook verification settings.
// Kept in its own file so payment-domain work does not collide with auth
// configuration fields.
type PaymentWebhookConfig struct {
	Secret    string
	Tolerance time.Duration
}

// DefaultPaymentWebhookTolerance bounds how old a signed webhook timestamp may
// be. Five minutes is wide enough for provider retries/clock skew while still
// rejecting stale replay attempts.
const DefaultPaymentWebhookTolerance = 5 * time.Minute

// PaymentWebhookConfigFromEnv reads PAYMENT_WEBHOOK_SECRET and
// PAYMENT_WEBHOOK_TOLERANCE. A blank/invalid secret disables webhook delivery
// (fail-closed 503); a non-positive/invalid tolerance falls back to the safe
// default.
func PaymentWebhookConfigFromEnv() PaymentWebhookConfig {
	cfg := PaymentWebhookConfig{
		Secret:    strings.TrimSpace(os.Getenv("PAYMENT_WEBHOOK_SECRET")),
		Tolerance: DefaultPaymentWebhookTolerance,
	}
	if raw := strings.TrimSpace(os.Getenv("PAYMENT_WEBHOOK_TOLERANCE")); raw != "" {
		if d, err := time.ParseDuration(raw); err == nil && d > 0 {
			cfg.Tolerance = d
		}
	}
	return cfg
}
