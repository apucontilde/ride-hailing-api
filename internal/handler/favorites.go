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
// (api_plans/STATUS.md [favorites]). Identity always comes from the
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

// ListFavorites godoc
//
//	@Summary		List rider favorites
//	@Description	Returns the authenticated rider's saved places, newest first (created_at DESC, id DESC). Another rider's favorites are never visible.
//	@Tags			rider
//	@Produce		json
//	@Security		BearerAuth
//	@Success		200	{object}	FavoriteListResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Rider access required"
//	@Failure		500	{object}	ErrorResponse	"Failed to load favorites"
//	@Router			/api/v1/rider/favorites [get]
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
	c.JSON(http.StatusOK, FavoriteListResponse{Favorites: favorites})
}

// CreateFavorite godoc
//
//	@Summary		Save a rider favorite
//	@Description	Stores a rider-scoped saved place. name, lat and lng are required; address, provider and place_id are optional. Unknown fields (including rider_id) are rejected. Saving a duplicate (rider, provider, place_id) answers 409 CONFLICT; free-form favorites without place_id are not deduplicated.
//	@Tags			rider
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			body	body		favoriteRequest	true	"Favorite place to save"
//	@Success		201		{object}	FavoriteResponse
//	@Failure		400		{object}	ErrorResponse	"Malformed request body"
//	@Failure		401		{object}	ErrorResponse	"Authentication required"
//	@Failure		403		{object}	ErrorResponse	"Rider access required"
//	@Failure		404		{object}	ErrorResponse	"Favorite not found"
//	@Failure		409		{object}	ErrorResponse	"Favorite already exists"
//	@Failure		422		{object}	ErrorResponse	"Validation error"
//	@Failure		500		{object}	ErrorResponse	"Failed to save favorite"
//	@Router			/api/v1/rider/favorites [post]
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
	c.JSON(http.StatusCreated, FavoriteResponse{
		Message:  "favorite saved",
		Favorite: fav,
	})
}

// DeleteFavorite godoc
//
//	@Summary		Delete a rider favorite
//	@Description	Deletes one saved place owned by the authenticated rider. An unknown or another rider's favorite id answers 404 NOT_FOUND; a malformed id answers 422 VALIDATION_ERROR.
//	@Tags			rider
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id	path		string	true	"Favorite ID (UUID)"
//	@Success		200	{object}	MessageResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Rider access required"
//	@Failure		404	{object}	ErrorResponse	"Favorite not found"
//	@Failure		409	{object}	ErrorResponse	"Favorite conflict"
//	@Failure		422	{object}	ErrorResponse	"Invalid favorite id"
//	@Failure		500	{object}	ErrorResponse	"Failed to delete favorite"
//	@Router			/api/v1/rider/favorites/{id} [delete]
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
	c.JSON(http.StatusOK, MessageResponse{Message: "favorite deleted"})
}
