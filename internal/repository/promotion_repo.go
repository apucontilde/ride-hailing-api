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
// idempotent replay of an existing one.
type RedeemPromotionResult struct {
	Promotion     *model.Promotion
	Redemption    *model.PromotionRedemption
	BaseFareCents int64
	DiscountCents int64
	Replayed      bool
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
	var ride struct {
		ID           string  `db:"id"`
		RiderID      string  `db:"rider_id"`
		Status       string  `db:"status"`
		VehicleType  string  `db:"vehicle_type"`
		FareRegionID *string `db:"fare_region_id"`
		FareCurrency *string `db:"fare_currency"`
		TotalFare    float64 `db:"total_fare"`
	}
	if err := tx.GetContext(ctx, &ride, `
		SELECT id, rider_id, status, vehicle_type, fare_region_id, fare_currency, total_fare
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
	fareCents, centsErr := model.MajorToCents(ride.TotalFare)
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

	redemption := &model.PromotionRedemption{}
	if err := tx.GetContext(ctx, redemption, `
		INSERT INTO promotion_redemptions
			(promotion_id, rider_id, ride_id, idempotency_key, discount_cents,
			 fare_cents, currency, status, created_at, updated_at)
		VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, 'redeemed', $8, $8)
		RETURNING `+redemptionColumns,
		promotion.ID, req.RiderID, req.RideID, req.IdempotencyKey, discountCents,
		fareCents, model.NormalizePromotionCurrency(currency), now); err != nil {
		if isUniqueViolation(err) {
			return nil, fmt.Errorf("create promotion redemption: %w: %w", model.ErrPromotionAlreadyApplied, err)
		}
		return nil, wrapDB("create promotion redemption", err)
	}

	if _, err := tx.ExecContext(ctx,
		`UPDATE promotions SET current_uses = current_uses + 1, updated_at = updated_at WHERE id = $1::uuid`,
		promotion.ID); err != nil {
		return nil, wrapDB("increment promotion current uses", err)
	}

	if err := enqueuePromotionRedemptionOutboxTx(ctx, tx, promotion, redemption, now); err != nil {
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
	}, nil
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

func enqueuePromotionRedemptionOutboxTx(ctx context.Context, tx *sqlx.Tx, promotion *model.Promotion, redemption *model.PromotionRedemption, now time.Time) error {
	payload, err := json.Marshal(map[string]any{
		"promotion_id":   promotion.ID,
		"redemption_id":  redemption.ID,
		"promotion_code": promotion.Code,
		"rider_id":       redemption.RiderID,
		"ride_id":        redemption.RideID,
		"discount_cents": redemption.DiscountCents,
		"fare_cents":     redemption.FareCents,
		"currency":       redemption.Currency,
		"status":         redemption.Status,
	})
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
