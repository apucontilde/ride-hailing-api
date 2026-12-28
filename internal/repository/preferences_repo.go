package repository

import (
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/jmoiron/sqlx"
)

// PreferencesRepository stores each rider's opaque JSON preferences object
// (api_plans/[preferences]_rider_preferences.md). Reads and writes are scoped
// to the authenticated user.
type PreferencesRepository interface {
	// Get returns the stored JSON object, or the empty object "{}" when the
	// rider has no row yet. A missing row is a normal state, not 404.
	Get(userID string) (json.RawMessage, error)
	// Upsert stores the JSON object and returns the normalized (JSONB) value
	// Postgres persisted.
	Upsert(userID string, preferences json.RawMessage) (json.RawMessage, error)
}

var _ PreferencesRepository = (*PreferencesRepo)(nil)

type PreferencesRepo struct {
	db *sqlx.DB
}

func NewPreferencesRepo(db *sqlx.DB) *PreferencesRepo {
	return &PreferencesRepo{db: db}
}

func (r *PreferencesRepo) Get(userID string) (json.RawMessage, error) {
	var raw []byte
	err := r.db.Get(&raw, `SELECT preferences FROM rider_preferences WHERE user_id = $1`, userID)
	if errors.Is(err, sql.ErrNoRows) {
		return json.RawMessage(`{}`), nil
	}
	if err != nil {
		return nil, wrapDB("load rider preferences", err)
	}
	return json.RawMessage(raw), nil
}

func (r *PreferencesRepo) Upsert(userID string, preferences json.RawMessage) (json.RawMessage, error) {
	var raw []byte
	err := r.db.Get(&raw, `
		INSERT INTO rider_preferences (user_id, preferences, updated_at)
		VALUES ($1, $2::jsonb, NOW())
		ON CONFLICT (user_id) DO UPDATE
			SET preferences = EXCLUDED.preferences,
			    updated_at = NOW()
		RETURNING preferences`, userID, string(preferences))
	if err != nil {
		return nil, wrapDB("upsert rider preferences", err)
	}
	return json.RawMessage(raw), nil
}
