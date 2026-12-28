package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jmoiron/sqlx"
)

// AdminFeatureOverride is one explicit per-region feature flag override row
// from region_features.
type AdminFeatureOverride struct {
	FeatureKey string    `db:"feature_key" json:"feature_key"`
	RegionID   string    `db:"region_id" json:"region_id"`
	Enabled    bool      `db:"enabled" json:"enabled"`
	UpdatedAt  time.Time `db:"updated_at" json:"updated_at"`
}

// AdminFeatureRepository is the operator configuration surface for
// region_features. Writes are audited and must invalidate the in-process flag
// resolver cache; reads list every explicit override.
type AdminFeatureRepository interface {
	ListRegionFeatures(ctx context.Context) ([]AdminFeatureOverride, error)
	FindRegionFeature(ctx context.Context, featureKey, regionID string) (*AdminFeatureOverride, error)
	SetRegionFeature(ctx context.Context, featureKey, regionID string, enabled bool) (*AdminFeatureOverride, error)
	DeleteRegionFeature(ctx context.Context, featureKey, regionID string) (bool, error)
}

var _ AdminFeatureRepository = (*AdminFeatureRepo)(nil)

type AdminFeatureRepo struct {
	db *sqlx.DB
}

func NewAdminFeatureRepo(db *sqlx.DB) *AdminFeatureRepo {
	return &AdminFeatureRepo{db: db}
}

func (r *AdminFeatureRepo) ListRegionFeatures(ctx context.Context) ([]AdminFeatureOverride, error) {
	rows := []AdminFeatureOverride{}
	if r == nil || r.db == nil {
		return rows, errors.New("list region features: repository is not configured")
	}
	if err := r.db.SelectContext(ctx, &rows, `
		SELECT feature_key, region_id, enabled, updated_at
		FROM region_features ORDER BY feature_key, region_id`); err != nil {
		return rows, wrapDB("list region features", err)
	}
	return rows, nil
}

func (r *AdminFeatureRepo) FindRegionFeature(ctx context.Context, featureKey, regionID string) (*AdminFeatureOverride, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("load region feature: repository is not configured")
	}
	row := &AdminFeatureOverride{}
	if err := r.db.GetContext(ctx, row, `
		SELECT feature_key, region_id, enabled, updated_at
		FROM region_features WHERE feature_key = $1 AND region_id = $2`,
		strings.TrimSpace(featureKey), strings.TrimSpace(regionID)); err != nil {
		return nil, wrapDB("load region feature", err)
	}
	return row, nil
}

func (r *AdminFeatureRepo) SetRegionFeature(ctx context.Context, featureKey, regionID string, enabled bool) (*AdminFeatureOverride, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("set region feature: repository is not configured")
	}
	featureKey = strings.TrimSpace(featureKey)
	regionID = strings.TrimSpace(regionID)
	if featureKey == "" || regionID == "" {
		return nil, fmt.Errorf("set region feature: feature_key and region_id are required: %w", ErrConflict)
	}
	var exists bool
	if err := r.db.GetContext(ctx, &exists, `SELECT EXISTS(SELECT 1 FROM routing_regions WHERE region_id = $1)`, regionID); err != nil {
		return nil, wrapDB("check routing region for feature override", err)
	}
	if !exists {
		return nil, fmt.Errorf("set region feature: region %q: %w", regionID, ErrNotFound)
	}
	row := &AdminFeatureOverride{}
	if err := r.db.GetContext(ctx, row, `
		INSERT INTO region_features (region_id, feature_key, enabled, updated_at)
		VALUES ($1, $2, $3, NOW())
		ON CONFLICT (region_id, feature_key) DO UPDATE
		SET enabled = EXCLUDED.enabled, updated_at = NOW()
		RETURNING feature_key, region_id, enabled, updated_at`,
		regionID, featureKey, enabled); err != nil {
		return nil, wrapDB("set region feature", err)
	}
	return row, nil
}

func (r *AdminFeatureRepo) DeleteRegionFeature(ctx context.Context, featureKey, regionID string) (bool, error) {
	if r == nil || r.db == nil {
		return false, errors.New("delete region feature: repository is not configured")
	}
	res, err := r.db.ExecContext(ctx, `
		DELETE FROM region_features WHERE feature_key = $1 AND region_id = $2`,
		strings.TrimSpace(featureKey), strings.TrimSpace(regionID))
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, wrapDB("delete region feature", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return false, wrapDB("delete region feature", err)
	}
	return affected > 0, nil
}
