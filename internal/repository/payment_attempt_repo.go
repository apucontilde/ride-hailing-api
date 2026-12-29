package repository

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

// ClaimAttemptRequest asks the repository to claim the active attempt for one
// logical payment obligation (default ride_fare), or create a durable pending
// attempt and claim it. AmountCents is integer minor units; the caller converts
// the ride fare once at this boundary. Different obligations on the same ride
// (ride_fare vs cancellation_fee) have independent active-attempt slots.
type ClaimAttemptRequest struct {
	RideID          string
	RiderID         string
	PaymentMethodID *string
	AmountCents     int64
	Currency        string
	// Kind is the payment obligation kind (default ride_fare). It selects the
	// obligation whose active attempt is checked/created and, for canceled
	// rides, prevents a cancellation-fee attempt from colliding with a fare
	// attempt.
	Kind string
	// Provider optionally names the external provider adapter used for this
	// attempt; persisted so webhook/reconciliation matching stays provider-aware.
	Provider string
	// StaleBefore allows recovery of an abandoned processing attempt: an
	// existing processing attempt whose claim started at/before this instant
	// is reclaimed with the SAME attempt row and idempotency key. Zero uses the
	// repository's default claim lease (a fresh/live processing attempt always
	// conflicts).
	StaleBefore time.Time
}

// FinalizeAttemptRequest moves one claimed attempt to paid|failed and applies
// the outcome to the ride conditionally in the same transaction.
type FinalizeAttemptRequest struct {
	AttemptID        string
	Status           string
	ProviderChargeID string
	FailureCode      string
	FailureDetail    string
	FinishedAt       time.Time
}

// PaymentAttemptRepository is the durable payment-attempt domain boundary
// (api_plans/STATUS.md [payments]). Every operation is
// CAS-guarded so concurrent completion/retry callers cannot start two provider
// charges for one active attempt.
type PaymentAttemptRepository interface {
	// ClaimAttempt returns the ride's active attempt (claiming pending →
	// processing, or reclaiming a stale processing attempt with the same key),
	// or creates and claims a new attempt. It returns ErrPaymentAttemptInProgress
	// when a fresh active attempt already exists.
	ClaimAttempt(ctx context.Context, req ClaimAttemptRequest) (*model.PaymentAttempt, error)
	// FinalizeAttempt CAS-transitions processing → paid|failed and updates the
	// ride's payment lifecycle conditionally (a stale attempt cannot overwrite
	// a later payment-method reset). ErrPaymentAttemptConflict means the
	// attempt was no longer in processing.
	FinalizeAttempt(ctx context.Context, req FinalizeAttemptRequest) (*model.PaymentAttempt, error)
	// FindAttemptsByRide returns the ride's attempts newest-first.
	FindAttemptsByRide(ctx context.Context, rideID string) ([]model.PaymentAttempt, error)
	// LatestAttempt returns the newest attempt for a ride, or ErrNotFound.
	LatestAttempt(ctx context.Context, rideID string) (*model.PaymentAttempt, error)
}

var _ PaymentAttemptRepository = (*PaymentAttemptRepo)(nil)

type PaymentAttemptRepo struct {
	db *sqlx.DB
}

func NewPaymentAttemptRepo(db *sqlx.DB) *PaymentAttemptRepo {
	return &PaymentAttemptRepo{db: db}
}

const paymentAttemptColumns = `id, payment_id, ride_id, rider_id, payment_method_id,
	method_type, method_brand, method_last4, status,
	amount_cents, currency, provider, provider_idempotency_key, provider_charge_id,
	provider_event_id, failure_code, failure_detail, created_at, started_at, finished_at`

// defaultPaymentAttemptStaleAfter is the fallback fresh-claim lease when a
// caller leaves ClaimAttemptRequest.StaleBefore zero: a processing attempt
// older than this is recoverable with the same key, while a fresh concurrent
// attempt still conflicts. The service passes an explicit 2× charge timeout.
const defaultPaymentAttemptStaleAfter = 30 * time.Second

func newProviderIdempotencyKey() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "pay_" + hex.EncodeToString(b), nil
}

// ClaimAttempt locks the ride row first (fixed lock order: ride before child
// attempts) so the active-attempt check and insert/claim serialize with method
// updates, deletes and concurrent retries/completions. The external provider
// call happens after this transaction commits — never inside it.
func (r *PaymentAttemptRepo) ClaimAttempt(ctx context.Context, req ClaimAttemptRequest) (*model.PaymentAttempt, error) {
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin payment attempt claim", err)
	}
	defer func() { _ = tx.Rollback() }()

	kind := strings.TrimSpace(req.Kind)
	if kind == "" {
		kind = model.PaymentKindRideFare
	}
	if !model.IsValidPaymentKind(kind) {
		return nil, fmt.Errorf("claim payment attempt: invalid kind %q", kind)
	}
	req.Kind = kind

	var rideInfo struct {
		RiderID         string  `db:"rider_id"`
		PaymentStatus   string  `db:"payment_status"`
		PaymentMethodID *string `db:"payment_method_id"`
	}
	if qerr := tx.GetContext(ctx, &rideInfo, `
		SELECT rider_id, payment_status, payment_method_id
		FROM rides
		WHERE id = $1
		FOR UPDATE`, req.RideID); qerr != nil {
		return nil, wrapDB("lock ride for payment attempt", qerr)
	}
	if req.RiderID != "" && req.RiderID != rideInfo.RiderID {
		return nil, fmt.Errorf("lock ride for payment attempt: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	if req.RiderID == "" {
		req.RiderID = rideInfo.RiderID
	}
	if kind == model.PaymentKindRideFare {
		// The ride row lock serializes this re-check with completion/method
		// updates: a stale retry that read payment_status=failed before another
		// attempt succeeded must not create a second chargeable attempt.
		if rideInfo.PaymentStatus == model.PaymentStatusPaid {
			return nil, fmt.Errorf("claim payment attempt: %w", ErrPaymentAttemptConflict)
		}
		if rideInfo.PaymentMethodID != nil {
			req.PaymentMethodID = rideInfo.PaymentMethodID
		} else if req.PaymentMethodID != nil {
			// The method was unlinked after the caller read the ride; charging the
			// stale method would be wrong. Reject rather than start an attempt.
			return nil, fmt.Errorf("claim payment attempt: %w", ErrPaymentAttemptConflict)
		}
	}
	// Every attempt belongs to a logical obligation. Ensure it inside the same
	// ride-locked transaction so completion/retry/method changes cannot leave
	// payment history detached from an obligation.
	payment, perr := ensurePaymentTx(ctx, tx, EnsurePaymentRequest{
		RideID:          req.RideID,
		RiderID:         req.RiderID,
		PaymentMethodID: req.PaymentMethodID,
		Kind:            kind,
		AmountCents:     req.AmountCents,
		Currency:        req.Currency,
	})
	if perr != nil {
		return nil, perr
	}
	if payment == nil {
		return nil, fmt.Errorf("claim payment attempt: payment obligation missing for ride: %w", ErrPaymentAttemptConflict)
	}
	if payment.Status == model.PaymentDomainStatusPaid {
		return nil, fmt.Errorf("claim payment attempt: %w", ErrPaymentAttemptConflict)
	}
	if kind != model.PaymentKindRideFare {
		if req.PaymentMethodID == nil || *req.PaymentMethodID == "" {
			req.PaymentMethodID = payment.PaymentMethodID
		}
		if req.PaymentMethodID == nil || *req.PaymentMethodID == "" {
			return nil, fmt.Errorf("claim payment attempt: payment method is required: %w", ErrPaymentAttemptConflict)
		}
	}
	var methodType, methodBrand, methodLast4 string
	if req.PaymentMethodID != nil && *req.PaymentMethodID != "" {
		var method struct {
			MethodType string `db:"method_type"`
			Brand      string `db:"brand"`
			Last4      string `db:"last4"`
		}
		merr := tx.GetContext(ctx, &method, `
			SELECT method_type, brand, last4 FROM rider_payment_methods WHERE id = $1`,
			*req.PaymentMethodID)
		if merr != nil && !errors.Is(merr, sql.ErrNoRows) {
			return nil, wrapDB("snapshot payment attempt method", merr)
		}
		if merr == nil {
			methodType, methodBrand, methodLast4 = method.MethodType, method.Brand, method.Last4
		}
	}
	paymentID := payment.ID
	staleBefore := req.StaleBefore
	if staleBefore.IsZero() {
		staleBefore = time.Now().Add(-defaultPaymentAttemptStaleAfter)
	}

	active := &model.PaymentAttempt{}
	qerr := tx.GetContext(ctx, active, `
		SELECT `+paymentAttemptColumns+`
		FROM payment_attempts
		WHERE status IN ('pending','processing')
		  AND ((payment_id IS NOT NULL AND payment_id = $2::uuid)
		       OR (payment_id IS NULL AND ride_id = $1 AND $3 = 'ride_fare'))
		ORDER BY created_at DESC, id DESC
		LIMIT 1
		FOR UPDATE`, req.RideID, paymentID, kind)
	switch {
	case qerr == nil:
		switch active.Status {
		case model.PaymentAttemptStatusPending:
			claimed := &model.PaymentAttempt{}
			if uerr := tx.GetContext(ctx, claimed, `
				UPDATE payment_attempts
				SET status = 'processing', started_at = NOW(),
				    payment_id = COALESCE(payment_id, $2)
				WHERE id = $1 AND status = 'pending'
				RETURNING `+paymentAttemptColumns, active.ID, paymentID); uerr != nil {
				if errors.Is(uerr, sql.ErrNoRows) {
					return nil, fmt.Errorf("claim pending payment attempt: %w: %w", ErrPaymentAttemptConflict, sql.ErrNoRows)
				}
				return nil, wrapDB("claim pending payment attempt", uerr)
			}
			if cerr := tx.Commit(); cerr != nil {
				return nil, wrapDB("commit payment attempt claim", cerr)
			}
			return claimed, nil
		case model.PaymentAttemptStatusProcessing:
			if active.StartedAt.After(staleBefore) {
				return nil, ErrPaymentAttemptInProgress
			}
			claimed := &model.PaymentAttempt{}
			if uerr := tx.GetContext(ctx, claimed, `
				UPDATE payment_attempts
				SET status = 'processing', started_at = NOW(),
				    payment_id = COALESCE(payment_id, $3)
				WHERE id = $1 AND status = 'processing' AND started_at <= $2
				RETURNING `+paymentAttemptColumns, active.ID, staleBefore, paymentID); uerr != nil {
				if errors.Is(uerr, sql.ErrNoRows) {
					return nil, ErrPaymentAttemptInProgress
				}
				return nil, wrapDB("reclaim payment attempt", uerr)
			}
			if cerr := tx.Commit(); cerr != nil {
				return nil, wrapDB("commit payment attempt reclaim", cerr)
			}
			return claimed, nil
		}
	case !errors.Is(qerr, sql.ErrNoRows):
		return nil, wrapDB("load active payment attempt", qerr)
	}

	key, kerr := newProviderIdempotencyKey()
	if kerr != nil {
		return nil, fmt.Errorf("generate provider idempotency key: %w", kerr)
	}
	attempt := &model.PaymentAttempt{}
	if qerr := tx.GetContext(ctx, attempt, `
		INSERT INTO payment_attempts
			(payment_id, ride_id, rider_id, payment_method_id, method_type, method_brand, method_last4,
			 status, amount_cents, currency, provider, provider_idempotency_key)
		VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8, $9, $10, $11)
		RETURNING `+paymentAttemptColumns,
		paymentID, req.RideID, req.RiderID, req.PaymentMethodID, methodType, methodBrand, methodLast4,
		req.AmountCents, model.NormalizeCurrency(req.Currency), strings.TrimSpace(req.Provider), key); qerr != nil {
		return nil, wrapDB("create payment attempt", qerr)
	}
	claimed := &model.PaymentAttempt{}
	if qerr := tx.GetContext(ctx, claimed, `
		UPDATE payment_attempts
		SET status = 'processing', started_at = NOW()
		WHERE id = $1 AND status = 'pending'
		RETURNING `+paymentAttemptColumns, attempt.ID); qerr != nil {
		if errors.Is(qerr, sql.ErrNoRows) {
			return nil, fmt.Errorf("claim new payment attempt: %w: %w", ErrPaymentAttemptConflict, sql.ErrNoRows)
		}
		return nil, wrapDB("claim new payment attempt", qerr)
	}
	if cerr := tx.Commit(); cerr != nil {
		return nil, wrapDB("commit payment attempt claim", cerr)
	}
	return claimed, nil
}

// FinalizeAttempt owns both halves of the terminal transition in one
// transaction: the attempt CAS (processing → paid|failed) and the ride's
// conditional payment_status update. The ride predicate requires the attempt's
// payment_method_id to still match the ride's current method and never
// overwrites an already-paid ride, so an old attempt cannot clobber a later
// method reset or a different attempt.
func (r *PaymentAttemptRepo) FinalizeAttempt(ctx context.Context, req FinalizeAttemptRequest) (*model.PaymentAttempt, error) {
	if req.Status != model.PaymentAttemptStatusPaid && req.Status != model.PaymentAttemptStatusFailed {
		return nil, fmt.Errorf("finalize payment attempt: unsupported status %q", req.Status)
	}
	if req.Status == model.PaymentAttemptStatusFailed {
		// The public failure_code column is constrained to the fixed public set
		// (migration 031); normalize here as the last repository boundary too.
		req.FailureCode = model.NormalizePaymentFailureCode(req.FailureCode)
	}
	if req.FinishedAt.IsZero() {
		req.FinishedAt = time.Now()
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin payment attempt finalize", err)
	}
	defer func() { _ = tx.Rollback() }()

	attempt := &model.PaymentAttempt{}
	qerr := tx.GetContext(ctx, attempt, `
		UPDATE payment_attempts
		SET status = $2,
		    provider_charge_id = $3,
		    failure_code = $4,
		    failure_detail = $5,
		    finished_at = $6
		WHERE id = $1 AND status = 'processing'
		RETURNING `+paymentAttemptColumns,
		req.AttemptID, req.Status, req.ProviderChargeID, req.FailureCode, req.FailureDetail, req.FinishedAt)
	if qerr != nil {
		if errors.Is(qerr, sql.ErrNoRows) {
			var exists bool
			if eerr := tx.GetContext(ctx, &exists,
				`SELECT EXISTS(SELECT 1 FROM payment_attempts WHERE id = $1)`, req.AttemptID); eerr != nil {
				return nil, wrapDB("inspect payment attempt finalize", eerr)
			}
			if exists {
				return nil, fmt.Errorf("finalize payment attempt: %w: %w", ErrPaymentAttemptConflict, sql.ErrNoRows)
			}
			return nil, fmt.Errorf("finalize payment attempt: %w: %w", ErrNotFound, sql.ErrNoRows)
		}
		return nil, wrapDB("finalize payment attempt", qerr)
	}

	paymentID := ""
	if attempt.PaymentID != nil {
		paymentID = *attempt.PaymentID
	}
	if paymentID == "" {
		var existingPaymentID string
		perr := tx.GetContext(ctx, &existingPaymentID, `
			SELECT id FROM payments WHERE ride_id = $1 AND kind = 'ride_fare'`, attempt.RideID)
		switch {
		case perr == nil:
			paymentID = existingPaymentID
		case !errors.Is(perr, sql.ErrNoRows):
			return nil, wrapDB("find attempt payment obligation", perr)
		}
	}
	paymentKind := model.PaymentKindRideFare
	if paymentID != "" {
		var kind string
		ker := tx.GetContext(ctx, &kind, `SELECT kind FROM payments WHERE id = $1`, paymentID)
		switch {
		case ker == nil:
			paymentKind = kind
		case errors.Is(ker, sql.ErrNoRows):
			// No obligation row: preserve legacy ride_fare behavior only.
		default:
			return nil, wrapDB("load attempt payment kind", ker)
		}
	}

	switch req.Status {
	case model.PaymentAttemptStatusPaid:
		if paymentKind == model.PaymentKindRideFare {
			if _, uerr := tx.ExecContext(ctx, `
				UPDATE rides
				SET payment_status = 'paid',
				    payment_paid_at = $2,
				    payment_failed_at = NULL,
				    payment_failure_reason = '',
				    updated_at = NOW()
				WHERE id = $1
				  AND payment_method_id IS NOT DISTINCT FROM $3::uuid
				  AND payment_status <> 'paid'`,
				attempt.RideID, req.FinishedAt, attempt.PaymentMethodID); uerr != nil {
				return nil, wrapDB("update ride paid from attempt", uerr)
			}
		}
		if paymentID != "" {
			if _, uerr := tx.ExecContext(ctx, `
				UPDATE payments
				SET status = 'paid',
				    paid_at = $2,
				    failed_at = NULL,
				    failure_reason = '',
				    provider_payment_id = CASE WHEN btrim($3) <> '' THEN $3 ELSE provider_payment_id END,
				    updated_at = NOW()
				WHERE id = $1
				  AND payment_method_id IS NOT DISTINCT FROM $4::uuid
				  AND status <> 'paid'`,
				paymentID, req.FinishedAt, req.ProviderChargeID, attempt.PaymentMethodID); uerr != nil {
				return nil, wrapDB("update payment paid from attempt", uerr)
			}
			// The provider charged this attempt, so the capture is an
			// accounting fact even if the ride's method moved on afterwards.
			if _, lerr := tx.ExecContext(ctx, `
				INSERT INTO payment_ledger_entries
					(payment_id, ride_id, entry_type, amount_cents, currency, provider_reference,
					 idempotency_key, actor, created_at)
				VALUES ($1, $2, 'capture', $3, $4, $5, $6, 'system:attempt', $7)
				ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING`,
				paymentID, attempt.RideID, attempt.AmountCents, attempt.Currency,
				req.ProviderChargeID, "capture:"+attempt.ID, req.FinishedAt); lerr != nil {
				return nil, wrapDB("insert capture ledger entry from attempt", lerr)
			}
		}
	case model.PaymentAttemptStatusFailed:
		if paymentKind == model.PaymentKindRideFare {
			if _, uerr := tx.ExecContext(ctx, `
				UPDATE rides
				SET payment_status = 'failed',
				    payment_paid_at = NULL,
				    payment_failed_at = $2,
				    payment_failure_reason = $3,
				    updated_at = NOW()
				WHERE id = $1
				  AND payment_method_id IS NOT DISTINCT FROM $4::uuid
				  AND payment_status <> 'paid'`,
				attempt.RideID, req.FinishedAt, req.FailureCode, attempt.PaymentMethodID); uerr != nil {
				return nil, wrapDB("update ride failed from attempt", uerr)
			}
		}
		if paymentID != "" {
			if _, uerr := tx.ExecContext(ctx, `
				UPDATE payments
				SET status = 'failed',
				    paid_at = NULL,
				    failed_at = $2,
				    failure_reason = $3,
				    updated_at = NOW()
				WHERE id = $1
				  AND payment_method_id IS NOT DISTINCT FROM $4::uuid
				  AND status <> 'paid'`,
				paymentID, req.FinishedAt, req.FailureCode, attempt.PaymentMethodID); uerr != nil {
				return nil, wrapDB("update payment failed from attempt", uerr)
			}
		}
	}
	if cerr := tx.Commit(); cerr != nil {
		return nil, wrapDB("commit payment attempt finalize", cerr)
	}
	return attempt, nil
}

func (r *PaymentAttemptRepo) FindAttemptsByRide(ctx context.Context, rideID string) ([]model.PaymentAttempt, error) {
	attempts := []model.PaymentAttempt{}
	if err := r.db.SelectContext(ctx, &attempts, `
		SELECT `+paymentAttemptColumns+`
		FROM payment_attempts
		WHERE ride_id = $1
		ORDER BY created_at DESC, id DESC`, rideID); err != nil {
		return nil, wrapDB("load payment attempts", err)
	}
	return attempts, nil
}

func (r *PaymentAttemptRepo) LatestAttempt(ctx context.Context, rideID string) (*model.PaymentAttempt, error) {
	attempt := &model.PaymentAttempt{}
	if err := r.db.GetContext(ctx, attempt, `
		SELECT `+paymentAttemptColumns+`
		FROM payment_attempts
		WHERE ride_id = $1
		ORDER BY created_at DESC, id DESC
		LIMIT 1`, rideID); err != nil {
		return nil, wrapDB("load latest payment attempt", err)
	}
	return attempt, nil
}
