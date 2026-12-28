package model

import "time"

const (
	VerificationChannelEmail = "email"
	VerificationChannelPhone = "phone"
)

// VerificationCode is a single-use email/phone verification challenge. Only
// the hash of the code is stored; the raw code is never persisted or logged.
type VerificationCode struct {
	ID             string     `db:"id" json:"id"`
	UserID         string     `db:"user_id" json:"user_id"`
	Channel        string     `db:"channel" json:"channel"`
	CodeHash       string     `db:"code_hash" json:"-"`
	FailedAttempts int        `db:"failed_attempts" json:"-"`
	ExpiresAt      time.Time  `db:"expires_at" json:"expires_at"`
	ConsumedAt     *time.Time `db:"consumed_at" json:"consumed_at,omitempty"`
	CreatedAt      time.Time  `db:"created_at" json:"created_at"`
}

// SocialIdentity links an external provider subject to a local user. Provider
// secrets/tokens are never stored here.
type SocialIdentity struct {
	ID        string    `db:"id" json:"id"`
	Provider  string    `db:"provider" json:"provider"`
	Subject   string    `db:"subject" json:"subject"`
	UserID    string    `db:"user_id" json:"user_id"`
	Email     string    `db:"email" json:"email"`
	CreatedAt time.Time `db:"created_at" json:"created_at"`
	UpdatedAt time.Time `db:"updated_at" json:"updated_at"`
}
