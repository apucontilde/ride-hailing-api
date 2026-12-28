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

// CancellationRepository owns the persisted cancellation reason catalog,
// versioned region-scoped fee policies, and the atomic cancellation mutation
// (api_plans/[rides]_cancellation_fees_and_reasons.md).
//
// CancelRideAtomic is the single money/cancellation transaction: the ride
// status CAS, reason/fee snapshot, payment obligation + fee ledger entry (only
// when the policy charges a positive fee), and ride.updated outbox event all
// commit together or not at all. A replayed/lost-race cancel writes nothing.
type CancellationRepository interface {
	FindCancellationReason(ctx context.Context, code, regionID string, at time.Time) (*model.CancellationReason, error)
	ListCancellationReasons(ctx context.Context, regionID string, at time.Time) ([]model.CancellationReason, error)
	ListCancellationFeePolicies(ctx context.Context, regionID string, at time.Time) ([]model.CancellationFeePolicy, error)

	CreateCancellationReason(ctx context.Context, reason *model.CancellationReason) (*model.CancellationReason, error)
	CreateCancellationReasonVersion(ctx context.Context, reason *model.CancellationReason, closeAt time.Time) (*model.CancellationReason, error)
	ArchiveCancellationReason(ctx context.Context, id string, at time.Time) (*model.CancellationReason, error)
	CreateCancellationFeePolicy(ctx context.Context, policy *model.CancellationFeePolicy, closeAt time.Time) (*model.CancellationFeePolicy, error)
	ArchiveCancellationFeePolicy(ctx context.Context, id string, at time.Time) (*model.CancellationFeePolicy, error)

	CancelRideAtomic(ctx context.Context, req CancelRideRequest) (*CancelRideResult, error)
}

// CancelRideRequest is the repository-level cancellation transaction input.
// ReasonCode is validated against the catalog inside the transaction; Actor is
// the validated JWT role (rider/driver/system); ExpectedFrom is the shared
// cancellable-status allowlist.
type CancelRideRequest struct {
	RideID       string
	Actor        string
	ReasonCode   string
	Note         string
	ExpectedFrom []string
	Now          time.Time
	OutboxEvents []model.OutboxEvent
	// AdminOverride marks an explicitly authorized, audited admin/support-ops
	// cancellation: the reason must still exist, be active and effective, but
	// its rider/driver actor applicability restriction is bypassed. Only the
	// admin policy-guarded layer may set this.
	AdminOverride bool
}

// CancelRideResult is the committed cancellation outcome. AlreadyCancelled is
// true for an idempotent repeat that wrote nothing. FeeCents/Currency and the
// reason/policy are the persisted assessment snapshot.
type CancelRideResult struct {
	Ride             *model.Ride
	AlreadyCancelled bool
	Reason           *model.CancellationReason
	Policy           *model.CancellationFeePolicy
	FeeCents         int64
	Currency         string
	Free             bool
	WaiverReason     string
}

var _ CancellationRepository = (*CancellationRepo)(nil)

type CancellationRepo struct {
	db *sqlx.DB
}

func NewCancellationRepo(db *sqlx.DB) *CancellationRepo {
	return &CancellationRepo{db: db}
}

const cancellationReasonColumns = `id, code, region_id, label, actor, fault_party,
	applies_to_statuses, active, effective_from, effective_to, created_at, updated_at`

const cancellationPolicyColumns = `id, region_id, code, name, currency, reason_code,
	liable_party, fee_type, fixed_minor, rate_bps, max_fee_minor, min_fare_minor,
	free_window_s, driver_arrived_wait_s, charge_on_statuses, effective_from,
	effective_to, created_at, updated_at`

type cancellationQueryer interface {
	GetContext(ctx context.Context, dest any, query string, args ...any) error
	SelectContext(ctx context.Context, dest any, query string, args ...any) error
}

func findCancellationReason(ctx context.Context, q cancellationQueryer, code, regionID string, at time.Time) (*model.CancellationReason, error) {
	code = model.NormalizeCancellationReasonCode(code)
	regionID = strings.TrimSpace(regionID)
	lookup := func(region string) (*model.CancellationReason, error) {
		row := &model.CancellationReason{}
		err := q.GetContext(ctx, row, `
			SELECT `+cancellationReasonColumns+`
			FROM cancellation_reasons
			WHERE code = $1 AND region_id = $2
			  AND effective_from <= $3
			  AND (effective_to IS NULL OR effective_to > $3)
			ORDER BY effective_from DESC, created_at DESC, id DESC
			LIMIT 1`, code, region, at)
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, nil
			}
			return nil, err
		}
		return row, nil
	}
	if regionID != "" {
		row, err := lookup(regionID)
		if err != nil {
			return nil, err
		}
		if row != nil {
			return row, nil
		}
	}
	return lookup("")
}

func (r *CancellationRepo) FindCancellationReason(ctx context.Context, code, regionID string, at time.Time) (*model.CancellationReason, error) {
	if at.IsZero() {
		at = time.Now().UTC()
	}
	row, err := findCancellationReason(ctx, r.db, code, regionID, at)
	if err != nil {
		return nil, wrapDB("load cancellation reason", err)
	}
	if row == nil {
		return nil, fmt.Errorf("load cancellation reason %q: %w", code, ErrNotFound)
	}
	return row, nil
}

func (r *CancellationRepo) ListCancellationReasons(ctx context.Context, regionID string, at time.Time) ([]model.CancellationReason, error) {
	if at.IsZero() {
		at = time.Now().UTC()
	}
	rows := []model.CancellationReason{}
	if err := r.db.SelectContext(ctx, &rows, `
		SELECT `+cancellationReasonColumns+`
		FROM cancellation_reasons
		WHERE effective_from <= $2
		  AND (effective_to IS NULL OR effective_to > $2)
		  AND region_id IN ('', $1)
		ORDER BY code, (region_id = '') , effective_from DESC`, strings.TrimSpace(regionID), at); err != nil {
		return nil, wrapDB("list cancellation reasons", err)
	}
	// If both a region override and the global default cover a code, return the
	// override once (list order puts non-empty region first).
	seen := make(map[string]bool, len(rows))
	out := make([]model.CancellationReason, 0, len(rows))
	for _, row := range rows {
		key := row.Code
		if seen[key] {
			continue
		}
		if strings.TrimSpace(regionID) != "" && row.RegionID == "" {
			// Only fall back to global when this region has no row for the code
			// at all (including an explicit inactive row).
			var override *model.CancellationReason
			for i := range rows {
				if rows[i].Code == row.Code && rows[i].RegionID != "" {
					override = &rows[i]
					break
				}
			}
			if override != nil {
				continue
			}
		}
		seen[key] = true
		out = append(out, row)
	}
	return out, nil
}

func (r *CancellationRepo) ListCancellationFeePolicies(ctx context.Context, regionID string, at time.Time) ([]model.CancellationFeePolicy, error) {
	if at.IsZero() {
		at = time.Now().UTC()
	}
	return listCancellationFeePolicies(ctx, r.db, regionID, at)
}

func listCancellationFeePolicies(ctx context.Context, q cancellationQueryer, regionID string, at time.Time) ([]model.CancellationFeePolicy, error) {
	rows := []model.CancellationFeePolicy{}
	if err := q.SelectContext(ctx, &rows, `
		SELECT `+cancellationPolicyColumns+`
		FROM cancellation_fee_policies
		WHERE region_id = $1
		  AND effective_from <= $2
		  AND (effective_to IS NULL OR effective_to > $2)
		ORDER BY effective_from DESC, code, id`, strings.TrimSpace(regionID), at); err != nil {
		return nil, wrapDB("list cancellation fee policies", err)
	}
	return rows, nil
}

func (r *CancellationRepo) CreateCancellationReason(ctx context.Context, reason *model.CancellationReason) (*model.CancellationReason, error) {
	if reason == nil {
		return nil, fmt.Errorf("%w: reason is nil", model.ErrInvalidCancellationReason)
	}
	if err := model.ValidateCancellationReasonConfig(reason); err != nil {
		return nil, err
	}
	reason.RegionID = strings.TrimSpace(reason.RegionID)
	reason.Label = strings.TrimSpace(reason.Label)
	created := &model.CancellationReason{}
	if err := r.db.GetContext(ctx, created, `
		INSERT INTO cancellation_reasons
			(code, region_id, label, actor, fault_party, applies_to_statuses, active, effective_from, effective_to)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		RETURNING `+cancellationReasonColumns,
		reason.Code, reason.RegionID, reason.Label, reason.Actor, reason.FaultParty,
		reason.AppliesToStatuses, reason.Active, reason.EffectiveFrom, reason.EffectiveTo); err != nil {
		return nil, wrapDB("create cancellation reason", err)
	}
	return created, nil
}

// CreateCancellationReasonVersion appends a new effective-dated version of a
// reason, closing the prior active row for the same (code, region) at closeAt
// in the same transaction. History rows are never mutated beyond their
// effective_to boundary.
func (r *CancellationRepo) CreateCancellationReasonVersion(ctx context.Context, reason *model.CancellationReason, closeAt time.Time) (*model.CancellationReason, error) {
	if reason == nil {
		return nil, fmt.Errorf("%w: reason is nil", model.ErrInvalidCancellationReason)
	}
	if err := model.ValidateCancellationReasonConfig(reason); err != nil {
		return nil, err
	}
	reason.RegionID = strings.TrimSpace(reason.RegionID)
	reason.Label = strings.TrimSpace(reason.Label)
	if closeAt.IsZero() {
		closeAt = reason.EffectiveFrom
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin cancellation reason version", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		UPDATE cancellation_reasons
		SET effective_to = $3, updated_at = NOW()
		WHERE code = $1 AND region_id = $2
		  AND active AND effective_to IS NULL AND effective_from < $3`,
		reason.Code, reason.RegionID, closeAt); err != nil {
		return nil, wrapDB("close prior cancellation reason", err)
	}
	created := &model.CancellationReason{}
	if err := tx.GetContext(ctx, created, `
		INSERT INTO cancellation_reasons
			(code, region_id, label, actor, fault_party, applies_to_statuses, active, effective_from, effective_to)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		RETURNING `+cancellationReasonColumns,
		reason.Code, reason.RegionID, reason.Label, reason.Actor, reason.FaultParty,
		reason.AppliesToStatuses, reason.Active, reason.EffectiveFrom, reason.EffectiveTo); err != nil {
		return nil, wrapDB("create cancellation reason version", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, wrapDB("commit cancellation reason version", err)
	}
	return created, nil
}

func (r *CancellationRepo) ArchiveCancellationReason(ctx context.Context, id string, at time.Time) (*model.CancellationReason, error) {
	if strings.TrimSpace(id) == "" {
		return nil, fmt.Errorf("archive cancellation reason: id is required: %w", ErrConflict)
	}
	if at.IsZero() {
		at = time.Now().UTC()
	}
	updated := &model.CancellationReason{}
	if err := r.db.GetContext(ctx, updated, `
		UPDATE cancellation_reasons
		SET active = FALSE, effective_to = CASE WHEN effective_to IS NULL THEN $2 ELSE effective_to END,
		    updated_at = NOW()
		WHERE id = $1 AND active AND effective_to IS NULL
		RETURNING `+cancellationReasonColumns, id, at); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("archive cancellation reason: %w: %w", ErrConflict, sql.ErrNoRows)
		}
		return nil, wrapDB("archive cancellation reason", err)
	}
	return updated, nil
}

func (r *CancellationRepo) CreateCancellationFeePolicy(ctx context.Context, policy *model.CancellationFeePolicy, closeAt time.Time) (*model.CancellationFeePolicy, error) {
	if policy == nil {
		return nil, fmt.Errorf("%w: policy is nil", model.ErrInvalidCancellationPolicy)
	}
	if err := model.ValidateCancellationFeePolicy(policy); err != nil {
		return nil, err
	}
	policy.RegionID = strings.TrimSpace(policy.RegionID)
	policy.Name = strings.TrimSpace(policy.Name)
	if policy.Code == "" {
		policy.Code = "standard"
	}
	if closeAt.IsZero() {
		closeAt = policy.EffectiveFrom
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin cancellation policy version", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		UPDATE cancellation_fee_policies
		SET effective_to = $5, updated_at = NOW()
		WHERE region_id = $1 AND code = $2 AND reason_code = $3 AND liable_party = $4
		  AND effective_to IS NULL AND effective_from < $5`,
		policy.RegionID, policy.Code, policy.ReasonCode, policy.LiableParty, closeAt); err != nil {
		return nil, wrapDB("close prior cancellation fee policy", err)
	}
	created := &model.CancellationFeePolicy{}
	if err := tx.GetContext(ctx, created, `
		INSERT INTO cancellation_fee_policies
			(region_id, code, name, currency, reason_code, liable_party, fee_type,
			 fixed_minor, rate_bps, max_fee_minor, min_fare_minor, free_window_s,
			 driver_arrived_wait_s, charge_on_statuses, effective_from, effective_to)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
		RETURNING `+cancellationPolicyColumns,
		policy.RegionID, policy.Code, policy.Name, policy.Currency, policy.ReasonCode,
		policy.LiableParty, policy.FeeType, policy.FixedMinor, policy.RateBps,
		policy.MaxFeeMinor, policy.MinFareMinor, policy.FreeWindowS, policy.DriverArrivedWaitS,
		policy.ChargeOnStatuses, policy.EffectiveFrom, policy.EffectiveTo); err != nil {
		return nil, wrapDB("create cancellation fee policy", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, wrapDB("commit cancellation policy version", err)
	}
	return created, nil
}

func (r *CancellationRepo) ArchiveCancellationFeePolicy(ctx context.Context, id string, at time.Time) (*model.CancellationFeePolicy, error) {
	if strings.TrimSpace(id) == "" {
		return nil, fmt.Errorf("archive cancellation fee policy: id is required: %w", ErrConflict)
	}
	if at.IsZero() {
		at = time.Now().UTC()
	}
	updated := &model.CancellationFeePolicy{}
	if err := r.db.GetContext(ctx, updated, `
		UPDATE cancellation_fee_policies
		SET effective_to = $2, updated_at = NOW()
		WHERE id = $1 AND effective_to IS NULL AND effective_from < $2
		RETURNING `+cancellationPolicyColumns, id, at); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("archive cancellation fee policy: %w: %w", ErrConflict, sql.ErrNoRows)
		}
		return nil, wrapDB("archive cancellation fee policy", err)
	}
	return updated, nil
}

// CancelRideAtomic performs the combined cancellation think in ONE transaction.
func (r *CancellationRepo) CancelRideAtomic(ctx context.Context, req CancelRideRequest) (*CancelRideResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if strings.TrimSpace(req.RideID) == "" {
		return nil, fmt.Errorf("cancel ride atomic: ride id is required: %w", ErrNotFound)
	}
	if req.Now.IsZero() {
		req.Now = time.Now().UTC()
	}
	tx, err := r.db.BeginTxx(ctx, nil)
	if err != nil {
		return nil, wrapDB("begin cancellation transaction", err)
	}
	defer func() { _ = tx.Rollback() }()

	ride := &model.Ride{}
	if qerr := tx.GetContext(ctx, ride, `SELECT * FROM rides WHERE id = $1 FOR UPDATE`, req.RideID); qerr != nil {
		return nil, wrapDB("lock ride for cancellation", qerr)
	}
	if ride.Status == "cancelled" {
		if cerr := tx.Commit(); cerr != nil {
			return nil, wrapDB("commit idempotent cancellation", cerr)
		}
		return &CancelRideResult{Ride: ride, AlreadyCancelled: true}, nil
	}
	if len(req.ExpectedFrom) > 0 {
		allowed := false
		for _, st := range req.ExpectedFrom {
			if ride.Status == st {
				allowed = true
				break
			}
		}
		if !allowed {
			return nil, fmt.Errorf("cancel ride atomic: %w: current status=%s", ErrConflict, ride.Status)
		}
	}

	regionID := ""
	if ride.FareRegionID != nil {
		regionID = strings.TrimSpace(*ride.FareRegionID)
	}
	reasonCode := model.NormalizeCancellationReasonCode(req.ReasonCode)
	if reasonCode == "" {
		reasonCode = model.CancellationReasonOther
	}
	reason, ferr := findCancellationReason(ctx, tx, reasonCode, regionID, req.Now)
	if ferr != nil {
		return nil, wrapDB("load cancellation reason in transaction", ferr)
	}
	if reason == nil {
		return nil, fmt.Errorf("cancel ride atomic: reason %q: %w", reasonCode, model.ErrCancellationReasonUnknown)
	}
	if req.AdminOverride {
		if verr := model.ValidateCancellationReasonForCancel(reason, "", ride.Status, req.Now, false); verr != nil {
			return nil, verr
		}
	} else if verr := model.ValidateCancellationReasonForCancel(reason, req.Actor, ride.Status, req.Now, true); verr != nil {
		return nil, verr
	}

	rideCurrency := ""
	if ride.FareCurrency != nil {
		rideCurrency = strings.TrimSpace(*ride.FareCurrency)
	}
	var policy *model.CancellationFeePolicy
	if regionID != "" {
		policies, perr := listCancellationFeePolicies(ctx, tx, regionID, req.Now)
		if perr != nil {
			return nil, perr
		}
		policy = model.SelectCancellationFeePolicy(policies, reason, req.Actor, req.Now)
	}
	bookedFareMinor := int64(0)
	if policy != nil {
		evalCurrency := policy.Currency
		switch {
		case ride.FareTotalMinor != nil && *ride.FareTotalMinor >= 0:
			bookedFareMinor = *ride.FareTotalMinor
		case ride.TotalFare > 0:
			if evalCurrency == "" {
				evalCurrency = "USD"
			}
			converted, cerr := model.MajorToMinor(ride.TotalFare, evalCurrency)
			if cerr != nil {
				return nil, fmt.Errorf("cancel ride atomic: convert booked fare to minor: %w", cerr)
			}
			bookedFareMinor = converted
		}
	}
	assessment, aerr := model.EvaluateCancellationFee(policy, model.CancellationFeeEvaluationInput{
		RegionID:        regionID,
		Currency:        rideCurrency,
		Actor:           req.Actor,
		FaultParty:      reason.FaultParty,
		ReasonCode:      reason.Code,
		RideStatus:      ride.Status,
		BookedFareMinor: bookedFareMinor,
		RequestedAt:     ride.RequestedAt,
		DriverArrivedAt: ride.DriverArrivedAt,
		Now:             req.Now,
	})
	if aerr != nil {
		return nil, fmt.Errorf("cancel ride atomic: evaluate fee policy: %w", aerr)
	}

	var policyID *string
	var snapshotArg any
	if assessment.Policy != nil {
		id := assessment.Policy.ID
		policyID = &id
		raw, merr := json.Marshal(assessment.Policy)
		if merr != nil {
			return nil, fmt.Errorf("cancel ride atomic: encode policy snapshot: %w", merr)
		}
		snapshotArg = string(raw)
	}
	legacyFee := 0.0
	if assessment.FeeCents > 0 {
		major, merr := model.MinorToMajor(assessment.FeeCents, assessment.Currency)
		if merr != nil {
			return nil, fmt.Errorf("cancel ride atomic: convert cancellation fee to legacy mirror: %w", merr)
		}
		legacyFee = major
	}
	note := strings.TrimSpace(req.Note)

	expected := req.ExpectedFrom
	if len(expected) == 0 {
		expected = model.ValidCancellationStatuses()
	}
	updated := &model.Ride{}
	if qerr := tx.GetContext(ctx, updated, `
		UPDATE rides SET
			status = 'cancelled',
			cancelled_at = $2,
			cancelled_by = $3,
			cancellation_reason_code = $4,
			cancellation_reason_label = $5,
			cancellation_note = $6,
			cancellation_fee_cents = $7,
			cancellation_currency = $8,
			cancellation_fee_policy_id = $9,
			cancellation_fee_policy_snapshot = $10::jsonb,
			cancellation_fee_waiver_reason = $11,
			cancellation_assessed_at = $2,
			cancellation_fee = $12,
			updated_at = NOW(),
			version = version + 1
		WHERE id = $1 AND status = ANY($13)
		RETURNING *`,
		req.RideID, req.Now, req.Actor, reason.Code, reason.Label, note,
		assessment.FeeCents, assessment.Currency, policyID, snapshotArg,
		assessment.WaiverReason, legacyFee, expected); qerr != nil {
		if errors.Is(qerr, sql.ErrNoRows) {
			return nil, fmt.Errorf("cancel ride atomic: %w: status changed", ErrConflict)
		}
		return nil, wrapDB("update ride cancellation", qerr)
	}

	if assessment.FeeCents > 0 {
		if perr := createCancellationFeeObligationTx(ctx, tx, updated, req.Actor, assessment.FeeCents, assessment.Currency, req.Now); perr != nil {
			return nil, perr
		}
	}
	if len(req.OutboxEvents) > 0 {
		outboxRepo := NewOutboxRepo(r.db)
		for i := range req.OutboxEvents {
			if oerr := outboxRepo.EnqueueTx(ctx, tx, &req.OutboxEvents[i]); oerr != nil {
				return nil, oerr
			}
		}
	}
	if cerr := tx.Commit(); cerr != nil {
		return nil, wrapDB("commit cancellation transition", cerr)
	}
	return &CancelRideResult{
		Ride:         updated,
		Reason:       reason,
		Policy:       assessment.Policy,
		FeeCents:     assessment.FeeCents,
		Currency:     assessment.Currency,
		Free:         assessment.Free,
		WaiverReason: assessment.WaiverReason,
	}, nil
}

// createCancellationFeeObligationTx records the integer-minor cancellation_fee
// obligation and its immutable fee ledger entry inside the cancellation
// transaction. It is idempotent on (ride_id, kind) and ledger idempotency key:
// only a newly-created obligation appends the fee entry, so a replay/race can
// never double-assess. No fake capture/paid is written.
func createCancellationFeeObligationTx(ctx context.Context, tx *sqlx.Tx, ride *model.Ride, actor string, amountCents int64, currency string, now time.Time) error {
	if amountCents <= 0 || ride == nil {
		return nil
	}
	currency = model.NormalizeCurrency(currency)
	methodID := ride.PaymentMethodID
	methodType, methodBrand, methodLast4 := "", "", ""
	if methodID != nil && strings.TrimSpace(*methodID) != "" {
		var method struct {
			MethodType string `db:"method_type"`
			Brand      string `db:"brand"`
			Last4      string `db:"last4"`
		}
		merr := tx.GetContext(ctx, &method, `
			SELECT method_type, brand, last4 FROM rider_payment_methods WHERE id = $1`, *methodID)
		switch {
		case merr == nil:
			methodType, methodBrand, methodLast4 = method.MethodType, method.Brand, method.Last4
		case errors.Is(merr, sql.ErrNoRows):
			methodID = nil
		default:
			return wrapDB("snapshot cancellation fee payment method", merr)
		}
	}
	var paymentID string
	err := tx.GetContext(ctx, &paymentID, `
		INSERT INTO payments
			(ride_id, rider_id, driver_id, kind, amount_cents, currency, status,
			 payment_method_id, method_type, method_brand, method_last4, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7, $8, $9, $10, $11, $11)
		ON CONFLICT (ride_id, kind) DO NOTHING
		RETURNING id`,
		ride.ID, ride.RiderID, ride.DriverID, model.PaymentKindCancellationFee,
		amountCents, currency, methodID, methodType, methodBrand, methodLast4, now)
	if errors.Is(err, sql.ErrNoRows) {
		// Obligation already exists (legacy backfill or replay): do not append a
		// second fee ledger row.
		return nil
	}
	if err != nil {
		return wrapDB("create cancellation fee obligation", err)
	}
	entryActor := "system:cancellation"
	if strings.TrimSpace(actor) != "" {
		entryActor = actor
	}
	if _, lerr := tx.ExecContext(ctx, `
		INSERT INTO payment_ledger_entries
			(payment_id, ride_id, entry_type, amount_cents, currency, idempotency_key, actor, created_at)
		VALUES ($1, $2, 'fee', $3, $4, $5, $6, $7)
		ON CONFLICT (idempotency_key) WHERE idempotency_key <> '' DO NOTHING`,
		paymentID, ride.ID, amountCents, currency, "cancellation:fee:"+paymentID, entryActor, now); lerr != nil {
		return wrapDB("append cancellation fee ledger entry", lerr)
	}
	return nil
}
