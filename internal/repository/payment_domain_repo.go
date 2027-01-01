package repository

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

// EnsurePaymentRequest creates (or returns) a ride's logical payment
// obligation. AmountCents is integer minor units.
type EnsurePaymentRequest struct {
	RideID          string
	RiderID         string
	DriverID        *string
	PaymentMethodID *string
	// MethodType is the requested method snapshot for non-ride obligations
	// (tips/cancellation fees stay card/platform-only); ride_fare obligations
	// snapshot the locked ride's rides.payment_method_type instead.
	MethodType  string
	Kind        string
	AmountCents int64
	Currency    string
}

type CreateRefundRequest struct {
	PaymentID        string
	AmountCents      int64
	Currency         string
	Reason           string
	ProviderRefundID string
	IdempotencyKey   string
	Actor            string
}

type CreateDisputeRequest struct {
	PaymentID         string
	Kind              string
	AmountCents       int64
	Currency          string
	Reason            string
	ProviderDisputeID string
	ProviderEventID   string
	IdempotencyKey    string
	Actor             string
}

type ResolveDisputeRequest struct {
	PaymentID string
	DisputeID string
	Status    string
	Actor     string
	Now       time.Time
}

type ProcessWebhookEventRequest struct {
	Provider           string
	ProviderEventID    string
	EventType          string
	PayloadHash        string
	Signature          string
	SignatureTimestamp int64
	Payload            json.RawMessage
	Now                time.Time

	PaymentID         string
	AttemptID         string
	ProviderChargeID  string
	ProviderDisputeID string
	ProviderRefundID  string
	FailureCode       string
	Reason            string
	AmountCents       int64
	Currency          string
}

type WebhookProcessResult struct {
	Event     *model.PaymentWebhookEvent
	Duplicate bool
	Ignored   bool
}

type ReconciliationLine struct {
	LineID           string `json:"line_id"`
	ProviderChargeID string `json:"provider_charge_id"`
	AmountCents      int64  `json:"amount_cents"`
	Currency         string `json:"currency"`
}

type ReconcileBatchRequest struct {
	Provider string
	BatchID  string
	Lines    []ReconciliationLine
}

type ReconcileBatchResult struct {
	Provider   string                              `json:"provider"`
	BatchID    string                              `json:"batch_id"`
	Matched    int                                 `json:"matched"`
	Mismatched int                                 `json:"mismatched"`
	Unmatched  int                                 `json:"unmatched"`
	Records    []model.PaymentReconciliationRecord `json:"records"`
}

type PaymentOpsReportRequest struct {
	ProcessingStaleBefore time.Time
}

// PaymentDomainRepository is the first-class payment domain boundary,
// independent of RideService: obligations, immutable ledger reads, refunds,
// disputes/chargebacks, verified webhook processing, reconciliation and ops
// reporting. Every write is idempotent and ledger-backed.
type PaymentDomainRepository interface {
	EnsureRideObligation(ctx context.Context, req EnsurePaymentRequest) (*model.Payment, error)
	// ConfirmCashReceived atomically records the assigned driver's receipt of
	// a completed Cash ride's payment (migration 051): one transaction across
	// rides, ride_fare payment, capture ledger, cash earning confirmation,
	// outbox and audit, with lock order ride -> payment -> driver earning.
	ConfirmCashReceived(ctx context.Context, req ConfirmCashReceivedRequest) (*ConfirmCashReceivedResult, error)
	// ReportCashPayment records the owning rider's advisory report that a
	// completed Cash ride's fare was paid directly (migration 055). It never
	// mutates payment_status, ledger or earnings; a repeat on an already
	// reported or paid ride is an idempotent no-op.
	ReportCashPayment(ctx context.Context, req ReportCashPaymentRequest) (*ReportCashPaymentResult, error)
	FindPaymentByID(ctx context.Context, id string) (*model.Payment, error)
	FindPaymentByRide(ctx context.Context, rideID, kind string) (*model.Payment, error)
	ListLedgerEntries(ctx context.Context, paymentID string) ([]model.PaymentLedgerEntry, error)
	ListRefunds(ctx context.Context, paymentID string) ([]model.PaymentRefund, error)
	ListDisputes(ctx context.Context, paymentID string) ([]model.PaymentDispute, error)
	GetPaymentTotals(ctx context.Context, paymentID string) (*model.PaymentTotals, error)
	CreateRefund(ctx context.Context, req CreateRefundRequest) (*model.PaymentRefund, bool, error)
	CreateDispute(ctx context.Context, req CreateDisputeRequest) (*model.PaymentDispute, bool, error)
	ResolveDispute(ctx context.Context, req ResolveDisputeRequest) (*model.PaymentDispute, error)
	ProcessWebhookEvent(ctx context.Context, req ProcessWebhookEventRequest) (*WebhookProcessResult, error)
	ReconcileBatch(ctx context.Context, req ReconcileBatchRequest) (*ReconcileBatchResult, error)
	PaymentOpsReport(ctx context.Context, req PaymentOpsReportRequest) (*model.PaymentOpsReport, error)
}

var _ PaymentDomainRepository = (*PaymentDomainRepo)(nil)

type PaymentDomainRepo struct {
	db *sqlx.DB
}

func NewPaymentDomainRepo(db *sqlx.DB) *PaymentDomainRepo {
	return &PaymentDomainRepo{db: db}
}

const paymentColumns = `id, ride_id, rider_id, driver_id, kind, amount_cents, currency,
	status, failure_reason, payment_method_id, method_type, method_brand, method_last4,
	provider, provider_payment_id, authorized_at, paid_at, failed_at, cancelled_at,
	created_at, updated_at`

const ledgerColumns = `id, payment_id, ride_id, entry_type, amount_cents, currency,
	provider_reference, idempotency_key, actor, created_at`

const refundColumns = `id, payment_id, amount_cents, currency, status, reason,
	provider_refund_id, idempotency_key, actor, created_at, updated_at`

const disputeColumns = `id, payment_id, kind, provider_dispute_id, provider_event_id,
	amount_cents, currency, status, reason, idempotency_key, created_at, updated_at, resolved_at`

const webhookColumns = `id, provider, provider_event_id, event_type, payload_hash,
	signature, signature_timestamp, payload, status, error, attempts, received_at, processed_at`

const reconciliationColumns = `id, provider, batch_id, line_id, provider_charge_id,
	payment_id, attempt_id, amount_cents, currency, expected_amount_cents, outcome, detail, created_at`

func (r *PaymentDomainRepo) EnsureRideObligation(ctx context.Context, req EnsurePaymentRequest) (*model.Payment, error) {
	if req.AmountCents <= 0 {
		return nil, nil
	}
	if req.Kind == "" {
		req.Kind = model.PaymentKindRideFare
	}
	if !model.IsValidPaymentKind(req.Kind) {
		return nil, fmt.Errorf("ensure payment obligation: invalid kind %q", req.Kind)
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin ensure payment obligation", err)
	}
	defer func() { _ = tx.Rollback() }()
	payment, err := ensurePaymentTx(ctx, tx, req)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, wrapDB("commit ensure payment obligation", err)
	}
	return payment, nil
}

func ensurePaymentTx(ctx context.Context, tx *sqlx.Tx, req EnsurePaymentRequest) (*model.Payment, error) {
	if req.AmountCents <= 0 {
		return nil, nil
	}
	if req.Kind == "" {
		req.Kind = model.PaymentKindRideFare
	}
	var rideInfo struct {
		RiderID           string  `db:"rider_id"`
		DriverID          *string `db:"driver_id"`
		PaymentMethodID   *string `db:"payment_method_id"`
		PaymentMethodType string  `db:"payment_method_type"`
		RidePaymentStatus string  `db:"payment_status"`
	}
	if err := tx.GetContext(ctx, &rideInfo, `
		SELECT rider_id, driver_id, payment_method_id, payment_method_type, payment_status
		FROM rides WHERE id = $1 FOR UPDATE`, req.RideID); err != nil {
		return nil, wrapDB("lock ride for payment obligation", err)
	}
	if rideInfo.RiderID != "" && req.RiderID != "" && rideInfo.RiderID != req.RiderID {
		return nil, fmt.Errorf("lock ride for payment obligation: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	if req.RiderID == "" {
		req.RiderID = rideInfo.RiderID
	}
	if req.DriverID == nil {
		req.DriverID = rideInfo.DriverID
	}
	isRideFare := req.Kind == model.PaymentKindRideFare
	methodID := req.PaymentMethodID
	if isRideFare {
		// The locked ride's explicit snapshot is authoritative for the ride
		// fare obligation: Cash never carries a saved method id; card/wallet
		// keep their type snapshot even if the saved method row was deleted
		// (ON DELETE SET NULL clears rides.payment_method_id later).
		methodID = rideInfo.PaymentMethodID
	}
	methodType, methodBrand, methodLast4 := "", "", ""
	if isRideFare && rideInfo.PaymentMethodType == model.PaymentMethodTypeCash {
		methodID = nil
		methodType = model.PaymentMethodTypeCash
	} else if isRideFare && (rideInfo.PaymentMethodType == model.PaymentMethodTypeCard ||
		rideInfo.PaymentMethodType == model.PaymentMethodTypeWallet) {
		// Preserve the ride's type snapshot even when the saved method row has
		// been deleted; brand/last4 are refreshed from the row when present.
		methodType = rideInfo.PaymentMethodType
	}
	if methodID != nil && *methodID != "" {
		var method struct {
			MethodType string `db:"method_type"`
			Brand      string `db:"brand"`
			Last4      string `db:"last4"`
		}
		merr := tx.GetContext(ctx, &method, `
			SELECT method_type, brand, last4 FROM rider_payment_methods WHERE id = $1`, *methodID)
		if merr != nil && !errors.Is(merr, sql.ErrNoRows) {
			return nil, wrapDB("snapshot payment obligation method", merr)
		}
		if merr == nil {
			if methodType == "" {
				methodType = method.MethodType
			}
			methodBrand, methodLast4 = method.Brand, method.Last4
		} else {
			// The method was unlinked/deleted concurrently; keep the obligation
			// honest with no method id and preserve the ride's type snapshot.
			methodID = nil
		}
	}
	if methodType == "" && !isRideFare {
		methodType = strings.TrimSpace(req.MethodType)
	}
	if methodType == model.PaymentMethodTypeCash {
		methodID = nil
		methodBrand, methodLast4 = "", ""
	}
	status := model.PaymentDomainStatusPending
	switch rideInfo.RidePaymentStatus {
	case model.PaymentStatusPaid:
		status = model.PaymentDomainStatusPaid
	case model.PaymentStatusFailed:
		status = model.PaymentDomainStatusFailed
	}
	currency := model.NormalizeCurrency(req.Currency)
	var createdID string
	err := tx.GetContext(ctx, &createdID, `
		INSERT INTO payments
			(ride_id, rider_id, driver_id, kind, amount_cents, currency, status,
			 payment_method_id, method_type, method_brand, method_last4, paid_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
		        CASE WHEN $7 = 'paid' THEN NOW() ELSE NULL END)
		ON CONFLICT (ride_id, kind) DO NOTHING
		RETURNING id`,
		req.RideID, req.RiderID, req.DriverID, req.Kind, req.AmountCents, currency, status,
		methodID, methodType, methodBrand, methodLast4)
	if errors.Is(err, sql.ErrNoRows) {
		existing := &model.Payment{}
		if qerr := tx.GetContext(ctx, existing, `
			SELECT `+paymentColumns+` FROM payments WHERE ride_id = $1 AND kind = $2`,
			req.RideID, req.Kind); qerr != nil {
			return nil, wrapDB("load existing payment obligation", qerr)
		}
		return existing, nil
	}
	if err != nil {
		return nil, wrapDB("insert payment obligation", err)
	}
	created := &model.Payment{}
	if err := tx.GetContext(ctx, created, `SELECT `+paymentColumns+` FROM payments WHERE id = $1`, createdID); err != nil {
		return nil, wrapDB("load created payment obligation", err)
	}
	// New obligations never fabricate a capture ledger entry: historical
	// legacy:capture rows came from migration 035 only, and a paid obligation
	// must have canonical attempt/webhook capture evidence.
	return created, nil
}

func (r *PaymentDomainRepo) FindPaymentByID(ctx context.Context, id string) (*model.Payment, error) {
	payment := &model.Payment{}
	if err := r.db.GetContext(ctx, payment, `
		SELECT `+paymentColumns+` FROM payments WHERE id = $1`, id); err != nil {
		return nil, wrapDB("load payment", err)
	}
	return payment, nil
}

func (r *PaymentDomainRepo) FindPaymentByRide(ctx context.Context, rideID, kind string) (*model.Payment, error) {
	if kind == "" {
		kind = model.PaymentKindRideFare
	}
	payment := &model.Payment{}
	if err := r.db.GetContext(ctx, payment, `
		SELECT `+paymentColumns+` FROM payments WHERE ride_id = $1 AND kind = $2`, rideID, kind); err != nil {
		return nil, wrapDB("load ride payment", err)
	}
	return payment, nil
}

func (r *PaymentDomainRepo) ListLedgerEntries(ctx context.Context, paymentID string) ([]model.PaymentLedgerEntry, error) {
	entries := []model.PaymentLedgerEntry{}
	if err := r.db.SelectContext(ctx, &entries, `
		SELECT `+ledgerColumns+`
		FROM payment_ledger_entries
		WHERE payment_id = $1
		ORDER BY created_at, id`, paymentID); err != nil {
		return nil, wrapDB("list payment ledger entries", err)
	}
	return entries, nil
}

func (r *PaymentDomainRepo) ListRefunds(ctx context.Context, paymentID string) ([]model.PaymentRefund, error) {
	refunds := []model.PaymentRefund{}
	if err := r.db.SelectContext(ctx, &refunds, `
		SELECT `+refundColumns+`
		FROM payment_refunds
		WHERE payment_id = $1
		ORDER BY created_at DESC, id DESC`, paymentID); err != nil {
		return nil, wrapDB("list payment refunds", err)
	}
	return refunds, nil
}

func (r *PaymentDomainRepo) ListDisputes(ctx context.Context, paymentID string) ([]model.PaymentDispute, error) {
	disputes := []model.PaymentDispute{}
	if err := r.db.SelectContext(ctx, &disputes, `
		SELECT `+disputeColumns+`
		FROM payment_disputes
		WHERE payment_id = $1
		ORDER BY created_at DESC, id DESC`, paymentID); err != nil {
		return nil, wrapDB("list payment disputes", err)
	}
	return disputes, nil
}

func (r *PaymentDomainRepo) GetPaymentTotals(ctx context.Context, paymentID string) (*model.PaymentTotals, error) {
	totals := &model.PaymentTotals{}
	if err := r.db.GetContext(ctx, totals, `
		SELECT p.id AS payment_id,
		       p.currency,
		       p.amount_cents,
		       COALESCE(SUM(e.amount_cents) FILTER (WHERE e.entry_type = 'capture'), 0)::bigint AS captured_cents,
		       COALESCE(-SUM(e.amount_cents) FILTER (WHERE e.entry_type = 'refund'), 0)::bigint AS refunded_cents,
		       COALESCE(-SUM(e.amount_cents) FILTER (WHERE e.entry_type = 'chargeback'), 0)::bigint AS chargeback_cents,
		       COALESCE(SUM(e.amount_cents) FILTER (WHERE e.entry_type = 'adjustment'), 0)::bigint AS adjustment_cents,
		       COALESCE(SUM(e.amount_cents) FILTER (
		           WHERE e.entry_type IN ('capture','refund','chargeback','adjustment')), 0)::bigint AS net_cents,
		       COALESCE(SUM(e.amount_cents) FILTER (WHERE e.entry_type = 'tip'), 0)::bigint AS tip_cents,
		       COALESCE(SUM(e.amount_cents) FILTER (WHERE e.entry_type = 'fee'), 0)::bigint AS fee_cents
		FROM payments p
		LEFT JOIN payment_ledger_entries e ON e.payment_id = p.id
		WHERE p.id = $1
		GROUP BY p.id, p.currency, p.amount_cents`, paymentID); err != nil {
		return nil, wrapDB("load payment totals", err)
	}
	return totals, nil
}

func ledgerNetTx(ctx context.Context, tx *sqlx.Tx, paymentID string) (captured, refunded, chargeback, adjustment, net int64, err error) {
	var row struct {
		Captured   int64 `db:"captured"`
		Refunded   int64 `db:"refunded"`
		Chargeback int64 `db:"chargeback"`
		Adjustment int64 `db:"adjustment"`
		Net        int64 `db:"net"`
	}
	if qerr := tx.GetContext(ctx, &row, `
		SELECT
			COALESCE(SUM(amount_cents) FILTER (WHERE entry_type = 'capture'), 0)::bigint AS captured,
			COALESCE(-SUM(amount_cents) FILTER (WHERE entry_type = 'refund'), 0)::bigint AS refunded,
			COALESCE(-SUM(amount_cents) FILTER (WHERE entry_type = 'chargeback'), 0)::bigint AS chargeback,
			COALESCE(SUM(amount_cents) FILTER (WHERE entry_type = 'adjustment'), 0)::bigint AS adjustment,
			COALESCE(SUM(amount_cents) FILTER (
				WHERE entry_type IN ('capture','refund','chargeback','adjustment')), 0)::bigint AS net
		FROM payment_ledger_entries
		WHERE payment_id = $1`, paymentID); qerr != nil {
		return 0, 0, 0, 0, 0, wrapDB("load payment ledger totals", qerr)
	}
	return row.Captured, row.Refunded, row.Chargeback, row.Adjustment, row.Net, nil
}

func recomputePaymentStatusTx(ctx context.Context, tx *sqlx.Tx, paymentID string, now time.Time) error {
	var openKind string
	err := tx.GetContext(ctx, &openKind, `
		SELECT kind FROM payment_disputes
		WHERE payment_id = $1 AND status = 'open'
		ORDER BY created_at DESC LIMIT 1`, paymentID)
	switch {
	case err == nil:
		status := model.PaymentDomainStatusDisputed
		if openKind == model.PaymentDisputeKindChargeback {
			status = model.PaymentDomainStatusChargeback
		}
		_, uerr := tx.ExecContext(ctx, `
			UPDATE payments SET status = $2, updated_at = $3 WHERE id = $1`, paymentID, status, now)
		if uerr != nil {
			return wrapDB("update payment dispute status", uerr)
		}
		return nil
	case !errors.Is(err, sql.ErrNoRows):
		return wrapDB("load open payment dispute", err)
	}
	captured, refunded, chargeback, _, net, lerr := ledgerNetTx(ctx, tx, paymentID)
	if lerr != nil {
		return lerr
	}
	var amountCents int64
	if err := tx.GetContext(ctx, &amountCents, `SELECT amount_cents FROM payments WHERE id = $1`, paymentID); err != nil {
		return wrapDB("load payment amount", err)
	}
	status := model.PaymentDomainStatusPending
	switch {
	case captured <= 0 && chargeback > 0:
		status = model.PaymentDomainStatusChargeback
	case captured > 0 && net <= 0:
		status = model.PaymentDomainStatusRefunded
	case captured > 0 && (refunded > 0 || chargeback > 0 || net < amountCents):
		status = model.PaymentDomainStatusPartiallyRefunded
	case captured > 0:
		status = model.PaymentDomainStatusPaid
	}
	_, uerr := tx.ExecContext(ctx, `
		UPDATE payments SET status = $2, updated_at = $3 WHERE id = $1`, paymentID, status, now)
	if uerr != nil {
		return wrapDB("update payment status", uerr)
	}
	return nil
}

func advisoryLockTx(ctx context.Context, tx *sqlx.Tx, key string) error {
	if strings.TrimSpace(key) == "" {
		return nil
	}
	if _, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, key); err != nil {
		return wrapDB("lock payment idempotency key", err)
	}
	return nil
}

func (r *PaymentDomainRepo) CreateRefund(ctx context.Context, req CreateRefundRequest) (*model.PaymentRefund, bool, error) {
	req.IdempotencyKey = strings.TrimSpace(req.IdempotencyKey)
	if req.AmountCents <= 0 {
		return nil, false, fmt.Errorf("create refund: amount_cents must be positive: %w", ErrConflict)
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, false, wrapDB("begin payment refund", err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := advisoryLockTx(ctx, tx, "refund:"+req.IdempotencyKey); err != nil {
		return nil, false, err
	}
	if req.IdempotencyKey != "" {
		existing := &model.PaymentRefund{}
		qerr := tx.GetContext(ctx, existing, `
			SELECT `+refundColumns+` FROM payment_refunds WHERE idempotency_key = $1`, req.IdempotencyKey)
		if qerr == nil {
			if existing.PaymentID != req.PaymentID {
				return nil, false, fmt.Errorf("create refund: idempotency key belongs to another payment: %w", ErrConflict)
			}
			if cerr := tx.Commit(); cerr != nil {
				return nil, false, wrapDB("commit refund replay", cerr)
			}
			return existing, false, nil
		}
		if !errors.Is(qerr, sql.ErrNoRows) {
			return nil, false, wrapDB("check refund idempotency key", qerr)
		}
	}
	payment := &model.Payment{}
	if qerr := tx.GetContext(ctx, payment, `
		SELECT `+paymentColumns+` FROM payments WHERE id = $1 FOR UPDATE`, req.PaymentID); qerr != nil {
		return nil, false, wrapDB("lock payment for refund", qerr)
	}
	if payment.MethodType == model.PaymentMethodTypeCash {
		return nil, false, fmt.Errorf("create refund: cash payments are settled directly with the driver: %w: %w",
			ErrConflict, ErrCashPaymentOperationDenied)
	}
	currency := model.NormalizeCurrency(req.Currency)
	if strings.TrimSpace(req.Currency) != "" && currency != payment.Currency {
		return nil, false, fmt.Errorf("create refund: currency %s does not match payment currency %s: %w",
			currency, payment.Currency, ErrConflict)
	}
	_, _, _, _, net, lerr := ledgerNetTx(ctx, tx, payment.ID)
	if lerr != nil {
		return nil, false, lerr
	}
	if net <= 0 || req.AmountCents > net {
		return nil, false, fmt.Errorf("create refund: amount %d exceeds refundable captured amount %d: %w",
			req.AmountCents, net, ErrConflict)
	}
	now := time.Now().UTC()
	refund := &model.PaymentRefund{}
	if qerr := tx.GetContext(ctx, refund, `
		INSERT INTO payment_refunds
			(payment_id, amount_cents, currency, status, reason, provider_refund_id, idempotency_key, actor, created_at, updated_at)
		VALUES ($1, $2, $3, 'succeeded', $4, $5, $6, $7, $8, $8)
		RETURNING `+refundColumns,
		payment.ID, req.AmountCents, payment.Currency, strings.TrimSpace(req.Reason),
		strings.TrimSpace(req.ProviderRefundID), req.IdempotencyKey, strings.TrimSpace(req.Actor), now); qerr != nil {
		return nil, false, wrapDB("insert payment refund", qerr)
	}
	if _, lerr := tx.ExecContext(ctx, `
		INSERT INTO payment_ledger_entries
			(payment_id, ride_id, entry_type, amount_cents, currency, provider_reference, idempotency_key, actor, created_at)
		VALUES ($1, $2, 'refund', $3, $4, $5, $6, $7, $8)
		ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING`,
		payment.ID, payment.RideID, -req.AmountCents, payment.Currency, refund.ProviderRefundID,
		"refund:"+refund.ID, strings.TrimSpace(req.Actor), now); lerr != nil {
		return nil, false, wrapDB("insert refund ledger entry", lerr)
	}
	if uerr := recomputePaymentStatusTx(ctx, tx, payment.ID, now); uerr != nil {
		return nil, false, uerr
	}
	if cerr := tx.Commit(); cerr != nil {
		return nil, false, wrapDB("commit payment refund", cerr)
	}
	return refund, true, nil
}

func (r *PaymentDomainRepo) CreateDispute(ctx context.Context, req CreateDisputeRequest) (*model.PaymentDispute, bool, error) {
	req.IdempotencyKey = strings.TrimSpace(req.IdempotencyKey)
	if !model.IsValidPaymentDisputeKind(req.Kind) {
		return nil, false, fmt.Errorf("create dispute: invalid kind %q", req.Kind)
	}
	if req.AmountCents <= 0 {
		return nil, false, fmt.Errorf("create dispute: amount_cents must be positive: %w", ErrConflict)
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, false, wrapDB("begin payment dispute", err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := advisoryLockTx(ctx, tx, "dispute:"+req.IdempotencyKey); err != nil {
		return nil, false, err
	}
	if req.IdempotencyKey != "" {
		existing := &model.PaymentDispute{}
		qerr := tx.GetContext(ctx, existing, `
			SELECT `+disputeColumns+` FROM payment_disputes WHERE idempotency_key = $1`, req.IdempotencyKey)
		if qerr == nil {
			if existing.PaymentID != req.PaymentID {
				return nil, false, fmt.Errorf("create dispute: idempotency key belongs to another payment: %w", ErrConflict)
			}
			if cerr := tx.Commit(); cerr != nil {
				return nil, false, wrapDB("commit dispute replay", cerr)
			}
			return existing, false, nil
		}
		if !errors.Is(qerr, sql.ErrNoRows) {
			return nil, false, wrapDB("check dispute idempotency key", qerr)
		}
	}
	if req.ProviderDisputeID != "" {
		existing := &model.PaymentDispute{}
		qerr := tx.GetContext(ctx, existing, `
			SELECT `+disputeColumns+` FROM payment_disputes WHERE provider_dispute_id = $1`, req.ProviderDisputeID)
		if qerr == nil {
			if cerr := tx.Commit(); cerr != nil {
				return nil, false, wrapDB("commit provider dispute replay", cerr)
			}
			return existing, false, nil
		}
		if !errors.Is(qerr, sql.ErrNoRows) {
			return nil, false, wrapDB("check provider dispute id", qerr)
		}
	}
	payment := &model.Payment{}
	if qerr := tx.GetContext(ctx, payment, `
		SELECT `+paymentColumns+` FROM payments WHERE id = $1 FOR UPDATE`, req.PaymentID); qerr != nil {
		return nil, false, wrapDB("lock payment for dispute", qerr)
	}
	if payment.MethodType == model.PaymentMethodTypeCash {
		return nil, false, fmt.Errorf("create dispute: cash payments are settled directly with the driver: %w: %w",
			ErrConflict, ErrCashPaymentOperationDenied)
	}
	currency := model.NormalizeCurrency(req.Currency)
	if strings.TrimSpace(req.Currency) != "" && currency != payment.Currency {
		return nil, false, fmt.Errorf("create dispute: currency %s does not match payment currency %s: %w",
			currency, payment.Currency, ErrConflict)
	}
	if req.AmountCents > payment.AmountCents {
		return nil, false, fmt.Errorf("create dispute: amount %d exceeds payment amount %d: %w",
			req.AmountCents, payment.AmountCents, ErrConflict)
	}
	_, _, _, _, net, lerr := ledgerNetTx(ctx, tx, payment.ID)
	if lerr != nil {
		return nil, false, lerr
	}
	if net <= 0 || req.AmountCents > net {
		return nil, false, fmt.Errorf("create dispute: amount %d exceeds captured ledger balance %d: %w",
			req.AmountCents, net, ErrConflict)
	}
	now := time.Now().UTC()
	dispute := &model.PaymentDispute{}
	if qerr := tx.GetContext(ctx, dispute, `
		INSERT INTO payment_disputes
			(payment_id, kind, provider_dispute_id, provider_event_id, amount_cents, currency,
			 status, reason, idempotency_key, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, 'open', $7, $8, $9, $9)
		RETURNING `+disputeColumns,
		payment.ID, req.Kind, strings.TrimSpace(req.ProviderDisputeID), strings.TrimSpace(req.ProviderEventID),
		req.AmountCents, payment.Currency, strings.TrimSpace(req.Reason), req.IdempotencyKey, now); qerr != nil {
		return nil, false, wrapDB("insert payment dispute", qerr)
	}
	if _, lerr := tx.ExecContext(ctx, `
		INSERT INTO payment_ledger_entries
			(payment_id, ride_id, entry_type, amount_cents, currency, provider_reference, idempotency_key, actor, created_at)
		VALUES ($1, $2, 'chargeback', $3, $4, $5, $6, $7, $8)
		ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING`,
		payment.ID, payment.RideID, -req.AmountCents, payment.Currency,
		firstNonEmpty(dispute.ProviderDisputeID, dispute.ID), "dispute:"+dispute.ID,
		strings.TrimSpace(req.Actor), now); lerr != nil {
		return nil, false, wrapDB("insert dispute ledger entry", lerr)
	}
	if uerr := recomputePaymentStatusTx(ctx, tx, payment.ID, now); uerr != nil {
		return nil, false, uerr
	}
	if cerr := tx.Commit(); cerr != nil {
		return nil, false, wrapDB("commit payment dispute", cerr)
	}
	return dispute, true, nil
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func (r *PaymentDomainRepo) ResolveDispute(ctx context.Context, req ResolveDisputeRequest) (*model.PaymentDispute, error) {
	if !model.IsValidPaymentDisputeStatus(req.Status) || req.Status == model.PaymentDisputeStatusOpen {
		return nil, fmt.Errorf("resolve dispute: unsupported terminal status %q", req.Status)
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin resolve dispute", err)
	}
	defer func() { _ = tx.Rollback() }()

	dispute := &model.PaymentDispute{}
	if qerr := tx.GetContext(ctx, dispute, `
		SELECT `+disputeColumns+` FROM payment_disputes
		WHERE id = $1 AND payment_id = $2 FOR UPDATE`, req.DisputeID, req.PaymentID); qerr != nil {
		return nil, wrapDB("lock payment dispute", qerr)
	}
	if dispute.Status == req.Status {
		if cerr := tx.Commit(); cerr != nil {
			return nil, wrapDB("commit dispute resolve replay", cerr)
		}
		return dispute, nil
	}
	if dispute.Status != model.PaymentDisputeStatusOpen {
		return nil, fmt.Errorf("resolve dispute: dispute is already %s: %w", dispute.Status, ErrConflict)
	}
	// Lock the payment after the dispute to keep lock ordering consistent.
	var paymentMethodType string
	if lerr := tx.GetContext(ctx, &paymentMethodType,
		`SELECT method_type FROM payments WHERE id = $1 FOR UPDATE`, dispute.PaymentID); lerr != nil {
		return nil, wrapDB("lock payment for dispute resolve", lerr)
	}
	if paymentMethodType == model.PaymentMethodTypeCash {
		return nil, fmt.Errorf("resolve dispute: cash payments are settled directly with the driver: %w: %w",
			ErrConflict, ErrCashPaymentOperationDenied)
	}
	resolved := &model.PaymentDispute{}
	if qerr := tx.GetContext(ctx, resolved, `
		UPDATE payment_disputes
		SET status = $2, resolved_at = $3, updated_at = $3
		WHERE id = $1 AND status = 'open'
		RETURNING `+disputeColumns, dispute.ID, req.Status, now); qerr != nil {
		if errors.Is(qerr, sql.ErrNoRows) {
			return nil, fmt.Errorf("resolve dispute: %w: %w", ErrConflict, qerr)
		}
		return nil, wrapDB("update payment dispute", qerr)
	}
	if req.Status == model.PaymentDisputeStatusWon {
		// Compensating adjustment reverses the original negative chargeback.
		if _, lerr := tx.ExecContext(ctx, `
			INSERT INTO payment_ledger_entries
				(payment_id, ride_id, entry_type, amount_cents, currency, provider_reference, idempotency_key, actor, created_at)
			SELECT id, ride_id, 'adjustment', $2, currency, $3, $4, $5, $6
			FROM payments WHERE id = $1
			ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING`,
			dispute.PaymentID, dispute.AmountCents,
			firstNonEmpty(dispute.ProviderDisputeID, dispute.ID), "dispute-won:"+dispute.ID,
			strings.TrimSpace(req.Actor), now); lerr != nil {
			return nil, wrapDB("insert dispute won adjustment", lerr)
		}
	}
	if uerr := recomputePaymentStatusTx(ctx, tx, dispute.PaymentID, now); uerr != nil {
		return nil, uerr
	}
	if cerr := tx.Commit(); cerr != nil {
		return nil, wrapDB("commit dispute resolve", cerr)
	}
	return resolved, nil
}

func (r *PaymentDomainRepo) ProcessWebhookEvent(ctx context.Context, req ProcessWebhookEventRequest) (*WebhookProcessResult, error) {
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	payload := req.Payload
	if len(payload) == 0 {
		payload = json.RawMessage(`{}`)
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin payment webhook", err)
	}
	defer func() { _ = tx.Rollback() }()

	event := &model.PaymentWebhookEvent{}
	qerr := tx.GetContext(ctx, event, `
		INSERT INTO payment_webhook_events
			(provider, provider_event_id, event_type, payload_hash, signature, signature_timestamp,
			 payload, status, error, attempts, received_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, 'received', '', 1, $8)
		ON CONFLICT (provider, provider_event_id) DO NOTHING
		RETURNING `+webhookColumns,
		req.Provider, req.ProviderEventID, req.EventType, req.PayloadHash, req.Signature,
		req.SignatureTimestamp, string(payload), now)
	if errors.Is(qerr, sql.ErrNoRows) {
		if serr := tx.GetContext(ctx, event, `
			SELECT `+webhookColumns+` FROM payment_webhook_events
			WHERE provider = $1 AND provider_event_id = $2 FOR UPDATE`,
			req.Provider, req.ProviderEventID); serr != nil {
			return nil, wrapDB("load existing webhook event", serr)
		}
		if event.Status == model.WebhookStatusProcessed || event.Status == model.WebhookStatusIgnored {
			if cerr := tx.Commit(); cerr != nil {
				return nil, wrapDB("commit webhook replay", cerr)
			}
			return &WebhookProcessResult{Event: event, Duplicate: true, Ignored: event.Status == model.WebhookStatusIgnored}, nil
		}
		if rerr := tx.GetContext(ctx, event, `
			UPDATE payment_webhook_events
			SET status = 'received', error = '', attempts = attempts + 1, event_type = $3,
			    payload_hash = $4, signature = $5, signature_timestamp = $6, payload = $7::jsonb
			WHERE id = $1 AND provider_event_id = $2
			RETURNING `+webhookColumns,
			event.ID, req.ProviderEventID, req.EventType, req.PayloadHash, req.Signature,
			req.SignatureTimestamp, string(payload)); rerr != nil {
			return nil, wrapDB("retry webhook event", rerr)
		}
	} else if qerr != nil {
		return nil, wrapDB("record webhook event", qerr)
	}

	ignored, applyErr := r.applyWebhookTx(ctx, tx, event, req, now)
	if applyErr != nil {
		if _, uerr := tx.ExecContext(ctx, `
			UPDATE payment_webhook_events
			SET status = 'failed', error = $2
			WHERE id = $1`, event.ID, truncatePaymentError(applyErr.Error())); uerr != nil {
			return nil, wrapDB("mark webhook failed", uerr)
		}
		if cerr := tx.Commit(); cerr != nil {
			return nil, wrapDB("commit failed webhook", cerr)
		}
		return &WebhookProcessResult{Event: event, Duplicate: false}, applyErr
	}
	finalStatus := model.WebhookStatusProcessed
	if ignored {
		finalStatus = model.WebhookStatusIgnored
	}
	if _, uerr := tx.ExecContext(ctx, `
		UPDATE payment_webhook_events
		SET status = $2, error = '', processed_at = $3
		WHERE id = $1`, event.ID, finalStatus, now); uerr != nil {
		return nil, wrapDB("mark webhook processed", uerr)
	}
	if cerr := tx.Commit(); cerr != nil {
		return nil, wrapDB("commit webhook processed", cerr)
	}
	event.Status = finalStatus
	event.ProcessedAt = &now
	return &WebhookProcessResult{Event: event, Duplicate: false, Ignored: ignored}, nil
}

func truncatePaymentError(msg string) string {
	if len(msg) <= 2048 {
		return msg
	}
	return msg[:2048]
}

func (r *PaymentDomainRepo) applyWebhookTx(ctx context.Context, tx *sqlx.Tx, event *model.PaymentWebhookEvent, req ProcessWebhookEventRequest, now time.Time) (bool, error) {
	eventType := strings.ToLower(strings.TrimSpace(req.EventType))
	switch eventType {
	case "payment.succeeded", "payment_intent.succeeded", "charge.succeeded":
		if err := applySucceededWebhookTx(ctx, tx, req, now); err != nil {
			return false, err
		}
		return false, nil
	case "payment.failed", "payment_intent.payment_failed", "charge.failed":
		if err := applyFailedWebhookTx(ctx, tx, req, now); err != nil {
			return false, err
		}
		return false, nil
	case "charge.dispute.created", "chargeback.created":
		if err := applyDisputeWebhookTx(ctx, tx, req, event, now); err != nil {
			return false, err
		}
		return false, nil
	case "charge.refunded", "refund.succeeded":
		if err := applyRefundWebhookTx(ctx, tx, req, event, now); err != nil {
			return false, err
		}
		return false, nil
	default:
		return true, nil
	}
}

func applySucceededWebhookTx(ctx context.Context, tx *sqlx.Tx, req ProcessWebhookEventRequest, now time.Time) error {
	attempt := &model.PaymentAttempt{}
	qerr := tx.GetContext(ctx, attempt, `
		SELECT `+paymentAttemptColumns+`
		FROM payment_attempts
		WHERE ($1 <> '' AND id::text = $1)
		   OR ($2 <> '' AND provider_charge_id = $2)
		ORDER BY created_at DESC, id DESC
		LIMIT 1
		FOR UPDATE`, req.AttemptID, req.ProviderChargeID)
	if qerr != nil {
		return fmt.Errorf("apply payment.succeeded webhook: payment attempt not found: %w", wrapDB("find attempt", qerr))
	}
	if req.AmountCents > 0 && req.AmountCents != attempt.AmountCents {
		return fmt.Errorf("apply payment.succeeded webhook: amount %d does not match attempt %d", req.AmountCents, attempt.AmountCents)
	}
	if strings.TrimSpace(req.Currency) != "" && model.NormalizeCurrency(req.Currency) != attempt.Currency {
		return fmt.Errorf("apply payment.succeeded webhook: currency %s does not match attempt %s",
			model.NormalizeCurrency(req.Currency), attempt.Currency)
	}
	paymentID := ""
	paymentKind := model.PaymentKindRideFare
	if attempt.PaymentID != nil {
		paymentID = *attempt.PaymentID
		if kerr := tx.GetContext(ctx, &paymentKind, `SELECT kind FROM payments WHERE id = $1`, paymentID); kerr != nil {
			return wrapDB("load webhook attempt payment kind", kerr)
		}
	} else {
		payment, perr := ensurePaymentTx(ctx, tx, EnsurePaymentRequest{
			RideID: attempt.RideID, RiderID: attempt.RiderID, PaymentMethodID: attempt.PaymentMethodID,
			Kind: model.PaymentKindRideFare, AmountCents: attempt.AmountCents, Currency: attempt.Currency,
		})
		if perr != nil {
			return perr
		}
		if payment != nil {
			paymentID = payment.ID
			paymentKind = payment.Kind
		}
	}
	chargeID := firstNonEmpty(req.ProviderChargeID, attempt.ProviderChargeID)
	switch attempt.Status {
	case model.PaymentAttemptStatusPaid:
		// Already finalized (possibly by the synchronous path). Ensure the
		// capture ledger row exists idempotently and never double-apply.
	case model.PaymentAttemptStatusPending, model.PaymentAttemptStatusProcessing:
		updated := &model.PaymentAttempt{}
		if uerr := tx.GetContext(ctx, updated, `
			UPDATE payment_attempts
			SET status = 'paid', provider_charge_id = $2, provider_event_id = $3,
			    failure_code = '', failure_detail = '', finished_at = $4
			WHERE id = $1 AND status IN ('pending','processing')
			RETURNING `+paymentAttemptColumns, attempt.ID, chargeID, req.ProviderEventID, now); uerr != nil {
			return wrapDB("finalize attempt from webhook", uerr)
		}
		if paymentKind == model.PaymentKindRideFare {
			if _, uerr := tx.ExecContext(ctx, `
				UPDATE rides
				SET payment_status = 'paid', payment_paid_at = $2, payment_failed_at = NULL,
				    payment_failure_reason = '', updated_at = NOW()
				WHERE id = $1
				  AND payment_method_id IS NOT DISTINCT FROM $3::uuid
				  AND payment_status <> 'paid'`, attempt.RideID, now, attempt.PaymentMethodID); uerr != nil {
				return wrapDB("update ride paid from webhook", uerr)
			}
		}
		if paymentID != "" {
			if _, uerr := tx.ExecContext(ctx, `
				UPDATE payments
				SET status = 'paid', paid_at = $2, failed_at = NULL, failure_reason = '',
				    provider_payment_id = $3, updated_at = $4
				WHERE id = $1
				  AND status <> 'paid'
				  AND payment_method_id IS NOT DISTINCT FROM $5::uuid`,
				paymentID, now, chargeID, now, attempt.PaymentMethodID); uerr != nil {
				return wrapDB("update payment paid from webhook", uerr)
			}
		}
	default:
		return fmt.Errorf("apply payment.succeeded webhook: attempt is already %s", attempt.Status)
	}
	if paymentID != "" {
		if _, lerr := tx.ExecContext(ctx, `
			INSERT INTO payment_ledger_entries
				(payment_id, ride_id, entry_type, amount_cents, currency, provider_reference,
				 idempotency_key, actor, created_at)
			VALUES ($1, $2, 'capture', $3, $4, $5, $6, 'system:webhook', $7)
			ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING`,
			paymentID, attempt.RideID, attempt.AmountCents, attempt.Currency, chargeID,
			"capture:"+attempt.ID, now); lerr != nil {
			return wrapDB("insert webhook capture ledger entry", lerr)
		}
	}
	return nil
}

func applyFailedWebhookTx(ctx context.Context, tx *sqlx.Tx, req ProcessWebhookEventRequest, now time.Time) error {
	attempt := &model.PaymentAttempt{}
	qerr := tx.GetContext(ctx, attempt, `
		SELECT `+paymentAttemptColumns+`
		FROM payment_attempts
		WHERE ($1 <> '' AND id::text = $1)
		   OR ($2 <> '' AND provider_charge_id = $2)
		ORDER BY created_at DESC, id DESC
		LIMIT 1
		FOR UPDATE`, req.AttemptID, req.ProviderChargeID)
	if qerr != nil {
		return fmt.Errorf("apply payment.failed webhook: payment attempt not found: %w", wrapDB("find attempt", qerr))
	}
	if attempt.Status == model.PaymentAttemptStatusPaid {
		// A failed webhook must never flip an already-paid payment back.
		return nil
	}
	if attempt.Status == model.PaymentAttemptStatusFailed {
		return nil
	}
	code := model.NormalizePaymentFailureCode(req.FailureCode)
	if _, uerr := tx.ExecContext(ctx, `
		UPDATE payment_attempts
		SET status = 'failed', failure_code = $2, failure_detail = $3,
		    provider_event_id = $4, finished_at = $5
		WHERE id = $1 AND status IN ('pending','processing')
		RETURNING `+paymentAttemptColumns,
		attempt.ID, code, strings.TrimSpace(req.Reason), req.ProviderEventID, now); uerr != nil && !errors.Is(uerr, sql.ErrNoRows) {
		return wrapDB("finalize failed attempt from webhook", uerr)
	}
	paymentKind := model.PaymentKindRideFare
	if attempt.PaymentID != nil {
		if kerr := tx.GetContext(ctx, &paymentKind, `SELECT kind FROM payments WHERE id = $1`, *attempt.PaymentID); kerr != nil {
			return wrapDB("load webhook attempt payment kind", kerr)
		}
	}
	if paymentKind == model.PaymentKindRideFare {
		if _, uerr := tx.ExecContext(ctx, `
			UPDATE rides
			SET payment_status = 'failed', payment_paid_at = NULL, payment_failed_at = $2,
			    payment_failure_reason = $3, updated_at = NOW()
			WHERE id = $1
			  AND payment_method_id IS NOT DISTINCT FROM $4::uuid
			  AND payment_status <> 'paid'`, attempt.RideID, now, code, attempt.PaymentMethodID); uerr != nil {
			return wrapDB("update ride failed from webhook", uerr)
		}
	}
	if attempt.PaymentID != nil {
		if _, uerr := tx.ExecContext(ctx, `
			UPDATE payments
			SET status = 'failed', failed_at = $2, paid_at = NULL, failure_reason = $3, updated_at = $2
			WHERE id = $1
			  AND status <> 'paid'
			  AND payment_method_id IS NOT DISTINCT FROM $4::uuid`,
			*attempt.PaymentID, now, code, attempt.PaymentMethodID); uerr != nil {
			return wrapDB("update payment failed from webhook", uerr)
		}
	}
	return nil
}

func findWebhookPaymentTx(ctx context.Context, tx *sqlx.Tx, paymentID, attemptID, providerChargeID string) (*model.Payment, error) {
	if paymentID != "" {
		payment := &model.Payment{}
		if err := tx.GetContext(ctx, payment, `
			SELECT `+paymentColumns+` FROM payments WHERE id = $1 FOR UPDATE`, paymentID); err != nil {
			return nil, wrapDB("lock webhook payment", err)
		}
		return payment, nil
	}
	attempt := &model.PaymentAttempt{}
	qerr := tx.GetContext(ctx, attempt, `
		SELECT `+paymentAttemptColumns+`
		FROM payment_attempts
		WHERE ($1 <> '' AND id::text = $1)
		   OR ($2 <> '' AND provider_charge_id = $2)
		ORDER BY created_at DESC, id DESC
		LIMIT 1
		FOR UPDATE`, attemptID, providerChargeID)
	if qerr == nil && attempt.PaymentID != nil {
		payment := &model.Payment{}
		if err := tx.GetContext(ctx, payment, `
			SELECT `+paymentColumns+` FROM payments WHERE id = $1 FOR UPDATE`, *attempt.PaymentID); err != nil {
			return nil, wrapDB("lock webhook payment", err)
		}
		return payment, nil
	}
	if qerr == nil {
		payment := &model.Payment{}
		perr := tx.GetContext(ctx, payment, `
			SELECT `+paymentColumns+` FROM payments
			WHERE ride_id = $1 AND kind = 'ride_fare' FOR UPDATE`, attempt.RideID)
		if perr != nil {
			return nil, wrapDB("lock webhook ride payment", perr)
		}
		return payment, nil
	}
	return nil, fmt.Errorf("find payment for webhook: %w", wrapDB("find attempt", qerr))
}

func applyDisputeWebhookTx(ctx context.Context, tx *sqlx.Tx, req ProcessWebhookEventRequest, event *model.PaymentWebhookEvent, now time.Time) error {
	payment, err := findWebhookPaymentTx(ctx, tx, req.PaymentID, req.AttemptID, req.ProviderChargeID)
	if err != nil {
		return err
	}
	kind := model.PaymentDisputeKindDispute
	if strings.Contains(strings.ToLower(req.EventType), "chargeback") {
		kind = model.PaymentDisputeKindChargeback
	}
	amount := req.AmountCents
	if amount <= 0 {
		amount = payment.AmountCents
	}
	if amount > payment.AmountCents {
		return fmt.Errorf("apply dispute webhook: amount %d exceeds payment amount %d", amount, payment.AmountCents)
	}
	if currency := model.NormalizeCurrency(req.Currency); req.Currency != "" && currency != payment.Currency {
		return fmt.Errorf("apply dispute webhook: currency %s does not match payment %s", currency, payment.Currency)
	}
	idem := "webhook:dispute:" + event.Provider + ":" + event.ProviderEventID
	var existingID string
	qerr := tx.GetContext(ctx, &existingID, `
		SELECT id FROM payment_disputes WHERE idempotency_key = $1`, idem)
	if qerr == nil {
		return nil
	}
	if !errors.Is(qerr, sql.ErrNoRows) {
		return wrapDB("check webhook dispute", qerr)
	}
	dispute := &model.PaymentDispute{}
	if qerr := tx.GetContext(ctx, dispute, `
		INSERT INTO payment_disputes
			(payment_id, kind, provider_dispute_id, provider_event_id, amount_cents, currency,
			 status, reason, idempotency_key, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, 'open', $7, $8, $9, $9)
		RETURNING `+disputeColumns,
		payment.ID, kind, strings.TrimSpace(req.ProviderDisputeID), event.ProviderEventID,
		amount, payment.Currency, strings.TrimSpace(req.Reason), idem, now); qerr != nil {
		return wrapDB("insert webhook dispute", qerr)
	}
	if _, lerr := tx.ExecContext(ctx, `
		INSERT INTO payment_ledger_entries
			(payment_id, ride_id, entry_type, amount_cents, currency, provider_reference,
			 idempotency_key, actor, created_at)
		VALUES ($1, $2, 'chargeback', $3, $4, $5, $6, 'system:webhook', $7)
		ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING`,
		payment.ID, payment.RideID, -amount, payment.Currency,
		firstNonEmpty(dispute.ProviderDisputeID, dispute.ID), "dispute:"+dispute.ID, now); lerr != nil {
		return wrapDB("insert webhook dispute ledger entry", lerr)
	}
	return recomputePaymentStatusTx(ctx, tx, payment.ID, now)
}

func applyRefundWebhookTx(ctx context.Context, tx *sqlx.Tx, req ProcessWebhookEventRequest, event *model.PaymentWebhookEvent, now time.Time) error {
	payment, err := findWebhookPaymentTx(ctx, tx, req.PaymentID, req.AttemptID, req.ProviderChargeID)
	if err != nil {
		return err
	}
	amount := req.AmountCents
	if amount <= 0 {
		return fmt.Errorf("apply refund webhook: amount_cents must be positive")
	}
	if currency := model.NormalizeCurrency(req.Currency); req.Currency != "" && currency != payment.Currency {
		return fmt.Errorf("apply refund webhook: currency %s does not match payment %s", currency, payment.Currency)
	}
	_, _, _, _, net, lerr := ledgerNetTx(ctx, tx, payment.ID)
	if lerr != nil {
		return lerr
	}
	idem := "webhook:refund:" + event.Provider + ":" + event.ProviderEventID
	var existingID string
	qerr := tx.GetContext(ctx, &existingID, `
		SELECT id FROM payment_refunds WHERE idempotency_key = $1`, idem)
	if qerr == nil {
		return nil
	}
	if !errors.Is(qerr, sql.ErrNoRows) {
		return wrapDB("check webhook refund", qerr)
	}
	if amount > net {
		return fmt.Errorf("apply refund webhook: amount %d exceeds captured balance %d", amount, net)
	}
	refund := &model.PaymentRefund{}
	if qerr := tx.GetContext(ctx, refund, `
		INSERT INTO payment_refunds
			(payment_id, amount_cents, currency, status, reason, provider_refund_id,
			 idempotency_key, actor, created_at, updated_at)
		VALUES ($1, $2, $3, 'succeeded', $4, $5, $6, 'system:webhook', $7, $7)
		RETURNING `+refundColumns,
		payment.ID, amount, payment.Currency, strings.TrimSpace(req.Reason),
		strings.TrimSpace(req.ProviderRefundID), idem, now); qerr != nil {
		return wrapDB("insert webhook refund", qerr)
	}
	if _, lerr := tx.ExecContext(ctx, `
		INSERT INTO payment_ledger_entries
			(payment_id, ride_id, entry_type, amount_cents, currency, provider_reference,
			 idempotency_key, actor, created_at)
		VALUES ($1, $2, 'refund', $3, $4, $5, $6, 'system:webhook', $7)
		ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING`,
		payment.ID, payment.RideID, -amount, payment.Currency,
		firstNonEmpty(refund.ProviderRefundID, refund.ID), "refund:"+refund.ID, now); lerr != nil {
		return wrapDB("insert webhook refund ledger entry", lerr)
	}
	return recomputePaymentStatusTx(ctx, tx, payment.ID, now)
}

func (r *PaymentDomainRepo) ReconcileBatch(ctx context.Context, req ReconcileBatchRequest) (*ReconcileBatchResult, error) {
	provider := strings.TrimSpace(req.Provider)
	batchID := strings.TrimSpace(req.BatchID)
	if provider == "" {
		return nil, errors.New("reconcile batch: provider is required")
	}
	if batchID == "" {
		return nil, errors.New("reconcile batch: batch_id is required")
	}
	result := &ReconcileBatchResult{Provider: provider, BatchID: batchID, Records: []model.PaymentReconciliationRecord{}}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin reconcile batch", err)
	}
	defer func() { _ = tx.Rollback() }()
	now := time.Now().UTC()
	for _, line := range req.Lines {
		lineID := strings.TrimSpace(line.LineID)
		if lineID == "" {
			return nil, errors.New("reconcile batch: line_id is required")
		}
		chargeID := strings.TrimSpace(line.ProviderChargeID)
		currency := model.NormalizeCurrency(line.Currency)
		var attempt struct {
			ID          string  `db:"id"`
			PaymentID   *string `db:"payment_id"`
			RideID      string  `db:"ride_id"`
			AmountCents int64   `db:"amount_cents"`
			Currency    string  `db:"currency"`
		}
		outcome := model.ReconciliationUnmatched
		detail := "provider charge not found"
		var paymentID, attemptID *string
		expected := int64(0)
		qerr := tx.GetContext(ctx, &attempt, `
			SELECT a.id, a.payment_id, a.ride_id, a.amount_cents, a.currency
			FROM payment_attempts a
			WHERE a.provider_charge_id = $1
			ORDER BY COALESCE(a.finished_at, a.created_at) DESC, a.id DESC
			LIMIT 1`, chargeID)
		switch {
		case qerr == nil:
			aid := attempt.ID
			attemptID = &aid
			paymentID = attempt.PaymentID
			if paymentID == nil {
				var pid string
				if perr := tx.GetContext(ctx, &pid, `
					SELECT id FROM payments WHERE ride_id = $1 AND kind = 'ride_fare'`, attempt.RideID); perr == nil {
					paymentID = &pid
				}
			}
			expected = attempt.AmountCents
			switch {
			case chargeID == "":
				outcome = model.ReconciliationUnmatched
				detail = "provider charge id is empty"
			case line.AmountCents != attempt.AmountCents:
				outcome = model.ReconciliationMismatched
				detail = fmt.Sprintf("amount %d does not match expected %d", line.AmountCents, attempt.AmountCents)
			case currency != model.NormalizeCurrency(attempt.Currency):
				outcome = model.ReconciliationMismatched
				detail = fmt.Sprintf("currency %s does not match expected %s", currency, attempt.Currency)
			default:
				outcome = model.ReconciliationMatched
				detail = ""
			}
		case !errors.Is(qerr, sql.ErrNoRows):
			return nil, wrapDB("find attempt for reconciliation line", qerr)
		case chargeID != "":
			var ledger struct {
				PaymentID   string `db:"payment_id"`
				RideID      string `db:"ride_id"`
				AmountCents int64  `db:"amount_cents"`
				Currency    string `db:"currency"`
			}
			lerr := tx.GetContext(ctx, &ledger, `
				SELECT payment_id, ride_id, amount_cents, currency
				FROM payment_ledger_entries
				WHERE entry_type = 'capture' AND provider_reference = $1
				ORDER BY created_at DESC LIMIT 1`, chargeID)
			switch {
			case lerr == nil:
				pid := ledger.PaymentID
				paymentID = &pid
				expected = ledger.AmountCents
				if line.AmountCents == ledger.AmountCents && currency == model.NormalizeCurrency(ledger.Currency) {
					outcome = model.ReconciliationMatched
					detail = ""
				} else {
					outcome = model.ReconciliationMismatched
					detail = fmt.Sprintf("settlement %d %s does not match capture %d %s",
						line.AmountCents, currency, ledger.AmountCents, ledger.Currency)
				}
			case !errors.Is(lerr, sql.ErrNoRows):
				return nil, wrapDB("find ledger capture for reconciliation line", lerr)
			}
		}
		record := &model.PaymentReconciliationRecord{}
		qerr = tx.GetContext(ctx, record, `
			INSERT INTO payment_reconciliation_records
				(provider, batch_id, line_id, provider_charge_id, payment_id, attempt_id,
				 amount_cents, currency, expected_amount_cents, outcome, detail, created_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
			ON CONFLICT (provider, batch_id, line_id) DO NOTHING
			RETURNING `+reconciliationColumns,
			provider, batchID, lineID, chargeID, paymentID, attemptID,
			line.AmountCents, currency, expected, outcome, detail, now)
		if errors.Is(qerr, sql.ErrNoRows) {
			if serr := tx.GetContext(ctx, record, `
				SELECT `+reconciliationColumns+`
				FROM payment_reconciliation_records
				WHERE provider = $1 AND batch_id = $2 AND line_id = $3`, provider, batchID, lineID); serr != nil {
				return nil, wrapDB("load existing reconciliation record", serr)
			}
		} else if qerr != nil {
			return nil, wrapDB("insert reconciliation record", qerr)
		}
		result.Records = append(result.Records, *record)
		switch record.Outcome {
		case model.ReconciliationMatched:
			result.Matched++
		case model.ReconciliationMismatched:
			result.Mismatched++
		default:
			result.Unmatched++
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, wrapDB("commit reconcile batch", err)
	}
	return result, nil
}

func (r *PaymentDomainRepo) PaymentOpsReport(ctx context.Context, req PaymentOpsReportRequest) (*model.PaymentOpsReport, error) {
	staleBefore := req.ProcessingStaleBefore
	if staleBefore.IsZero() {
		staleBefore = time.Now().UTC().Add(-30 * time.Second)
	}
	report := &model.PaymentOpsReport{}
	if err := r.db.GetContext(ctx, report, `
		SELECT
			(SELECT COUNT(*) FROM payment_webhook_events WHERE status = 'failed') AS failed_webhooks,
			(SELECT COUNT(*) FROM payment_webhook_events WHERE status = 'received') AS received_webhooks,
			(SELECT COUNT(*) FROM payment_reconciliation_records WHERE outcome = 'unmatched') AS unmatched_settlements,
			(SELECT COUNT(*) FROM payment_reconciliation_records WHERE outcome = 'mismatched') AS mismatched_settlements,
			(SELECT COUNT(*) FROM payment_attempts WHERE status = 'processing' AND started_at < $1) AS unresolved_processing_attempts,
			(SELECT COUNT(*) FROM payments WHERE status = 'failed') AS failed_payments,
			(SELECT COUNT(*) FROM payment_disputes WHERE status = 'open') AS open_disputes,
			(SELECT COUNT(*) FROM payments WHERE status = 'pending') AS pending_payments`, staleBefore); err != nil {
		return nil, wrapDB("load payment ops report", err)
	}
	return report, nil
}
