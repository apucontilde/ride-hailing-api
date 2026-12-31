package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"math/big"
	"strconv"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

// CashNetEarningCents is the single completion/confirmation agreement on a
// Cash ride's net driver earning in the ride currency's integer minor units:
//
//	half_up(amountMinor × (1 − commissionRate))
//
// amountMinor is authoritative and already scaled by the ride currency's
// declared minor-unit exponent (USD cents, JPY yen, KWD fils) — obtained from
// the ride via CashRideAmountMinor, never by multiplying a major-unit float by
// 100. Commission is applied with exact decimal half-up (away from zero)
// rounding on the shortest decimal representation of the rate, so float drift
// (e.g. half-cent values) cannot bias the result. Completion inserts a
// driver_earning row only when this is > 0. A result <= 0 (zero fare, full
// commission, or a tiny fare whose net rounds to zero) means completion inserts
// no earning row; confirmation must agree and never wait for a non-existent
// pending earning. For a positive fare with zero net earning the ride_fare
// payment obligation and its capture ledger are still recorded so the cash
// receipt stays accounting-honest.
func CashNetEarningCents(amountMinor int64, commissionRate float64) (int64, error) {
	if amountMinor < 0 {
		return 0, fmt.Errorf("%w: negative cash ride minor total %d", model.ErrInvalidMoneyAmount, amountMinor)
	}
	if err := ValidateCashCommissionRate(commissionRate); err != nil {
		return 0, err
	}
	if amountMinor == 0 || commissionRate == 1 {
		return 0, nil
	}
	if commissionRate == 0 {
		return amountMinor, nil
	}
	rate, ok := new(big.Rat).SetString(strconv.FormatFloat(commissionRate, 'f', -1, 64))
	if !ok {
		return 0, fmt.Errorf("%w: invalid payout commission rate %v", model.ErrInvalidMoneyAmount, commissionRate)
	}
	net := new(big.Rat).SetInt64(amountMinor)
	net.Mul(net, new(big.Rat).Sub(big.NewRat(1, 1), rate))
	num, den := net.Num(), net.Denom()
	q := new(big.Int)
	rem := new(big.Int)
	q.QuoRem(num, den, rem)
	// Half-up (away from zero): net is non-negative here because rate is [0,1].
	if new(big.Int).Lsh(rem, 1).Cmp(den) >= 0 {
		q.Add(q, big.NewInt(1))
	}
	if !q.IsInt64() {
		return 0, fmt.Errorf("%w: cash net earning overflows int64", model.ErrInvalidMoneyAmount)
	}
	return q.Int64(), nil
}

// CashRideAmountMinor resolves the locked ride's authoritative integer-minor
// fare total and canonical currency. The persisted fare_total_minor is
// authoritative; otherwise the legacy float total is converted once using the
// ride currency's declared minor-unit exponent (fail-closed when the currency
// is missing/unsupported or the amount is negative).
func CashRideAmountMinor(ride *model.Ride) (int64, string, error) {
	if ride == nil {
		return 0, "", errors.New("ride is required")
	}
	raw := ""
	if ride.FareCurrency != nil {
		raw = strings.TrimSpace(*ride.FareCurrency)
	}
	currency, err := model.CanonicalCurrency(raw)
	if err != nil {
		return 0, "", fmt.Errorf("ride %s has no valid fare currency: %w", ride.ID, err)
	}
	if ride.FareTotalMinor != nil {
		if *ride.FareTotalMinor < 0 {
			return 0, "", fmt.Errorf("ride %s has negative fare total: %w", ride.ID, model.ErrInvalidMoneyAmount)
		}
		return *ride.FareTotalMinor, currency, nil
	}
	cents, err := model.MajorToMinor(ride.TotalFare, currency)
	if err != nil {
		return 0, "", err
	}
	if cents < 0 {
		return 0, "", fmt.Errorf("ride %s has negative fare total: %w", ride.ID, model.ErrInvalidMoneyAmount)
	}
	return cents, currency, nil
}

// ValidateCashCommissionRate mirrors config's fail-closed finite [0,1]
// commission contract for rate inputs crossing the confirmation boundary.
func ValidateCashCommissionRate(rate float64) error {
	if math.IsNaN(rate) || math.IsInf(rate, 0) || rate < 0 || rate > 1 {
		return fmt.Errorf("invalid payout commission rate %v", rate)
	}
	return nil
}

// CashConfirmationInfo is the transition data passed to the transactional
// outbox/audit hooks inside ConfirmCashReceived's transaction.
type CashConfirmationInfo struct {
	RideID      string
	PaymentID   string
	DriverID    string
	AmountCents int64
	Currency    string
}

// CashConfirmationHooks lets the service layer attach its OutboxService and
// AuditService writes inside the repository-owned transaction (the repository
// package cannot import service). Hooks are invoked only on the actual
// pending -> paid transition, never on an already-paid replay; any error rolls
// back the whole transaction.
type CashConfirmationHooks struct {
	EnqueueOutbox func(ctx context.Context, tx *sqlx.Tx, info CashConfirmationInfo) error
	RecordAudit   func(ctx context.Context, tx *sqlx.Tx, info CashConfirmationInfo) error
}

// ConfirmCashReceivedRequest is the driver receipt-confirmation contract.
// ExpectedVersion, when supplied, guards rides.version on the pending -> paid
// transition exactly like other guarded writes. It is deliberately ignored on
// an already-paid idempotent replay: a client retrying the same confirmation
// after a lost response still carries the pre-transition version, and the
// resolved contract requires replay to return the current ride idempotently.
type ConfirmCashReceivedRequest struct {
	RideID          string
	DriverID        string
	ExpectedVersion *int64
	Now             time.Time
	Hooks           CashConfirmationHooks
	// CommissionRate is the payout commission used by completion's net-credit
	// formula. Confirmation derives the expected earning from the locked ride
	// fare and this rate so completion and confirmation agree on zero-net
	// positive-fare Cash rides (no earning row expected).
	CommissionRate float64
}

// ConfirmCashReceivedResult is the current ride after confirmation (or the
// idempotent already-paid replay).
type ConfirmCashReceivedResult struct {
	Ride        *model.Ride
	PaymentID   string
	AlreadyPaid bool
}

func cashCaptureIdempotencyKey(paymentID string) string {
	return "cash-capture:" + paymentID
}

// ConfirmCashReceived records the assigned driver's confirmation that a
// completed Cash ride was paid directly. One transaction; lock order is
// ride -> ride_fare payment -> driver earning (matching method-change's
// ride-before-payment order and never introducing an earning-before-ride
// cycle):
//   - already-paid replay verifies the paid obligation/status/timestamp,
//     capture ledger and confirmed earning, then returns the current
//     ride/version without bumping or side effects (expected_version is
//     ignored on this idempotent path); a zero-fare paid replay verifies the
//     ride's paid timestamp and the absence of any payment obligation, ledger
//     or earning row instead of skipping verification;
//   - pending cash payment CAS-transitions to paid, rides.payment_status='paid'
//     with the shared timestamp and a version bump, appends exactly one capture
//     ledger entry, moves the cash earning pending -> confirmed, and invokes the
//     outbox/audit hooks in the same transaction;
//   - zero-net-fare Cash marks the ride paid only after verifying there is no
//     existing payment obligation, ledger entry or earning row;
//   - positive-fare Cash whose net earning is <= 0 (full commission or rounding
//     to zero) records the payment obligation/capture and marks paid with no
//     earning row, matching completion's decision to insert none;
//   - missing obligation is ensured from the locked final fare; missing/failed/
//     reversed earning when net should be > 0 or ledger inconsistency rolls back
//     and returns a retryable internal error, never a partial paid.
func (r *PaymentDomainRepo) ConfirmCashReceived(ctx context.Context, req ConfirmCashReceivedRequest) (*ConfirmCashReceivedResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin cash confirmation", err)
	}
	defer func() { _ = tx.Rollback() }()

	ride := &model.Ride{}
	if qerr := tx.GetContext(ctx, ride, `
		SELECT `+rideColumns+` FROM rides WHERE id = $1 FOR UPDATE`, req.RideID); qerr != nil {
		return nil, wrapDB("lock ride for cash confirmation", qerr)
	}
	if ride.DriverID == nil || *ride.DriverID == "" || *ride.DriverID != req.DriverID {
		return nil, fmt.Errorf("lock ride for cash confirmation: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	// Reject non-cash first, before status checks (resolved outcome contract).
	if ride.PaymentMethodType != model.PaymentMethodTypeCash {
		return nil, fmt.Errorf("confirm cash payment: %w: %w", ErrConflict, ErrCashPaymentNotSupported)
	}
	if ride.Status != "completed" {
		return nil, fmt.Errorf("confirm cash payment: %w: %w", ErrConflict, ErrCashPaymentNotCompleted)
	}

	if rerr := ValidateCashCommissionRate(req.CommissionRate); rerr != nil {
		return nil, fmt.Errorf("confirm cash payment: %w: %w", ErrCashPaymentInconsistent, rerr)
	}
	amountCents, currency, ferr := CashRideAmountMinor(ride)
	if ferr != nil {
		return nil, fmt.Errorf("confirm cash payment: %w: %w", ErrCashPaymentInconsistent, ferr)
	}
	expectedNetCents, nerr := CashNetEarningCents(amountCents, req.CommissionRate)
	if nerr != nil {
		return nil, fmt.Errorf("confirm cash payment: %w: %w", ErrCashPaymentInconsistent, nerr)
	}

	// Already-paid replay: current ride/version, no bump, no side effects; the
	// paid obligation/status/timestamp, ledger and earning (for a positive
	// fare) must be consistent. expected_version is ignored here because a
	// replay after a lost response legitimately carries the pre-transition
	// version; the guarded check applies only to the pending -> paid write.
	if ride.PaymentStatus == model.PaymentStatusPaid {
		paymentID := ""
		if amountCents > 0 {
			payment := &model.Payment{}
			if qerr := tx.GetContext(ctx, payment, `
				SELECT `+paymentColumns+` FROM payments
				WHERE ride_id = $1 AND kind = 'ride_fare' FOR UPDATE`, ride.ID); qerr != nil {
				return nil, fmt.Errorf("confirm cash payment: paid ride has no ride_fare obligation: %w: %w",
					ErrCashPaymentInconsistent, wrapDB("load cash ride payment", qerr))
			}
			paymentID = payment.ID
			if err := verifyCashReplayTx(ctx, tx, ride, payment, amountCents, currency, expectedNetCents); err != nil {
				return nil, err
			}
		} else if err := verifyCashZeroFareReplayTx(ctx, tx, ride); err != nil {
			return nil, err
		}
		if cerr := tx.Commit(); cerr != nil {
			return nil, wrapDB("commit cash confirmation replay", cerr)
		}
		return &ConfirmCashReceivedResult{Ride: ride, PaymentID: paymentID, AlreadyPaid: true}, nil
	}
	if ride.PaymentStatus != model.PaymentStatusPending {
		return nil, fmt.Errorf("confirm cash payment: %w: payment_status=%s: %w",
			ErrConflict, ride.PaymentStatus, ErrCashPaymentNotConfirmable)
	}

	// Zero-net-fare Cash: mark paid with no payment/ledger/earning row. Any
	// pre-existing obligation, ledger entry or earning row for the ride is an
	// inconsistent state and fails closed before any write.
	if amountCents == 0 {
		var existingID string
		qerr := tx.GetContext(ctx, &existingID, `
			SELECT id FROM payments WHERE ride_id = $1 FOR UPDATE`, ride.ID)
		if qerr == nil {
			return nil, fmt.Errorf("confirm cash payment: zero fare has an existing obligation: %w",
				ErrCashPaymentInconsistent)
		}
		if !errors.Is(qerr, sql.ErrNoRows) {
			return nil, wrapDB("load zero-fare cash obligation", qerr)
		}
		var ledgerID string
		lerr := tx.GetContext(ctx, &ledgerID, `
			SELECT id FROM payment_ledger_entries WHERE ride_id = $1 LIMIT 1`, ride.ID)
		if lerr == nil {
			return nil, fmt.Errorf("confirm cash payment: zero fare unexpectedly has a ledger entry: %w",
				ErrCashPaymentInconsistent)
		}
		if !errors.Is(lerr, sql.ErrNoRows) {
			return nil, wrapDB("load zero-fare cash ledger", lerr)
		}
		var earningID string
		eerr := tx.GetContext(ctx, &earningID, `
			SELECT id FROM driver_earnings WHERE ride_id = $1 LIMIT 1`, ride.ID)
		if eerr == nil {
			return nil, fmt.Errorf("confirm cash payment: zero fare unexpectedly has an earning row: %w",
				ErrCashPaymentInconsistent)
		}
		if !errors.Is(eerr, sql.ErrNoRows) {
			return nil, wrapDB("load zero-fare cash earning", eerr)
		}
		updated, uerr := markRideCashPaidTx(ctx, tx, ride.ID, req.ExpectedVersion, now)
		if uerr != nil {
			return nil, uerr
		}
		info := CashConfirmationInfo{RideID: ride.ID, DriverID: req.DriverID, AmountCents: 0, Currency: currency}
		if herr := runCashConfirmationHooksTx(ctx, tx, req.Hooks, info); herr != nil {
			return nil, herr
		}
		if cerr := tx.Commit(); cerr != nil {
			return nil, wrapDB("commit zero-fare cash confirmation", cerr)
		}
		return &ConfirmCashReceivedResult{Ride: updated, AlreadyPaid: false}, nil
	}

	// Lock (or ensure) the ride_fare obligation. Lock order: ride -> payment.
	payment := &model.Payment{}
	qerr := tx.GetContext(ctx, payment, `
		SELECT `+paymentColumns+` FROM payments
		WHERE ride_id = $1 AND kind = 'ride_fare' FOR UPDATE`, ride.ID)
	if errors.Is(qerr, sql.ErrNoRows) {
		created, eerr := ensurePaymentTx(ctx, tx, EnsurePaymentRequest{
			RideID:          ride.ID,
			RiderID:         ride.RiderID,
			DriverID:        ride.DriverID,
			PaymentMethodID: nil,
			MethodType:      model.PaymentMethodTypeCash,
			Kind:            model.PaymentKindRideFare,
			AmountCents:     amountCents,
			Currency:        currency,
		})
		if eerr != nil {
			return nil, eerr
		}
		if created == nil || created.ID == "" {
			return nil, fmt.Errorf("confirm cash payment: ride_fare obligation could not be ensured: %w",
				ErrCashPaymentInconsistent)
		}
		payment = created
	} else if qerr != nil {
		return nil, wrapDB("lock cash ride payment", qerr)
	}
	if payment.AmountCents != amountCents || model.NormalizeCurrency(payment.Currency) != currency {
		return nil, fmt.Errorf("confirm cash payment: obligation %d %s does not match locked final fare %d %s: %w",
			payment.AmountCents, payment.Currency, amountCents, currency, ErrCashPaymentInconsistent)
	}
	if payment.MethodType != model.PaymentMethodTypeCash || payment.PaymentMethodID != nil {
		return nil, fmt.Errorf("confirm cash payment: obligation method snapshot is not cash: %w",
			ErrCashPaymentInconsistent)
	}
	if payment.Status == model.PaymentDomainStatusPaid {
		return nil, fmt.Errorf("confirm cash payment: ride is pending but obligation is already paid: %w",
			ErrCashPaymentInconsistent)
	}
	if payment.Status != model.PaymentDomainStatusPending {
		return nil, fmt.Errorf("confirm cash payment: %w: payment status=%s: %w",
			ErrConflict, payment.Status, ErrCashPaymentNotConfirmable)
	}

	// Resolve the cash earning row after the payment (lock order ride -> payment
	// -> earning). Completion credits the net cash earning as pending when
	// expectedNetCents > 0; missing/failed/reversed is a retryable internal
	// inconsistency, never a partial paid. When expectedNetCents <= 0 completion
	// inserted no row, so confirmation must find none and capture/paid the ride
	// without an earning transition.
	earningID := ""
	if expectedNetCents > 0 {
		earning := struct {
			ID             string `db:"id"`
			DriverID       string `db:"driver_id"`
			AmountCents    int64  `db:"amount_cents"`
			Status         string `db:"status"`
			SettlementType string `db:"settlement_type"`
		}{}
		if lerr := tx.GetContext(ctx, &earning, `
			SELECT id, driver_id, amount_cents, status, settlement_type
			FROM driver_earnings
			WHERE ride_id = $1 AND kind = 'ride_earning'
			FOR UPDATE`, ride.ID); lerr != nil {
			if errors.Is(lerr, sql.ErrNoRows) {
				return nil, fmt.Errorf("confirm cash payment: cash ride earning credit is missing (expected %d cents): %w",
					expectedNetCents, ErrCashPaymentInconsistent)
			}
			return nil, wrapDB("lock cash ride earning", lerr)
		}
		if earning.SettlementType != model.SettlementTypeCash || earning.DriverID != req.DriverID || earning.AmountCents != expectedNetCents {
			return nil, fmt.Errorf("confirm cash payment: cash ride earning snapshot is inconsistent (amount=%d want=%d): %w",
				earning.AmountCents, expectedNetCents, ErrCashPaymentInconsistent)
		}
		if earning.Status != "pending" {
			return nil, fmt.Errorf("confirm cash payment: cash ride earning status %s cannot be confirmed: %w",
				earning.Status, ErrCashPaymentInconsistent)
		}
		earningID = earning.ID
	} else {
		var unexpectedEarningID string
		qerr := tx.GetContext(ctx, &unexpectedEarningID, `
			SELECT id FROM driver_earnings
			WHERE ride_id = $1 AND kind = 'ride_earning'
			FOR UPDATE`, ride.ID)
		if qerr == nil {
			return nil, fmt.Errorf("confirm cash payment: zero-net cash ride unexpectedly has an earning row: %w",
				ErrCashPaymentInconsistent)
		}
		if !errors.Is(qerr, sql.ErrNoRows) {
			return nil, wrapDB("lock cash ride earning", qerr)
		}
	}

	// Append exactly one capture ledger entry with a deterministic key per
	// payment/ride, actor = confirming driver id.
	captureResult, lerr := tx.ExecContext(ctx, `
		INSERT INTO payment_ledger_entries
			(payment_id, ride_id, entry_type, amount_cents, currency, provider_reference,
			 idempotency_key, actor, created_at)
		VALUES ($1, $2, 'capture', $3, $4, '', $5, $6, $7)
		ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING`,
		payment.ID, ride.ID, amountCents, currency, cashCaptureIdempotencyKey(payment.ID), req.DriverID, now)
	if lerr != nil {
		return nil, wrapDB("insert cash capture ledger entry", lerr)
	}
	if rows, rerr := captureResult.RowsAffected(); rerr != nil {
		return nil, wrapDB("insert cash capture ledger entry rows", rerr)
	} else if rows != 1 {
		return nil, fmt.Errorf("confirm cash payment: capture ledger entry already exists for pending payment: %w",
			ErrCashPaymentInconsistent)
	}

	if expectedNetCents > 0 {
		// Move the cash earning pending -> confirmed (CAS).
		earningResult, eerr := tx.ExecContext(ctx, `
			UPDATE driver_earnings
			SET status = 'confirmed', updated_at = $2
			WHERE id = $1 AND status = 'pending' AND kind = 'ride_earning' AND settlement_type = 'cash'`,
			earningID, now)
		if eerr != nil {
			return nil, wrapDB("confirm cash ride earning", eerr)
		}
		if rows, rerr := earningResult.RowsAffected(); rerr != nil {
			return nil, wrapDB("confirm cash ride earning rows", rerr)
		} else if rows != 1 {
			return nil, fmt.Errorf("confirm cash payment: cash ride earning changed concurrently: %w",
				ErrCashPaymentInconsistent)
		}
	}

	// CAS the obligation pending -> paid.
	paymentResult, perr := tx.ExecContext(ctx, `
		UPDATE payments
		SET status = 'paid', paid_at = $2, failed_at = NULL, failure_reason = '',
		    provider = '', provider_payment_id = '', updated_at = $2
		WHERE id = $1 AND status = 'pending'`, payment.ID, now)
	if perr != nil {
		return nil, wrapDB("mark cash payment paid", perr)
	}
	if rows, rerr := paymentResult.RowsAffected(); rerr != nil {
		return nil, wrapDB("mark cash payment paid rows", rerr)
	} else if rows != 1 {
		return nil, fmt.Errorf("confirm cash payment: payment obligation changed concurrently: %w",
			ErrConflict)
	}

	updated, uerr := markRideCashPaidTx(ctx, tx, ride.ID, req.ExpectedVersion, now)
	if uerr != nil {
		return nil, uerr
	}
	info := CashConfirmationInfo{
		RideID: ride.ID, PaymentID: payment.ID, DriverID: req.DriverID,
		AmountCents: amountCents, Currency: currency,
	}
	if herr := runCashConfirmationHooksTx(ctx, tx, req.Hooks, info); herr != nil {
		return nil, herr
	}
	if cerr := tx.Commit(); cerr != nil {
		return nil, wrapDB("commit cash confirmation", cerr)
	}
	return &ConfirmCashReceivedResult{Ride: updated, PaymentID: payment.ID, AlreadyPaid: false}, nil
}

func markRideCashPaidTx(ctx context.Context, tx *sqlx.Tx, rideID string, expectedVersion *int64, now time.Time) (*model.Ride, error) {
	query := `
		UPDATE rides
		SET payment_status = 'paid',
		    payment_paid_at = $2,
		    payment_failed_at = NULL,
		    payment_failure_reason = '',
		    updated_at = $2,
		    version = version + 1
		WHERE id = $1`
	args := []any{rideID, now}
	if expectedVersion != nil {
		query += ` AND version = $3`
		args = append(args, *expectedVersion)
	}
	query += ` RETURNING *`
	updated := &model.Ride{}
	if qerr := tx.GetContext(ctx, updated, query, args...); qerr != nil {
		if errors.Is(qerr, sql.ErrNoRows) {
			if expectedVersion != nil {
				var exists bool
				if eerr := tx.GetContext(ctx, &exists, `SELECT EXISTS(SELECT 1 FROM rides WHERE id = $1)`, rideID); eerr == nil && exists {
					return nil, staleVersionError("confirm cash payment")
				}
			}
			return nil, wrapDB("mark ride cash payment received", qerr)
		}
		return nil, wrapDB("mark ride cash payment received", qerr)
	}
	return updated, nil
}

func verifyCashZeroFareReplayTx(ctx context.Context, tx *sqlx.Tx, ride *model.Ride) error {
	if ride.PaymentStatus != model.PaymentStatusPaid {
		return fmt.Errorf("confirm cash payment replay: ride payment_status=%s is not paid: %w",
			ride.PaymentStatus, ErrCashPaymentInconsistent)
	}
	if ride.PaymentPaidAt == nil {
		return fmt.Errorf("confirm cash payment replay: ride payment_paid_at is missing: %w", ErrCashPaymentInconsistent)
	}
	var existingID string
	qerr := tx.GetContext(ctx, &existingID, `
		SELECT id FROM payments WHERE ride_id = $1 LIMIT 1`, ride.ID)
	if qerr == nil {
		return fmt.Errorf("confirm cash payment replay: zero-fare ride unexpectedly has an obligation: %w",
			ErrCashPaymentInconsistent)
	}
	if !errors.Is(qerr, sql.ErrNoRows) {
		return wrapDB("verify zero-fare cash obligation", qerr)
	}
	var ledgerID string
	lerr := tx.GetContext(ctx, &ledgerID, `
		SELECT id FROM payment_ledger_entries WHERE ride_id = $1 LIMIT 1`, ride.ID)
	if lerr == nil {
		return fmt.Errorf("confirm cash payment replay: zero-fare ride unexpectedly has a ledger entry: %w",
			ErrCashPaymentInconsistent)
	}
	if !errors.Is(lerr, sql.ErrNoRows) {
		return wrapDB("verify zero-fare cash ledger", lerr)
	}
	var earningID string
	eerr := tx.GetContext(ctx, &earningID, `
		SELECT id FROM driver_earnings WHERE ride_id = $1 LIMIT 1`, ride.ID)
	if eerr == nil {
		return fmt.Errorf("confirm cash payment replay: zero-fare ride unexpectedly has an earning row: %w",
			ErrCashPaymentInconsistent)
	}
	if !errors.Is(eerr, sql.ErrNoRows) {
		return wrapDB("verify zero-fare cash earning", eerr)
	}
	return nil
}

func verifyCashReplayTx(ctx context.Context, tx *sqlx.Tx, ride *model.Ride, payment *model.Payment, amountCents int64, currency string, expectedNetCents int64) error {
	if payment.AmountCents != amountCents || model.NormalizeCurrency(payment.Currency) != currency ||
		payment.MethodType != model.PaymentMethodTypeCash || payment.PaymentMethodID != nil {
		return fmt.Errorf("confirm cash payment replay: obligation snapshot mismatch: %w", ErrCashPaymentInconsistent)
	}
	if payment.Status != model.PaymentDomainStatusPaid {
		return fmt.Errorf("confirm cash payment replay: obligation status=%s is not paid: %w",
			payment.Status, ErrCashPaymentInconsistent)
	}
	if payment.PaidAt == nil {
		return fmt.Errorf("confirm cash payment replay: obligation paid_at is missing: %w", ErrCashPaymentInconsistent)
	}
	if ride.PaymentPaidAt == nil {
		return fmt.Errorf("confirm cash payment replay: ride payment_paid_at is missing: %w", ErrCashPaymentInconsistent)
	}
	if !payment.PaidAt.Equal(*ride.PaymentPaidAt) {
		return fmt.Errorf("confirm cash payment replay: paid_at mismatch (payment=%s ride=%s): %w",
			payment.PaidAt.UTC().Format(time.RFC3339Nano), ride.PaymentPaidAt.UTC().Format(time.RFC3339Nano), ErrCashPaymentInconsistent)
	}
	var capture struct {
		Count  int64 `db:"count"`
		Amount int64 `db:"amount"`
	}
	if qerr := tx.GetContext(ctx, &capture, `
		SELECT COUNT(*)::bigint AS count, COALESCE(SUM(amount_cents), 0)::bigint AS amount
		FROM payment_ledger_entries
		WHERE payment_id = $1 AND entry_type = 'capture'`, payment.ID); qerr != nil {
		return wrapDB("verify cash capture ledger", qerr)
	}
	if capture.Count != 1 || capture.Amount != amountCents {
		return fmt.Errorf("confirm cash payment replay: capture ledger inconsistent (count=%d amount=%d): %w",
			capture.Count, capture.Amount, ErrCashPaymentInconsistent)
	}
	earning := struct {
		DriverID       string `db:"driver_id"`
		AmountCents    int64  `db:"amount_cents"`
		Status         string `db:"status"`
		SettlementType string `db:"settlement_type"`
	}{}
	qerr := tx.GetContext(ctx, &earning, `
		SELECT driver_id, amount_cents, status, settlement_type FROM driver_earnings
		WHERE ride_id = $1 AND kind = 'ride_earning' FOR UPDATE`, ride.ID)
	if expectedNetCents <= 0 {
		if qerr == nil {
			return fmt.Errorf("confirm cash payment replay: zero-net cash ride unexpectedly has an earning row: %w",
				ErrCashPaymentInconsistent)
		}
		if !errors.Is(qerr, sql.ErrNoRows) {
			return wrapDB("verify cash ride earning", qerr)
		}
		return nil
	}
	if qerr != nil {
		if errors.Is(qerr, sql.ErrNoRows) {
			return fmt.Errorf("confirm cash payment replay: cash ride earning missing (expected %d cents): %w",
				expectedNetCents, ErrCashPaymentInconsistent)
		}
		return wrapDB("verify cash ride earning", qerr)
	}
	if ride.DriverID == nil || earning.DriverID != *ride.DriverID ||
		earning.Status != "confirmed" || earning.SettlementType != model.SettlementTypeCash || earning.AmountCents != expectedNetCents {
		return fmt.Errorf("confirm cash payment replay: cash ride earning inconsistent (driver=%s amount=%d want=%d status=%s settlement=%s): %w",
			earning.DriverID, earning.AmountCents, expectedNetCents, earning.Status, earning.SettlementType, ErrCashPaymentInconsistent)
	}
	return nil
}

func runCashConfirmationHooksTx(ctx context.Context, tx *sqlx.Tx, hooks CashConfirmationHooks, info CashConfirmationInfo) error {
	if hooks.EnqueueOutbox != nil {
		if err := hooks.EnqueueOutbox(ctx, tx, info); err != nil {
			return fmt.Errorf("enqueue cash confirmation outbox event: %w", err)
		}
	}
	if hooks.RecordAudit != nil {
		if err := hooks.RecordAudit(ctx, tx, info); err != nil {
			return fmt.Errorf("record cash confirmation audit: %w", err)
		}
	}
	return nil
}
