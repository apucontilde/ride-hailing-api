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
	"github.com/lib/pq"

	"ride-hailing-api/internal/model"
)

// PromotionListFilter is the cursor-paginated availability query for GET
// /api/v1/promotions. CursorCreatedAt/CursorID encode the last row of the
// previous page (created_at DESC, id DESC keyset).
type PromotionListFilter struct {
	RiderID          string
	RegionID         string
	VehicleType      string
	NewRiderEligible bool
	Limit            int
	CursorCreatedAt  *time.Time
	CursorID         string
	Now              time.Time
}

// RedeemPromotionRequest is the atomic redemption claim for one rider/code
// against one ride. The ride's fare/region/currency/vehicle are re-read under
// a row lock inside the transaction; only Code/RiderID/RideID/IdempotencyKey
// are taken from the caller.
type RedeemPromotionRequest struct {
	Code           string
	RiderID        string
	RideID         string
	IdempotencyKey string
	Now            time.Time
	// The following are supplied by the in-memory test harness (which has no
	// rides table to lock). The SQL repository ignores them and re-reads the
	// authoritative ride row under FOR UPDATE inside the redemption tx.
	RegionID    string
	Currency    string
	VehicleType string
	FareCents   int64
}

// RedeemPromotionResult is either a newly committed redemption or an
// idempotent replay of an existing one. For a new redemption the SQL
// repository also returns the linked ride breakdown after applying the
// discount and the resulting major-unit ride total, both committed in the same
// transaction as the redemption ledger row.
type RedeemPromotionResult struct {
	Promotion     *model.Promotion
	Redemption    *model.PromotionRedemption
	BaseFareCents int64
	DiscountCents int64
	Breakdown     *model.FareBreakdown
	TotalMajor    *float64
	Linked        bool
	Replayed      bool
}

// promotionRideLockRow is the locked ride projection needed to redeem a
// promotion and link the discount to the ride's reconciling integer breakdown.
// Breakdown columns are nullable because legacy rides predate migration 043.
type promotionRideLockRow struct {
	ID                string        `db:"id"`
	RiderID           string        `db:"rider_id"`
	Status            string        `db:"status"`
	VehicleType       string        `db:"vehicle_type"`
	FareRegionID      *string       `db:"fare_region_id"`
	FareCurrency      *string       `db:"fare_currency"`
	TotalFare         float64       `db:"total_fare"`
	BaseFare          float64       `db:"base_fare"`
	DistanceFare      float64       `db:"distance_fare"`
	TimeFare          float64       `db:"time_fare"`
	SurgeMultiplier   float64       `db:"surge_multiplier"`
	FareMinorUnitExp  sql.NullInt64 `db:"fare_minor_unit_exponent"`
	FareBaseMinor     sql.NullInt64 `db:"fare_base_minor"`
	FareDistanceMinor sql.NullInt64 `db:"fare_distance_minor"`
	FareTimeMinor     sql.NullInt64 `db:"fare_time_minor"`
	FareSubtotalMinor sql.NullInt64 `db:"fare_subtotal_minor"`
	FareTaxMinor      sql.NullInt64 `db:"fare_tax_minor"`
	FareTaxAddedMinor sql.NullInt64 `db:"fare_tax_added_minor"`
	FareTaxIncluded   sql.NullInt64 `db:"fare_tax_included_minor"`
	FareFeeMinor      sql.NullInt64 `db:"fare_fee_minor"`
	FareDiscountMinor sql.NullInt64 `db:"fare_discount_minor"`
	FareTotalMinor    sql.NullInt64 `db:"fare_total_minor"`
	RulesRaw          []byte        `db:"rules_raw"`
	LinesRaw          []byte        `db:"lines_raw"`
}

// PromotionRepository is the persistence boundary for region-aware rider
// promotions (api_plans/[promotions]_rider_promotions.md). Admin management
// hooks (Create/Update/Archive) are repository/service level only until the
// admin ops plan supplies the scoped admin HTTP surface + audit wrapper.
type PromotionRepository interface {
	ListAvailablePromotions(ctx context.Context, filter PromotionListFilter) ([]model.Promotion, error)
	FindPromotionByCode(ctx context.Context, code string) (*model.Promotion, error)
	FindPromotionByID(ctx context.Context, id string) (*model.Promotion, error)
	CountCompletedRidesByRider(ctx context.Context, riderID string) (int, error)
	CountActiveRedemptions(ctx context.Context, promotionID string) (int, error)
	CountRiderActiveRedemptions(ctx context.Context, promotionID, riderID string) (int, error)
	FindRedemptionByRide(ctx context.Context, rideID string) (*model.PromotionRedemption, error)
	RedeemPromotion(ctx context.Context, req RedeemPromotionRequest) (*RedeemPromotionResult, error)
	CreatePromotion(ctx context.Context, p *model.Promotion) error
	UpdatePromotion(ctx context.Context, p *model.Promotion) error
	ArchivePromotion(ctx context.Context, id string, at time.Time) (*model.Promotion, error)
}

var _ PromotionRepository = (*PromotionRepo)(nil)

type PromotionRepo struct {
	db *sqlx.DB
	// now is injectable for deterministic service/repository tests; production
	// passes the request clock explicitly with the request.
	now func() time.Time
}

func NewPromotionRepo(db *sqlx.DB) *PromotionRepo {
	return &PromotionRepo{db: db, now: func() time.Time { return time.Now().UTC() }}
}

const promotionColumns = `id, code, slug, name, description, region_id, currency,
	discount_type, discount_cents, discount_bps, max_discount_cents, min_fare_cents,
	eligible_vehicle_types, new_riders_only, effective_from, effective_to,
	is_active AS active, archived_at, max_redemptions, per_rider_limit, current_uses,
	created_at, updated_at`

const redemptionColumns = `id, promotion_id, rider_id, ride_id, idempotency_key,
	discount_cents, fare_cents, currency, status, created_at, updated_at`

func (r *PromotionRepo) ListAvailablePromotions(ctx context.Context, filter PromotionListFilter) ([]model.Promotion, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("list promotions: promotion repository is not configured")
	}
	now := filter.Now
	if now.IsZero() {
		now = r.now()
	}
	limit := filter.Limit
	if limit <= 0 {
		limit = 20
	}
	if limit > 50 {
		limit = 50
	}

	var args []any
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	nowArg := addArg(now)
	riderArg := addArg(filter.RiderID)

	query := `SELECT ` + promotionColumns + `
		FROM promotions p
		WHERE p.is_active = TRUE AND p.archived_at IS NULL
		  AND p.effective_from <= ` + nowArg + `
		  AND (p.effective_to IS NULL OR p.effective_to > ` + nowArg + `)
		  AND (p.max_redemptions = 0 OR (
		      SELECT COUNT(*) FROM promotion_redemptions r
		      WHERE r.promotion_id = p.id AND r.status = 'redeemed'
		  ) < p.max_redemptions)
		  AND (p.per_rider_limit = 0 OR (
		      SELECT COUNT(*) FROM promotion_redemptions r
		      WHERE r.promotion_id = p.id AND r.rider_id = ` + riderArg + `
		        AND r.status = 'redeemed'
		  ) < p.per_rider_limit)`
	if !filter.NewRiderEligible {
		query += ` AND NOT p.new_riders_only`
	}
	if regionID := strings.TrimSpace(filter.RegionID); regionID != "" {
		query += ` AND p.region_id = ` + addArg(regionID)
	}
	if vehicle := strings.ToLower(strings.TrimSpace(filter.VehicleType)); vehicle != "" {
		vehicleArg := addArg(vehicle)
		query += ` AND (cardinality(p.eligible_vehicle_types) = 0 OR ` + vehicleArg + ` = ANY(p.eligible_vehicle_types))`
	}
	if filter.CursorCreatedAt != nil && strings.TrimSpace(filter.CursorID) != "" {
		createdArg := addArg(filter.CursorCreatedAt.UTC())
		idArg := addArg(strings.TrimSpace(filter.CursorID))
		query += ` AND (p.created_at, p.id) < (` + createdArg + `, ` + idArg + `::uuid)`
	}
	query += ` ORDER BY p.created_at DESC, p.id DESC LIMIT ` + addArg(limit+1)

	promotions := []model.Promotion{}
	if err := r.db.SelectContext(ctx, &promotions, query, args...); err != nil {
		return nil, wrapDB("list available promotions", err)
	}
	return promotions, nil
}

func (r *PromotionRepo) FindPromotionByCode(ctx context.Context, code string) (*model.Promotion, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("load promotion: promotion repository is not configured")
	}
	normalized := model.NormalizePromotionCode(code)
	if normalized == "" {
		return nil, fmt.Errorf("load promotion: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	promotion := &model.Promotion{}
	if err := r.db.GetContext(ctx, promotion, `
		SELECT `+promotionColumns+`
		FROM promotions p
		WHERE upper(p.code) = $1 OR p.slug = $2
		ORDER BY p.created_at DESC
		LIMIT 1`, normalized, model.NormalizePromotionSlug(code)); err != nil {
		return nil, wrapDB("load promotion by code", err)
	}
	return promotion, nil
}

func (r *PromotionRepo) FindPromotionByID(ctx context.Context, id string) (*model.Promotion, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("load promotion: promotion repository is not configured")
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, fmt.Errorf("load promotion: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	promotion := &model.Promotion{}
	if err := r.db.GetContext(ctx, promotion, `
		SELECT `+promotionColumns+` FROM promotions p WHERE p.id = $1::uuid`, id); err != nil {
		return nil, wrapDB("load promotion by id", err)
	}
	return promotion, nil
}

func (r *PromotionRepo) CountCompletedRidesByRider(ctx context.Context, riderID string) (int, error) {
	if r == nil || r.db == nil {
		return 0, errors.New("count completed rides: promotion repository is not configured")
	}
	var count int
	if err := r.db.GetContext(ctx, &count, `
		SELECT COUNT(*) FROM rides WHERE rider_id = $1::uuid AND status = 'completed'`, riderID); err != nil {
		return 0, wrapDB("count rider completed rides", err)
	}
	return count, nil
}

func (r *PromotionRepo) CountActiveRedemptions(ctx context.Context, promotionID string) (int, error) {
	if r == nil || r.db == nil {
		return 0, errors.New("count promotion redemptions: promotion repository is not configured")
	}
	var count int
	if err := r.db.GetContext(ctx, &count, `
		SELECT COUNT(*) FROM promotion_redemptions
		WHERE promotion_id = $1::uuid AND status = 'redeemed'`, promotionID); err != nil {
		return 0, wrapDB("count promotion redemptions", err)
	}
	return count, nil
}

func (r *PromotionRepo) CountRiderActiveRedemptions(ctx context.Context, promotionID, riderID string) (int, error) {
	if r == nil || r.db == nil {
		return 0, errors.New("count rider promotion redemptions: promotion repository is not configured")
	}
	var count int
	if err := r.db.GetContext(ctx, &count, `
		SELECT COUNT(*) FROM promotion_redemptions
		WHERE promotion_id = $1::uuid AND rider_id = $2::uuid AND status = 'redeemed'`,
		promotionID, riderID); err != nil {
		return 0, wrapDB("count rider promotion redemptions", err)
	}
	return count, nil
}

func (r *PromotionRepo) FindRedemptionByRide(ctx context.Context, rideID string) (*model.PromotionRedemption, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("load promotion redemption: promotion repository is not configured")
	}
	redemption := &model.PromotionRedemption{}
	if err := r.db.GetContext(ctx, redemption, `
		SELECT `+redemptionColumns+`
		FROM promotion_redemptions WHERE ride_id = $1::uuid`, rideID); err != nil {
		return nil, wrapDB("load promotion redemption by ride", err)
	}
	return redemption, nil
}

func (r *PromotionRepo) RedeemPromotion(ctx context.Context, req RedeemPromotionRequest) (*RedeemPromotionResult, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("redeem promotion: promotion repository is not configured")
	}
	code := model.NormalizePromotionCode(req.Code)
	if code == "" || strings.TrimSpace(req.RiderID) == "" || strings.TrimSpace(req.RideID) == "" {
		return nil, fmt.Errorf("redeem promotion: %w", model.ErrPromotionInvalidRequest)
	}
	req.IdempotencyKey = strings.TrimSpace(req.IdempotencyKey)
	now := req.Now
	if now.IsZero() {
		now = r.now()
	}
	now = now.UTC()

	tx, txErr := r.db.BeginTxx(ctx, nil)
	if txErr != nil {
		return nil, wrapDB("begin promotion redemption", txErr)
	}
	defer func() { _ = tx.Rollback() }()

	// Serialize retries with the same Idempotency-Key for one rider. The
	// partial unique index is the durable backstop; this advisory lock makes
	// concurrent retries return the FIRST redemption instead of a constraint
	// error.
	if req.IdempotencyKey != "" {
		if _, lockErr := tx.ExecContext(ctx,
			`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`,
			"promotion-idem:"+req.RiderID+":"+req.IdempotencyKey); lockErr != nil {
			return nil, wrapDB("lock promotion idempotency key", lockErr)
		}
		if result, found, replayErr := loadIdempotentRedemptionTx(ctx, tx, req, code); replayErr != nil {
			return nil, replayErr
		} else if found {
			if commitErr := tx.Commit(); commitErr != nil {
				return nil, wrapDB("commit promotion redemption replay", commitErr)
			}
			return result, nil
		}
	}

	// Lock ordering: ride first, then promotion, then redemption rows/counts
	// (api_plans/[consistency]_conditional_transitions_and_outbox.md).
	var ride promotionRideLockRow
	if err := tx.GetContext(ctx, &ride, `
		SELECT id, rider_id, status, vehicle_type, fare_region_id, fare_currency,
		       total_fare, base_fare, distance_fare, time_fare, surge_multiplier,
		       fare_minor_unit_exponent, fare_base_minor, fare_distance_minor, fare_time_minor,
		       fare_subtotal_minor, fare_tax_minor, fare_tax_added_minor, fare_tax_included_minor,
		       fare_fee_minor, fare_discount_minor, fare_total_minor,
		       COALESCE(fare_rules_snapshot, '[]'::jsonb) AS rules_raw,
		       COALESCE(fare_breakdown_lines, '[]'::jsonb) AS lines_raw
		FROM rides WHERE id = $1::uuid FOR UPDATE`, req.RideID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("lock ride for promotion redemption: %w: %w",
				model.ErrPromotionRideNotFound, err)
		}
		return nil, wrapDB("lock ride for promotion redemption", err)
	}
	if ride.RiderID != req.RiderID {
		// Foreign rides are hidden 404, never a existence oracle.
		return nil, fmt.Errorf("lock ride for promotion redemption: %w: %w",
			model.ErrPromotionRideNotFound, sql.ErrNoRows)
	}
	if !model.RidePromotionApplicable(ride.Status) {
		return nil, fmt.Errorf("%w: ride status %s", model.ErrPromotionRideClosed, ride.Status)
	}

	promotion := &model.Promotion{}
	if err := tx.GetContext(ctx, promotion, `
		SELECT `+promotionColumns+`
		FROM promotions p
		WHERE upper(p.code) = $1 OR p.slug = $2
		ORDER BY p.created_at DESC
		LIMIT 1
		FOR UPDATE`, code, model.NormalizePromotionSlug(req.Code)); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("lock promotion for redemption: %w: %w",
				model.ErrPromotionNotFound, err)
		}
		return nil, wrapDB("lock promotion for redemption", err)
	}

	// A ride can carry at most one promotion. The same promotion replayed on
	// the same ride is an idempotent success; a different promotion is a
	// conflict (no stacking).
	existing := &model.PromotionRedemption{}
	qerr := tx.GetContext(ctx, existing, `
		SELECT `+redemptionColumns+`
		FROM promotion_redemptions WHERE ride_id = $1::uuid FOR UPDATE`, req.RideID)
	if qerr == nil {
		if existing.PromotionID != promotion.ID {
			return nil, fmt.Errorf("%w: ride %s already has promotion %s",
				model.ErrPromotionAlreadyApplied, req.RideID, existing.PromotionID)
		}
		if err := tx.Commit(); err != nil {
			return nil, wrapDB("commit promotion redemption replay", err)
		}
		return &RedeemPromotionResult{
			Promotion:     promotion,
			Redemption:    existing,
			BaseFareCents: existing.FareCents,
			DiscountCents: existing.DiscountCents,
			Replayed:      true,
		}, nil
	}
	if !errors.Is(qerr, sql.ErrNoRows) {
		return nil, wrapDB("load existing ride promotion redemption", qerr)
	}

	regionID := ""
	if ride.FareRegionID != nil {
		regionID = strings.TrimSpace(*ride.FareRegionID)
	}
	currency := ""
	if ride.FareCurrency != nil {
		currency = model.NormalizePromotionCurrency(*ride.FareCurrency)
	}
	var fareCents int64
	var centsErr error
	if currency != "" {
		fareCents, centsErr = model.MajorToMinor(ride.TotalFare, currency)
	} else {
		fareCents, centsErr = model.MajorToCents(ride.TotalFare)
	}
	if centsErr != nil || fareCents <= 0 {
		return nil, fmt.Errorf("redeem promotion: ride %s has invalid fare for promotion: %w",
			ride.ID, model.ErrPromotionInvalidConfig)
	}

	priorCompleted := 0
	if promotion.NewRidersOnly {
		if err := tx.GetContext(ctx, &priorCompleted, `
			SELECT COUNT(*) FROM rides
			WHERE rider_id = $1::uuid AND status = 'completed'`, req.RiderID); err != nil {
			return nil, wrapDB("count rider completed rides for promotion", err)
		}
	}
	var totalRedemptions, riderRedemptions int
	if err := tx.GetContext(ctx, &totalRedemptions, `
		SELECT COUNT(*) FROM promotion_redemptions
		WHERE promotion_id = $1::uuid AND status = 'redeemed'`, promotion.ID); err != nil {
		return nil, wrapDB("count promotion redemptions", err)
	}
	if err := tx.GetContext(ctx, &riderRedemptions, `
		SELECT COUNT(*) FROM promotion_redemptions
		WHERE promotion_id = $1::uuid AND rider_id = $2::uuid AND status = 'redeemed'`,
		promotion.ID, req.RiderID); err != nil {
		return nil, wrapDB("count rider promotion redemptions", err)
	}
	discountCents, err := model.EvaluatePromotionDiscount(promotion, model.PromotionEvaluationInput{
		RiderID:             req.RiderID,
		RegionID:            regionID,
		Currency:            currency,
		VehicleType:         ride.VehicleType,
		FareCents:           fareCents,
		PriorCompletedRides: priorCompleted,
		TotalRedemptions:    totalRedemptions,
		RiderRedemptions:    riderRedemptions,
		Now:                 now,
	})
	if err != nil {
		return nil, err
	}

	// Apply the server-authoritative discount to the ride's explicit integer
	// breakdown and total in the SAME transaction as the redemption ledger row.
	// The breakdown snapshot is authoritative (booked tax/fee rules included);
	// a legacy ride without one derives a reconciling zero-tax/fee breakdown.
	breakdown, rules, err := buildPromotionRideBreakdown(&ride, currency, discountCents)
	if err != nil {
		return nil, err
	}
	totalMajor, err := model.MinorToMajor(breakdown.TotalMinor, breakdown.Currency)
	if err != nil {
		return nil, fmt.Errorf("redeem promotion: convert discounted total: %w", err)
	}
	linesRaw, err := json.Marshal(breakdown.Lines)
	if err != nil {
		return nil, wrapDB("encode ride breakdown lines for promotion", err)
	}
	rulesRaw, err := json.Marshal(rules)
	if err != nil {
		return nil, wrapDB("encode ride breakdown rules for promotion", err)
	}

	redemption := &model.PromotionRedemption{}
	if insErr := tx.GetContext(ctx, redemption, `
		INSERT INTO promotion_redemptions
			(promotion_id, rider_id, ride_id, idempotency_key, discount_cents,
			 fare_cents, currency, status, created_at, updated_at)
		VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, 'redeemed', $8, $8)
		RETURNING `+redemptionColumns,
		promotion.ID, req.RiderID, req.RideID, req.IdempotencyKey, discountCents,
		fareCents, model.NormalizePromotionCurrency(currency), now); insErr != nil {
		if isUniqueViolation(insErr) {
			return nil, fmt.Errorf("create promotion redemption: %w: %w", model.ErrPromotionAlreadyApplied, insErr)
		}
		return nil, wrapDB("create promotion redemption", insErr)
	}

	if _, incErr := tx.ExecContext(ctx,
		`UPDATE promotions SET current_uses = current_uses + 1, updated_at = updated_at WHERE id = $1::uuid`,
		promotion.ID); incErr != nil {
		return nil, wrapDB("increment promotion current uses", incErr)
	}

	res, err := tx.ExecContext(ctx, `
		UPDATE rides SET
			fare_minor_unit_exponent = $2,
			fare_base_minor = $3,
			fare_distance_minor = $4,
			fare_time_minor = $5,
			fare_subtotal_minor = $6,
			fare_tax_minor = $7,
			fare_tax_added_minor = $8,
			fare_tax_included_minor = $9,
			fare_fee_minor = $10,
			fare_discount_minor = $11,
			fare_total_minor = $12,
			fare_rules_snapshot = $13::jsonb,
			fare_breakdown_lines = $14::jsonb,
			fare_breakdown_updated_at = $15,
			total_fare = $16,
			updated_at = NOW()
		WHERE id = $1::uuid`,
		req.RideID,
		breakdown.MinorUnitExponent,
		breakdown.BaseFareMinor,
		breakdown.DistanceFareMinor,
		breakdown.TimeFareMinor,
		breakdown.SubtotalMinor,
		breakdown.TaxMinor,
		breakdown.TaxAddedMinor,
		breakdown.TaxIncludedMinor,
		breakdown.FeesMinor,
		breakdown.DiscountMinor,
		breakdown.TotalMinor,
		rulesRaw,
		linesRaw,
		now,
		totalMajor)
	if err != nil {
		return nil, wrapDB("apply promotion discount to ride breakdown", err)
	}
	if affected, aerr := res.RowsAffected(); aerr != nil {
		return nil, wrapDB("apply promotion discount to ride breakdown rows affected", aerr)
	} else if affected != 1 {
		return nil, wrapDB("apply promotion discount to ride breakdown", sql.ErrNoRows)
	}

	if err := enqueuePromotionRedemptionOutboxTx(ctx, tx, promotion, redemption, &breakdown, now); err != nil {
		return nil, err
	}

	if err := tx.Commit(); err != nil {
		return nil, wrapDB("commit promotion redemption", err)
	}
	return &RedeemPromotionResult{
		Promotion:     promotion,
		Redemption:    redemption,
		BaseFareCents: fareCents,
		DiscountCents: discountCents,
		Breakdown:     &breakdown,
		TotalMajor:    &totalMajor,
		Linked:        true,
	}, nil
}

// buildPromotionRideBreakdown loads the ride's existing reconciling breakdown
// (or derives the legacy zero-tax/fee shape when the ride predates migration
// 043), then applies the exact integer discount. It fails closed on any
// reconciliation/currency drift instead of mutating a float total.
func buildPromotionRideBreakdown(ride *promotionRideLockRow, currency string, discountCents int64) (model.FareBreakdown, []model.FareTaxFeeRule, error) {
	if ride == nil {
		return model.FareBreakdown{}, nil, errors.New("build promotion ride breakdown: ride is required")
	}
	canonical, err := model.CanonicalCurrency(currency)
	if err != nil {
		return model.FareBreakdown{}, nil, err
	}
	exp, err := model.CurrencyMinorUnitExponent(canonical)
	if err != nil {
		return model.FareBreakdown{}, nil, err
	}
	var b model.FareBreakdown
	rules := []model.FareTaxFeeRule{}
	if ride.FareTotalMinor.Valid {
		b = model.FareBreakdown{
			Currency:          canonical,
			MinorUnitExponent: int(ride.FareMinorUnitExp.Int64),
			BaseFareMinor:     ride.FareBaseMinor.Int64,
			DistanceFareMinor: ride.FareDistanceMinor.Int64,
			TimeFareMinor:     ride.FareTimeMinor.Int64,
			SubtotalMinor:     ride.FareSubtotalMinor.Int64,
			TaxMinor:          ride.FareTaxMinor.Int64,
			TaxAddedMinor:     ride.FareTaxAddedMinor.Int64,
			TaxIncludedMinor:  ride.FareTaxIncluded.Int64,
			FeesMinor:         ride.FareFeeMinor.Int64,
			DiscountMinor:     ride.FareDiscountMinor.Int64,
			TotalMinor:        ride.FareTotalMinor.Int64,
			GrandTotalMinor:   ride.FareTotalMinor.Int64,
			Lines:             []model.FareChargeLine{},
		}
		if len(ride.RulesRaw) > 0 {
			if err := json.Unmarshal(ride.RulesRaw, &rules); err != nil {
				return model.FareBreakdown{}, nil, fmt.Errorf("decode ride rules snapshot: %w", err)
			}
		}
		if len(ride.LinesRaw) > 0 {
			if err := json.Unmarshal(ride.LinesRaw, &b.Lines); err != nil {
				return model.FareBreakdown{}, nil, fmt.Errorf("decode ride breakdown lines: %w", err)
			}
		}
		if b.Lines == nil {
			b.Lines = []model.FareChargeLine{}
		}
		if b.MinorUnitExponent != exp {
			return model.FareBreakdown{}, nil, fmt.Errorf("%w: ride breakdown exponent %d != currency %s exponent %d",
				model.ErrFareBreakdownMismatch, b.MinorUnitExponent, canonical, exp)
		}
		if err := model.ReconcileFareBreakdown(&b); err != nil {
			return model.FareBreakdown{}, nil, err
		}
	} else {
		fareCents, cerr := model.MajorToMinor(ride.TotalFare, canonical)
		if cerr != nil || fareCents <= 0 {
			return model.FareBreakdown{}, nil, fmt.Errorf("derive ride fare for promotion: %w", model.ErrPromotionInvalidConfig)
		}
		scale, serr := model.CurrencyMinorUnitScale(canonical)
		if serr != nil {
			return model.FareBreakdown{}, nil, serr
		}
		conditions := ride.SurgeMultiplier
		if conditions <= 0 {
			conditions = 1.0
		}
		components, aerr := model.AllocateMinorComponents(fareCents,
			ride.BaseFare*float64(scale)*conditions,
			ride.DistanceFare*float64(scale)*conditions,
			ride.TimeFare*float64(scale)*conditions)
		if aerr != nil {
			components = []int64{fareCents, 0, 0}
		}
		b = model.FareBreakdown{
			Currency:          canonical,
			MinorUnitExponent: exp,
			BaseFareMinor:     components[0],
			DistanceFareMinor: components[1],
			TimeFareMinor:     components[2],
			SubtotalMinor:     fareCents,
			TotalMinor:        fareCents,
			GrandTotalMinor:   fareCents,
			Lines:             []model.FareChargeLine{},
		}
	}
	if b.DiscountMinor != 0 {
		return model.FareBreakdown{}, nil, fmt.Errorf("%w: ride breakdown already carries discount %d",
			model.ErrPromotionAlreadyApplied, b.DiscountMinor)
	}
	if discountCents < 0 {
		return model.FareBreakdown{}, nil, fmt.Errorf("%w: negative discount %d", model.ErrFareBreakdownMismatch, discountCents)
	}
	chargeable := b.SubtotalMinor + b.TaxAddedMinor + b.FeesMinor
	if discountCents > chargeable {
		return model.FareBreakdown{}, nil, fmt.Errorf("%w: discount %d exceeds chargeable total %d",
			model.ErrFareBreakdownMismatch, discountCents, chargeable)
	}
	b.DiscountMinor = discountCents
	b.TotalMinor = chargeable - discountCents
	b.GrandTotalMinor = b.TotalMinor + b.TipMinor
	if err := model.ReconcileFareBreakdown(&b); err != nil {
		return model.FareBreakdown{}, nil, err
	}
	if rules == nil {
		rules = []model.FareTaxFeeRule{}
	}
	return b, rules, nil
}

func loadIdempotentRedemptionTx(ctx context.Context, tx *sqlx.Tx, req RedeemPromotionRequest, code string) (*RedeemPromotionResult, bool, error) {
	var row struct {
		ID             string    `db:"id"`
		PromotionID    string    `db:"promotion_id"`
		RiderID        string    `db:"rider_id"`
		RideID         *string   `db:"ride_id"`
		IdempotencyKey string    `db:"idempotency_key"`
		DiscountCents  int64     `db:"discount_cents"`
		FareCents      int64     `db:"fare_cents"`
		Currency       string    `db:"currency"`
		Status         string    `db:"status"`
		CreatedAt      time.Time `db:"created_at"`
		UpdatedAt      time.Time `db:"updated_at"`
		PromotionCode  string    `db:"promotion_code"`
	}
	err := tx.GetContext(ctx, &row, `
		SELECT r.id, r.promotion_id, r.rider_id, r.ride_id, r.idempotency_key,
		       r.discount_cents, r.fare_cents, r.currency, r.status,
		       r.created_at, r.updated_at, p.code AS promotion_code
		FROM promotion_redemptions r
		JOIN promotions p ON p.id = r.promotion_id
		WHERE r.rider_id = $1::uuid AND r.idempotency_key = $2`, req.RiderID, req.IdempotencyKey)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, wrapDB("load idempotent promotion redemption", err)
	}
	if model.NormalizePromotionCode(row.PromotionCode) != code {
		return nil, false, fmt.Errorf("%w: idempotency key belongs to promotion %s",
			model.ErrPromotionIdempotencyConflict, row.PromotionCode)
	}
	if row.RideID == nil || (req.RideID != "" && *row.RideID != req.RideID) {
		return nil, false, fmt.Errorf("%w: idempotency key belongs to another ride",
			model.ErrPromotionIdempotencyConflict)
	}
	promotion := &model.Promotion{}
	if err := tx.GetContext(ctx, promotion, `
		SELECT `+promotionColumns+` FROM promotions p WHERE p.id = $1::uuid`, row.PromotionID); err != nil {
		return nil, false, wrapDB("load promotion for idempotent redemption", err)
	}
	redemption := &model.PromotionRedemption{
		ID:             row.ID,
		PromotionID:    row.PromotionID,
		RiderID:        row.RiderID,
		RideID:         row.RideID,
		IdempotencyKey: row.IdempotencyKey,
		DiscountCents:  row.DiscountCents,
		FareCents:      row.FareCents,
		Currency:       row.Currency,
		Status:         row.Status,
		CreatedAt:      row.CreatedAt,
		UpdatedAt:      row.UpdatedAt,
	}
	return &RedeemPromotionResult{
		Promotion:     promotion,
		Redemption:    redemption,
		BaseFareCents: redemption.FareCents,
		DiscountCents: redemption.DiscountCents,
		Replayed:      true,
	}, true, nil
}

func enqueuePromotionRedemptionOutboxTx(ctx context.Context, tx *sqlx.Tx, promotion *model.Promotion, redemption *model.PromotionRedemption, breakdown *model.FareBreakdown, now time.Time) error {
	payloadMap := map[string]any{
		"promotion_id":   promotion.ID,
		"redemption_id":  redemption.ID,
		"promotion_code": promotion.Code,
		"rider_id":       redemption.RiderID,
		"ride_id":        redemption.RideID,
		"discount_cents": redemption.DiscountCents,
		"fare_cents":     redemption.FareCents,
		"currency":       redemption.Currency,
		"status":         redemption.Status,
	}
	if breakdown != nil {
		payloadMap["discount_minor"] = breakdown.DiscountMinor
		payloadMap["total_cents"] = breakdown.TotalMinor
		payloadMap["subtotal_minor"] = breakdown.SubtotalMinor
		payloadMap["tax_added_minor"] = breakdown.TaxAddedMinor
		payloadMap["fees_minor"] = breakdown.FeesMinor
	}
	payload, err := json.Marshal(payloadMap)
	if err != nil {
		return wrapDB("encode promotion redemption outbox payload", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO outbox_events
			(aggregate_type, aggregate_id, event_type, payload, dedup_key,
			 status, available_at, attempts, max_attempts, last_error)
		VALUES ('promotion', $1, 'promotion.redeemed', $2::jsonb, $3,
			'pending', $4, 0, 5, '')
		ON CONFLICT (dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING`,
		redemption.ID, string(payload), "promotion-redemption:"+redemption.ID, now); err != nil {
		return wrapDB("enqueue promotion redemption outbox event", err)
	}
	return nil
}

func isUniqueViolation(err error) bool {
	var pqErr *pq.Error
	return errors.As(err, &pqErr) && string(pqErr.Code) == sqlStateUniqueViolation
}

func (r *PromotionRepo) CreatePromotion(ctx context.Context, p *model.Promotion) error {
	if r == nil || r.db == nil {
		return errors.New("create promotion: promotion repository is not configured")
	}
	if p == nil {
		return fmt.Errorf("create promotion: %w", model.ErrPromotionInvalidConfig)
	}
	if p.EffectiveFrom.IsZero() {
		p.EffectiveFrom = r.now()
	}
	vehicles := []string(p.EligibleVehicleTypes)
	if vehicles == nil {
		vehicles = []string{}
	}
	created := &model.Promotion{}
	err := r.db.GetContext(ctx, created, `
		INSERT INTO promotions
			(code, slug, name, description, region_id, currency, discount_type,
			 discount_cents, discount_bps, max_discount_cents, min_fare_cents,
			 eligible_vehicle_types, new_riders_only, effective_from, effective_to,
			 is_active, archived_at, max_redemptions, per_rider_limit, expires_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::text[], $13,
			$14, $15, $16, $17, $18, $19, $15)
		RETURNING `+promotionColumns,
		p.Code, p.Slug, p.Name, p.Description, p.RegionID, p.Currency, p.DiscountType,
		p.DiscountCents, p.DiscountBps, p.MaxDiscountCents, p.MinFareCents,
		pq.Array(vehicles), p.NewRidersOnly, p.EffectiveFrom, p.EffectiveTo,
		p.Active, p.ArchivedAt, p.MaxRedemptions, p.PerRiderLimit)
	if err != nil {
		return wrapDB("create promotion", err)
	}
	*p = *created
	return nil
}

func (r *PromotionRepo) UpdatePromotion(ctx context.Context, p *model.Promotion) error {
	if r == nil || r.db == nil {
		return errors.New("update promotion: promotion repository is not configured")
	}
	if p == nil || strings.TrimSpace(p.ID) == "" {
		return fmt.Errorf("update promotion: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	vehicles := []string(p.EligibleVehicleTypes)
	if vehicles == nil {
		vehicles = []string{}
	}
	updated := &model.Promotion{}
	err := r.db.GetContext(ctx, updated, `
		UPDATE promotions
		SET code = $2, slug = $3, name = $4, description = $5, region_id = $6,
		    currency = $7, discount_type = $8, discount_cents = $9, discount_bps = $10,
		    max_discount_cents = $11, min_fare_cents = $12,
		    eligible_vehicle_types = $13::text[], new_riders_only = $14,
		    effective_from = $15, effective_to = $16, is_active = $17, archived_at = $18,
		    max_redemptions = $19, per_rider_limit = $20, expires_at = $16, updated_at = NOW()
		WHERE id = $1::uuid
		RETURNING `+promotionColumns,
		p.ID, p.Code, p.Slug, p.Name, p.Description, p.RegionID, p.Currency, p.DiscountType,
		p.DiscountCents, p.DiscountBps, p.MaxDiscountCents, p.MinFareCents,
		pq.Array(vehicles), p.NewRidersOnly, p.EffectiveFrom, p.EffectiveTo,
		p.Active, p.ArchivedAt, p.MaxRedemptions, p.PerRiderLimit)
	if err != nil {
		return wrapDB("update promotion", err)
	}
	*p = *updated
	return nil
}

func (r *PromotionRepo) ArchivePromotion(ctx context.Context, id string, at time.Time) (*model.Promotion, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("archive promotion: promotion repository is not configured")
	}
	if at.IsZero() {
		at = r.now()
	}
	archived := &model.Promotion{}
	if err := r.db.GetContext(ctx, archived, `
		UPDATE promotions
		SET is_active = FALSE, archived_at = COALESCE(archived_at, $2), updated_at = $2
		WHERE id = $1::uuid
		RETURNING `+promotionColumns, strings.TrimSpace(id), at.UTC()); err != nil {
		return nil, wrapDB("archive promotion", err)
	}
	return archived, nil
}
