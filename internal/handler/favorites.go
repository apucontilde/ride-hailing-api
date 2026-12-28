package handler

import (
	"errors"
	"fmt"
	"math"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

const (
	maxFavoriteBodyBytes  = 64 * 1024
	maxFavoriteNameBytes  = 80
	maxFavoriteAddrBytes  = 500
	maxFavoriteProvBytes  = 64
	maxFavoritePlaceBytes = 255
)

type favoriteRequest struct {
	Name     string   `json:"name"`
	Address  string   `json:"address"`
	Lat      *float64 `json:"lat"`
	Lng      *float64 `json:"lng"`
	Provider string   `json:"provider"`
	PlaceID  *string  `json:"place_id"`
}

// FavoritesHandler serves the rider-scoped saved-places routes
// (api_plans/01_[favorites]_rider_favorites.md). Identity always comes from the
// verified actor, never the request body or path.
type FavoritesHandler struct {
	favorites repository.FavoriteRepository
}

func NewFavoritesHandler(favorites repository.FavoriteRepository) *FavoritesHandler {
	return &FavoritesHandler{favorites: favorites}
}

// requireFavoriteRider enforces the authenticated rider actor and returns it.
// It writes the standard 401/403 envelope and returns false on failure.
func requireFavoriteRider(c *gin.Context) (authz.Actor, bool) {
	actor := actorFromContext(c)
	if actor.UserID == "" {
		failAuthz(c, authz.Deny(authz.ReasonUnauthenticated), authzErrorMessages{
			unauthenticated: "authentication required",
		}, nil)
		return authz.Actor{}, false
	}
	if !actor.HasRole(authz.RoleRider) {
		failAuthz(c, authz.Deny(authz.ReasonForbidden), authzErrorMessages{
			forbidden: "rider access required",
		}, nil)
		return authz.Actor{}, false
	}
	return actor, true
}

func validateFavoriteRequest(req *favoriteRequest) (model.Favorite, string, error) {
	var fav model.Favorite

	name := strings.TrimSpace(req.Name)
	if name == "" {
		return fav, "Name is required", fmt.Errorf("[favorites] missing name")
	}
	if utf8.RuneCountInString(name) > maxFavoriteNameBytes {
		return fav, "Invalid name", fmt.Errorf("[favorites] name exceeds %d characters", maxFavoriteNameBytes)
	}

	if req.Lat == nil {
		return fav, "Latitude is required", fmt.Errorf("[favorites] missing lat")
	}
	if req.Lng == nil {
		return fav, "Longitude is required", fmt.Errorf("[favorites] missing lng")
	}
	if math.IsNaN(*req.Lat) || math.IsInf(*req.Lat, 0) || *req.Lat < -90 || *req.Lat > 90 {
		return fav, "Invalid latitude", fmt.Errorf("[favorites] lat out of range: %v", *req.Lat)
	}
	if math.IsNaN(*req.Lng) || math.IsInf(*req.Lng, 0) || *req.Lng < -180 || *req.Lng > 180 {
		return fav, "Invalid longitude", fmt.Errorf("[favorites] lng out of range: %v", *req.Lng)
	}

	address := strings.TrimSpace(req.Address)
	if utf8.RuneCountInString(address) > maxFavoriteAddrBytes {
		return fav, "Invalid address", fmt.Errorf("[favorites] address exceeds %d characters", maxFavoriteAddrBytes)
	}

	provider := strings.TrimSpace(req.Provider)
	if utf8.RuneCountInString(provider) > maxFavoriteProvBytes {
		return fav, "Invalid provider", fmt.Errorf("[favorites] provider exceeds %d characters", maxFavoriteProvBytes)
	}

	var placeID *string
	if req.PlaceID != nil {
		id := strings.TrimSpace(*req.PlaceID)
		if id != "" {
			if utf8.RuneCountInString(id) > maxFavoritePlaceBytes {
				return fav, "Invalid place_id", fmt.Errorf("[favorites] place_id exceeds %d characters", maxFavoritePlaceBytes)
			}
			placeID = &id
		}
	}

	fav.Name = name
	fav.Address = address
	fav.Lat = *req.Lat
	fav.Lng = *req.Lng
	fav.Provider = provider
	fav.PlaceID = placeID
	return fav, "", nil
}

// ListFavorites serves GET /api/v1/rider/favorites.
func (h *FavoritesHandler) ListFavorites(c *gin.Context) {
	if h.favorites == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load favorites",
			errors.New("favorite repository is not configured"))
		return
	}
	actor, ok := requireFavoriteRider(c)
	if !ok {
		return
	}
	favorites, err := h.favorites.ListByRider(actor.UserID)
	if err != nil {
		respondRepo(c, err, "", "", "failed to load favorites")
		return
	}
	if favorites == nil {
		favorites = []model.Favorite{}
	}
	c.JSON(http.StatusOK, gin.H{"favorites": favorites})
}

// CreateFavorite serves POST /api/v1/rider/favorites.
func (h *FavoritesHandler) CreateFavorite(c *gin.Context) {
	if h.favorites == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to save favorite",
			errors.New("favorite repository is not configured"))
		return
	}
	actor, ok := requireFavoriteRider(c)
	if !ok {
		return
	}

	var req favoriteRequest
	if !bindStrictJSON(c, &req, maxFavoriteBodyBytes, "[favorites]") {
		return
	}
	fav, msg, cause := validateFavoriteRequest(&req)
	if cause != nil || msg != "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", msg, cause)
		return
	}

	if err := h.favorites.CreateFavorite(actor.UserID, &fav); err != nil {
		respondRepo(c, err, "favorite not found", "favorite already exists", "failed to save favorite")
		return
	}
	c.JSON(http.StatusCreated, gin.H{
		"message":  "favorite saved",
		"favorite": fav,
	})
}

// DeleteFavorite serves DELETE /api/v1/rider/favorites/:id.
func (h *FavoritesHandler) DeleteFavorite(c *gin.Context) {
	if h.favorites == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to delete favorite",
			errors.New("favorite repository is not configured"))
		return
	}
	actor, ok := requireFavoriteRider(c)
	if !ok {
		return
	}
	id := c.Param("id")
	if !uuidRE.MatchString(id) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid favorite id",
			fmt.Errorf("[favorites] invalid favorite id=%q", id))
		return
	}
	if err := h.favorites.DeleteFavorite(actor.UserID, id); err != nil {
		respondRepo(c, err, "favorite not found", "favorite conflict", "failed to delete favorite")
		return
	}
	c.JSON(http.StatusOK, gin.H{"message": "favorite deleted"})
}
