package repository

import (
	"database/sql"
	"fmt"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

// FavoriteRepository persists rider-scoped saved places
// (api_plans/01_[favorites]_rider_favorites.md). Every query is scoped by the
// calling rider: another rider's favorite id is indistinguishable from an
// unknown one (ErrNotFound).
type FavoriteRepository interface {
	// ListByRider returns the rider's favorites newest-first with a stable
	// (created_at DESC, id DESC) tie-breaker. Always returns a non-nil slice.
	ListByRider(riderID string) ([]model.Favorite, error)
	// CreateFavorite inserts a favorite for riderID and fills fav with the
	// persisted row (id/timestamps). A duplicate (rider, provider, place_id)
	// returns ErrConflict.
	CreateFavorite(riderID string, fav *model.Favorite) error
	// DeleteFavorite removes one favorite scoped to riderID. Unknown or foreign
	// ids both return ErrNotFound.
	DeleteFavorite(riderID, id string) error
}

var _ FavoriteRepository = (*FavoriteRepo)(nil)

type FavoriteRepo struct {
	db *sqlx.DB
}

func NewFavoriteRepo(db *sqlx.DB) *FavoriteRepo {
	return &FavoriteRepo{db: db}
}

const favoriteColumns = `id, rider_id, name, lat, lng, address, provider, place_id, created_at, updated_at`

func (r *FavoriteRepo) ListByRider(riderID string) ([]model.Favorite, error) {
	favorites := []model.Favorite{}
	err := r.db.Select(&favorites, `
		SELECT `+favoriteColumns+`
		FROM rider_favorites
		WHERE rider_id = $1
		ORDER BY created_at DESC, id DESC`, riderID)
	if err != nil {
		return nil, wrapDB("list rider favorites", err)
	}
	return favorites, nil
}

func (r *FavoriteRepo) CreateFavorite(riderID string, fav *model.Favorite) error {
	err := r.db.QueryRowx(`
		INSERT INTO rider_favorites
			(rider_id, name, lat, lng, address, provider, place_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		RETURNING `+favoriteColumns,
		riderID, fav.Name, fav.Lat, fav.Lng, fav.Address, fav.Provider, fav.PlaceID).
		StructScan(fav)
	if err != nil {
		return wrapDB("create rider favorite", err)
	}
	return nil
}

func (r *FavoriteRepo) DeleteFavorite(riderID, id string) error {
	res, err := r.db.Exec(`
		DELETE FROM rider_favorites
		WHERE id = $1 AND rider_id = $2`, id, riderID)
	if err != nil {
		return wrapDB("delete rider favorite", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return wrapDB("delete rider favorite rows affected", err)
	}
	if n == 0 {
		return fmt.Errorf("delete rider favorite: %w: %w", ErrNotFound, sql.ErrNoRows)
	}
	return nil
}
