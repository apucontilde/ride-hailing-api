package handler

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

type RiderHandler struct {
	riderService *service.RiderService
	userRepo     repository.UserRepository
	auditor      service.Auditor
}

func NewRiderHandler(riderService *service.RiderService, userRepo repository.UserRepository) *RiderHandler {
	return &RiderHandler{riderService: riderService, userRepo: userRepo}
}

// SetAuditor wires the sensitive-action audit sink (account deletion).
func (h *RiderHandler) SetAuditor(auditor service.Auditor) {
	if auditor != nil {
		h.auditor = auditor
	}
}

type updateRiderRequest struct {
	FirstName string `json:"first_name"`
	LastName  string `json:"last_name"`
	PhotoURL  string `json:"photo_url"`
	Phone     string `json:"phone"`
	// ExpectedVersion optionally guards the profile write (409 on stale).
	ExpectedVersion *int64 `json:"expected_version"`
}

type updateStatusRequest struct {
	Status          string `json:"status" binding:"required"`
	ExpectedVersion *int64 `json:"expected_version"`
}

// requireSelfUser applies the central self-access policy to /me handlers and
// returns the actor on success (writing the 401/404 envelope on failure).
func requireSelfUser(c *gin.Context) (authz.Actor, bool) {
	userValue, _ := c.Get("user_id")
	userID, _ := userValue.(string)
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanAccessSelf(actor, userID), authzErrorMessages{
		hidden:          "user not found",
		unauthenticated: "authentication required",
	}, nil) {
		return authz.Actor{}, false
	}
	return actor, true
}

// GetProfile godoc
//
//	@Summary	Get the rider profile
//	@Tags		rider
//	@Produce	json
//	@Security	BearerAuth
//	@Success	200	{object}	RiderProfileResponse
//	@Header		200	{string}	X-Entity-Version	"Current optimistic-concurrency version of the rider profile"
//	@Failure	404	{object}	ErrorResponse	"Rider not found"
//	@Router		/api/v1/rider/me [get]
func (h *RiderHandler) GetProfile(c *gin.Context) {
	actor, ok := requireSelfUser(c)
	if !ok {
		return
	}
	rider, err := h.userRepo.FindRiderByID(actor.UserID)
	if err != nil {
		respondRepo(c, err, "rider not found", "", "failed to load rider")
		return
	}
	user, err := h.userRepo.FindByID(actor.UserID)
	if err != nil {
		respondRepo(c, err, "user not found", "", "failed to load user")
		return
	}
	setEntityVersionHeader(c, rider.Version)
	c.JSON(http.StatusOK, gin.H{
		"user":  sanitizeUser(user),
		"rider": rider,
	})
}

// UpdateProfile godoc
//
//	@Summary	Update the rider profile
//	@Tags		rider
//	@Accept		json
//	@Produce	json
//	@Security		BearerAuth
//	@Param			body				body		updateRiderRequest	true	"Profile fields to update"
//	@Param			X-Expected-Version	header		string				false	"Optimistic-concurrency version; alternative to expected_version in the body"
//	@Param			If-Match			header		string				false	"Optimistic-concurrency version (weak/version= forms accepted); alternative to expected_version"
//	@Param			expected_version	query		string				false	"Optimistic-concurrency version; alternative to expected_version in the body/header"
//	@Success		200					{object}	RiderResponse
//	@Header			200					{string}	X-Entity-Version	"Current optimistic-concurrency version after the update"
//	@Failure		409					{object}	ErrorResponse	"Rider profile was modified (stale version)"
//	@Failure		422					{object}	ErrorResponse	"Validation error"
//	@Router			/api/v1/rider/me [put]
func (h *RiderHandler) UpdateProfile(c *gin.Context) {
	actor, ok := requireSelfUser(c)
	if !ok {
		return
	}
	var body updateRiderRequest
	if !bindJSON(c, &body, "") {
		return
	}
	expectedVersion, ok := parseExpectedVersion(c, body.ExpectedVersion)
	if !ok {
		return
	}

	rider, err := h.userRepo.FindRiderByID(actor.UserID)
	if err != nil {
		respondRepo(c, err, "rider not found", "", "failed to load rider")
		return
	}
	rider.FirstName = body.FirstName
	rider.LastName = body.LastName
	rider.PhotoURL = body.PhotoURL
	if vrepo, ok := h.userRepo.(versionedUserRepository); ok {
		updated, uerr := vrepo.UpdateRiderVersioned(rider, expectedVersion)
		if uerr != nil {
			if errors.Is(uerr, repository.ErrConflict) || errors.Is(uerr, repository.ErrStaleVersion) {
				fail(c, http.StatusConflict, "CONFLICT", "rider profile was modified; refresh and retry", uerr)
				return
			}
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update rider profile", uerr)
			return
		}
		if updated != nil {
			rider = updated
		}
	} else if err := h.userRepo.UpdateRider(rider); err != nil {
		if errors.Is(err, repository.ErrConflict) || errors.Is(err, repository.ErrStaleVersion) {
			fail(c, http.StatusConflict, "CONFLICT", "rider profile was modified; refresh and retry", err)
			return
		}
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update rider profile", err)
		return
	}

	if body.Phone != "" {
		user, err := h.userRepo.FindByID(actor.UserID)
		if err != nil {
			respondRepo(c, err, "user not found", "", "failed to load user")
			return
		}
		user.Phone = body.Phone
		if vrepo, ok := h.userRepo.(versionedUserRepository); ok {
			if _, uerr := vrepo.UpdateUserVersioned(user, nil); uerr != nil {
				if errors.Is(uerr, repository.ErrConflict) || errors.Is(uerr, repository.ErrStaleVersion) {
					fail(c, http.StatusConflict, "CONFLICT", "user profile was modified; refresh and retry", uerr)
					return
				}
				fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update user phone", uerr)
				return
			}
		} else if err := h.userRepo.UpdateUser(user); err != nil {
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update user phone", err)
			return
		}
	}

	setEntityVersionHeader(c, rider.Version)
	c.JSON(http.StatusOK, gin.H{"rider": rider})
}

// UpdateStatus godoc
//
//	@Summary	Update the rider status
//	@Tags		rider
//	@Accept		json
//	@Produce	json
//	@Security		BearerAuth
//	@Param			body				body		updateStatusRequest	true	"New status (e.g. idle)"
//	@Param			X-Expected-Version	header		string				false	"Optimistic-concurrency version; alternative to expected_version in the body"
//	@Param			If-Match			header		string				false	"Optimistic-concurrency version (weak/version= forms accepted); alternative to expected_version"
//	@Param			expected_version	query		string				false	"Optimistic-concurrency version; alternative to expected_version in the body/header"
//	@Success		200					{object}	RiderResponse
//	@Header			200					{string}	X-Entity-Version	"Current optimistic-concurrency version after the update"
//	@Failure		409					{object}	ErrorResponse	"Rider profile was modified (stale version)"
//	@Failure		422					{object}	ErrorResponse	"Validation error"
//	@Router			/api/v1/rider/me/status [put]
func (h *RiderHandler) UpdateStatus(c *gin.Context) {
	actor, ok := requireSelfUser(c)
	if !ok {
		return
	}
	var body updateStatusRequest
	if !bindJSON(c, &body, "") {
		return
	}
	expectedVersion, ok := parseExpectedVersion(c, body.ExpectedVersion)
	if !ok {
		return
	}

	rider, err := h.userRepo.FindRiderByID(actor.UserID)
	if err != nil {
		respondRepo(c, err, "rider not found", "", "failed to load rider")
		return
	}
	rider.Status = body.Status
	if vrepo, ok := h.userRepo.(versionedUserRepository); ok {
		updated, uerr := vrepo.UpdateRiderVersioned(rider, expectedVersion)
		if uerr != nil {
			if errors.Is(uerr, repository.ErrConflict) || errors.Is(uerr, repository.ErrStaleVersion) {
				fail(c, http.StatusConflict, "CONFLICT", "rider profile was modified; refresh and retry", uerr)
				return
			}
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update rider status", uerr)
			return
		}
		if updated != nil {
			rider = updated
		}
	} else if err := h.userRepo.UpdateRider(rider); err != nil {
		if errors.Is(err, repository.ErrConflict) || errors.Is(err, repository.ErrStaleVersion) {
			fail(c, http.StatusConflict, "CONFLICT", "rider profile was modified; refresh and retry", err)
			return
		}
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update rider status", err)
		return
	}
	setEntityVersionHeader(c, rider.Version)
	c.JSON(http.StatusOK, gin.H{"rider": rider})
}

// DeleteAccount godoc
//
//	@Summary		Deactivate the rider account
//	@Description	Soft-deletes the authenticated user's account.
//	@Tags			rider
//	@Produce		json
//	@Security		BearerAuth
//	@Success		200	{object}	MessageResponse
//	@Router			/api/v1/rider/me [delete]
func (h *RiderHandler) DeleteAccount(c *gin.Context) {
	actor, ok := requireSelfUser(c)
	if !ok {
		return
	}
	if err := h.userRepo.SoftDeleteUser(actor.UserID); err != nil {
		auditFailure(c, h.auditor, "account.delete", "user", actor.UserID, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to deactivate account", err)
		return
	}
	auditSuccess(c, h.auditor, "account.delete", "user", actor.UserID, nil)
	c.JSON(http.StatusOK, gin.H{"message": "account deactivated"})
}

func sanitizeUser(u *model.User) gin.H {
	return gin.H{
		"id":     u.ID,
		"email":  u.Email,
		"phone":  u.Phone,
		"role":   u.Role,
		"status": u.Status,
	}
}
