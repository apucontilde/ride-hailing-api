package repository

import (
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/jmoiron/sqlx"
)

// PreferencesRepository stores each rider's opaque JSON preferences object
// (api_plans/STATUS.md [preferences]). Reads and writes are scoped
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
	raw, _, err := r.UpsertIfVersion(userID, preferences, nil)
	return raw, err
}

// GetWithVersion returns the stored preferences object and its optimistic
// version (0 when the rider has no row yet, matching the empty-object default).
func (r *PreferencesRepo) GetWithVersion(userID string) (json.RawMessage, int64, error) {
	var row struct {
		Preferences []byte `db:"preferences"`
		Version     int64  `db:"version"`
	}
	err := r.db.Get(&row, `SELECT preferences, version FROM rider_preferences WHERE user_id = $1`, userID)
	if errors.Is(err, sql.ErrNoRows) {
		return json.RawMessage(`{}`), 0, nil
	}
	if err != nil {
		return nil, 0, wrapDB("load rider preferences", err)
	}
	return json.RawMessage(row.Preferences), row.Version, nil
}

// UpsertIfVersion stores the preferences object with an optional expected
// version (migration 044). A non-nil expected must match the stored row's
// version (0 means "expect no row yet"); a mismatch is a typed stale-version
// conflict (409) and leaves the stored object untouched. Every successful write
// increments the version and returns it.
func (r *PreferencesRepo) UpsertIfVersion(userID string, preferences json.RawMessage, expectedVersion *int64) (json.RawMessage, int64, error) {
	if expectedVersion == nil {
		var row struct {
			Preferences []byte `db:"preferences"`
			Version     int64  `db:"version"`
		}
		err := r.db.Get(&row, `
			INSERT INTO rider_preferences (user_id, preferences, updated_at)
			VALUES ($1, $2::jsonb, NOW())
			ON CONFLICT (user_id) DO UPDATE
				SET preferences = EXCLUDED.preferences,
				    updated_at = NOW(),
				    version = rider_preferences.version + 1
			RETURNING preferences, version`, userID, string(preferences))
		if err != nil {
			return nil, 0, wrapDB("upsert rider preferences", err)
		}
		return json.RawMessage(row.Preferences), row.Version, nil
	}

	if *expectedVersion <= 0 {
		// Expecting "no stored row yet": insert only if absent.
		var row struct {
			Preferences []byte `db:"preferences"`
			Version     int64  `db:"version"`
		}
		err := r.db.Get(&row, `
			INSERT INTO rider_preferences (user_id, preferences, updated_at, version)
			VALUES ($1, $2::jsonb, NOW(), 1)
			ON CONFLICT (user_id) DO NOTHING
			RETURNING preferences, version`, userID, string(preferences))
		if errors.Is(err, sql.ErrNoRows) {
			return nil, 0, staleVersionError("upsert rider preferences")
		}
		if err != nil {
			return nil, 0, wrapDB("create rider preferences", err)
		}
		return json.RawMessage(row.Preferences), row.Version, nil
	}

	var row struct {
		Preferences []byte `db:"preferences"`
		Version     int64  `db:"version"`
	}
	err := r.db.Get(&row, `
		UPDATE rider_preferences
		SET preferences = $2::jsonb,
		    updated_at = NOW(),
		    version = version + 1
		WHERE user_id = $1 AND version = $3
		RETURNING preferences, version`, userID, string(preferences), *expectedVersion)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, 0, staleVersionError("upsert rider preferences")
	}
	if err != nil {
		return nil, 0, wrapDB("update rider preferences", err)
	}
	return json.RawMessage(row.Preferences), row.Version, nil
}
