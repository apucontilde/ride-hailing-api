package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// AdminUserView is the PII-minimized admin support projection for a user
// account: masked contact details, role, verification flags and status only.
// Password hashes, tokens, reset codes and raw contact fields are never exposed.
type AdminUserView struct {
	ID            string    `json:"id"`
	Role          string    `json:"role"`
	Status        string    `json:"status"`
	EmailMasked   string    `json:"email_masked"`
	PhoneMasked   string    `json:"phone_masked"`
	EmailVerified bool      `json:"email_verified"`
	PhoneVerified bool      `json:"phone_verified"`
	CreatedAt     time.Time `json:"created_at"`
	UpdatedAt     time.Time `json:"updated_at"`
	Version       int64     `json:"version"`
}

type AdminUserListResponse struct {
	Users      []AdminUserView `json:"users"`
	NextCursor string          `json:"next_cursor,omitempty"`
}

type AdminUserResponse struct {
	User AdminUserView `json:"user"`
}

type adminUserStatusRequest struct {
	Status          string `json:"status"`
	Reason          string `json:"reason"`
	ExpectedVersion *int64 `json:"expected_version"`
	IdempotencyKey  string `json:"idempotency_key"`
}

type adminUserVerificationRequest struct {
	EmailVerified   *bool  `json:"email_verified"`
	PhoneVerified   *bool  `json:"phone_verified"`
	Reason          string `json:"reason"`
	ExpectedVersion *int64 `json:"expected_version"`
	IdempotencyKey  string `json:"idempotency_key"`
}

func adminUserView(u *model.User) AdminUserView {
	return AdminUserView{
		ID: u.ID, Role: u.Role, Status: u.Status,
		EmailMasked: maskEmail(u.Email), PhoneMasked: maskPhone(u.Phone),
		EmailVerified: u.EmailVerified, PhoneVerified: u.PhoneVerified,
		CreatedAt: u.CreatedAt, UpdatedAt: u.UpdatedAt, Version: u.Version,
	}
}

func isValidAdminUserStatus(status string) bool {
	switch status {
	case "active", "suspended", "deleted":
		return true
	}
	return false
}

func isValidAdminUserRole(role string) bool {
	switch role {
	case "rider", "driver", "admin", "support":
		return true
	}
	return false
}

// AdminListUsers godoc
//
//	@Summary		List users for admin/support operations
//	@Description	Scoped admin/support read (users:read or users:write) with exact-match role/status/email filters and cursor pagination. Returns masked contact fields and verification state only; no password hashes/tokens/raw PII. Audited.
//	@Tags			admin-users
//	@Produce		json
//	@Security		BearerAuth
//	@Param			role	query		string	false	"Filter by role (rider, driver, admin, support)"
//	@Param			status	query		string	false	"Filter by status (active, suspended, deleted)"
//	@Param			email	query		string	false	"Exact-match email lookup (result remains masked)"
//	@Param			cursor	query		string	false	"Opaque keyset cursor from next_cursor"
//	@Param			limit	query		int		false	"Page size (default 50, max 200)"	default(50)
//	@Success		200		{object}	AdminUserListResponse
//	@Failure		401		{object}	ErrorResponse	"Authentication required"
//	@Failure		403		{object}	ErrorResponse	"Admin/support user access required"
//	@Failure		422		{object}	ErrorResponse	"Validation error"
//	@Failure		500		{object}	ErrorResponse	"Failed to load users"
//	@Router			/api/v1/admin/users [get]
func (h *AdminHandler) AdminListUsers(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAdminUsers(actor), authzErrorMessages{
		forbidden:       "admin/support user access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "user.admin.list", "user", "list", nil)
		return
	}
	repo := h.adminUsers()
	if repo == nil {
		err := errors.New("admin user repository is not configured")
		auditFailure(c, h.auditor, "user.admin.list", "user", "list", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load users", err)
		return
	}
	var filter repository.AdminUserFilter
	filter.Role = strings.TrimSpace(c.Query("role"))
	if filter.Role != "" && !isValidAdminUserRole(filter.Role) {
		err := fmt.Errorf("invalid role %q", filter.Role)
		auditFailure(c, h.auditor, "user.admin.list", "user", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid role", err)
		return
	}
	filter.Status = strings.TrimSpace(c.Query("status"))
	if filter.Status != "" && !isValidAdminUserStatus(filter.Status) {
		err := fmt.Errorf("invalid status %q", filter.Status)
		auditFailure(c, h.auditor, "user.admin.list", "user", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid status", err)
		return
	}
	filter.Email = strings.TrimSpace(c.Query("email"))
	if len(filter.Email) > 254 {
		err := errors.New("email filter too long")
		auditFailure(c, h.auditor, "user.admin.list", "user", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid email filter", err)
		return
	}
	limit, err := parseAdminLimit(c)
	if err != nil {
		auditFailure(c, h.auditor, "user.admin.list", "user", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	filter.Limit = limit
	filter.Cursor = strings.TrimSpace(c.Query("cursor"))
	page, err := repo.ListUsersForAdmin(c.Request.Context(), filter)
	if err != nil {
		auditFailure(c, h.auditor, "user.admin.list", "user", "list", err, map[string]any{
			"role": filter.Role, "status": filter.Status, "limit": filter.Limit,
		})
		writeAdminError(c, err, "user not found", "", "failed to load users")
		return
	}
	views := make([]AdminUserView, 0, len(page.Users))
	for i := range page.Users {
		views = append(views, adminUserView(&page.Users[i]))
	}
	auditSuccess(c, h.auditor, "user.admin.list", "user", "list", map[string]any{
		"role": filter.Role, "status": filter.Status, "has_email_filter": filter.Email != "",
		"limit": filter.Limit, "has_cursor": filter.Cursor != "", "result_count": len(views),
	})
	c.JSON(http.StatusOK, AdminUserListResponse{Users: views, NextCursor: page.NextCursor})
}

// AdminGetUser godoc
//
//	@Summary		Inspect a user for admin/support operations
//	@Description	Scoped admin/support read returning the masked, non-secret account projection. Unknown ids are 404. Audited.
//	@Tags			admin-users
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id	path		string	true	"User ID (UUID)"
//	@Success		200	{object}	AdminUserResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Admin/support user access required"
//	@Failure		404	{object}	ErrorResponse	"User not found"
//	@Failure		422	{object}	ErrorResponse	"Invalid user id"
//	@Failure		500	{object}	ErrorResponse	"Failed to load user"
//	@Router			/api/v1/admin/users/{id} [get]
func (h *AdminHandler) AdminGetUser(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAdminUsers(actor), authzErrorMessages{
		forbidden:       "admin/support user access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "user.admin.read", "user", c.Param("id"), nil)
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if !uuidRE.MatchString(id) {
		err := fmt.Errorf("invalid user id %q", id)
		auditFailure(c, h.auditor, "user.admin.read", "user", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid user id", err)
		return
	}
	repo := h.adminUsers()
	if repo == nil {
		err := errors.New("admin user repository is not configured")
		auditFailure(c, h.auditor, "user.admin.read", "user", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load user", err)
		return
	}
	user, err := repo.FindAdminUserByID(c.Request.Context(), id)
	if err != nil {
		auditFailure(c, h.auditor, "user.admin.read", "user", id, err, nil)
		respondRepo(c, err, "user not found", "", "failed to load user")
		return
	}
	auditSuccess(c, h.auditor, "user.admin.read", "user", id, map[string]any{
		"role": user.Role, "status": user.Status,
	})
	c.JSON(http.StatusOK, AdminUserResponse{User: adminUserView(user)})
}

// AdminUpdateUserStatus godoc
//
//	@Summary		Change a user's account status
//	@Description	Admin-only (users:write) status update (active, suspended, deleted). Requires explicit operator reason and Idempotency-Key; optional expected_version guards optimistic concurrency. Audited.
//	@Tags			admin-users
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id				path		string					true	"User ID (UUID)"
//	@Param			Idempotency-Key	header		string					false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminUserStatusRequest	true	"New status and operator reason"
//	@Success		200				{object}	AdminUserResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin user write access required"
//	@Failure		404				{object}	ErrorResponse	"User not found"
//	@Failure		409				{object}	ErrorResponse	"Stale version conflict"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to update user status"
//	@Router			/api/v1/admin/users/{id}/status [patch]
func (h *AdminHandler) AdminUpdateUserStatus(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanManageAdminUsers(actor), authzErrorMessages{
		forbidden:       "admin user write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "user.admin.status.update", "user", c.Param("id"), nil)
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if !uuidRE.MatchString(id) {
		err := fmt.Errorf("invalid user id %q", id)
		auditFailure(c, h.auditor, "user.admin.status.update", "user", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid user id", err)
		return
	}
	var req adminUserStatusRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-users-status]") {
		auditFailure(c, h.auditor, "user.admin.status.update", "user", id, errors.New("malformed request body"), nil)
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "user.admin.status.update", "user", id,
			errors.New("missing operator reason or idempotency key"), nil)
		return
	}
	status := strings.TrimSpace(req.Status)
	if !isValidAdminUserStatus(status) {
		err := fmt.Errorf("invalid user status %q", status)
		auditFailure(c, h.auditor, "user.admin.status.update", "user", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid status", err)
		return
	}
	if id == actor.UserID && status != "active" {
		err := errors.New("admin cannot suspend/delete their own account")
		auditFailure(c, h.auditor, "user.admin.status.update", "user", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "You cannot change your own account status", err)
		return
	}
	repo := h.adminUsers()
	if repo == nil {
		err := errors.New("admin user repository is not configured")
		auditFailure(c, h.auditor, "user.admin.status.update", "user", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update user status", err)
		return
	}
	current, err := repo.FindAdminUserByID(c.Request.Context(), id)
	if err != nil {
		auditFailure(c, h.auditor, "user.admin.status.update", "user", id, err, nil)
		respondRepo(c, err, "user not found", "", "failed to update user status")
		return
	}
	updated, err := repo.UpdateAdminUserStatus(c.Request.Context(), id, status, req.ExpectedVersion)
	if err != nil {
		auditFailure(c, h.auditor, "user.admin.status.update", "user", id, err, map[string]any{
			"from_status": current.Status, "to_status": status, "reason": req.Reason,
		})
		writeAdminError(c, err, "user not found", "user was modified concurrently", "failed to update user status")
		return
	}
	auditSuccess(c, h.auditor, "user.admin.status.update", "user", id, map[string]any{
		"from_status": current.Status, "to_status": updated.Status, "reason": req.Reason,
	})
	c.JSON(http.StatusOK, AdminUserResponse{User: adminUserView(updated)})
}

// AdminUpdateUserVerification godoc
//
//	@Summary		Update a user's email/phone verification flags
//	@Description	Admin-only (users:write) verification support. Requires at least one flag, explicit operator reason and Idempotency-Key; optional expected_version guards optimistic concurrency. Audited.
//	@Tags			admin-users
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id				path		string							true	"User ID (UUID)"
//	@Param			Idempotency-Key	header		string							false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminUserVerificationRequest	true	"Verification flags and operator reason"
//	@Success		200				{object}	AdminUserResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin user write access required"
//	@Failure		404				{object}	ErrorResponse	"User not found"
//	@Failure		409				{object}	ErrorResponse	"Stale version conflict"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to update user verification"
//	@Router			/api/v1/admin/users/{id}/verification [patch]
func (h *AdminHandler) AdminUpdateUserVerification(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanManageAdminUsers(actor), authzErrorMessages{
		forbidden:       "admin user write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "user.admin.verification.update", "user", c.Param("id"), nil)
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if !uuidRE.MatchString(id) {
		err := fmt.Errorf("invalid user id %q", id)
		auditFailure(c, h.auditor, "user.admin.verification.update", "user", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid user id", err)
		return
	}
	var req adminUserVerificationRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-users-verification]") {
		auditFailure(c, h.auditor, "user.admin.verification.update", "user", id, errors.New("malformed request body"), nil)
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "user.admin.verification.update", "user", id,
			errors.New("missing operator reason or idempotency key"), nil)
		return
	}
	if req.EmailVerified == nil && req.PhoneVerified == nil {
		err := errors.New("email_verified or phone_verified is required")
		auditFailure(c, h.auditor, "user.admin.verification.update", "user", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "email_verified or phone_verified is required", err)
		return
	}
	repo := h.adminUsers()
	if repo == nil {
		err := errors.New("admin user repository is not configured")
		auditFailure(c, h.auditor, "user.admin.verification.update", "user", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update user verification", err)
		return
	}
	current, err := repo.FindAdminUserByID(c.Request.Context(), id)
	if err != nil {
		auditFailure(c, h.auditor, "user.admin.verification.update", "user", id, err, nil)
		respondRepo(c, err, "user not found", "", "failed to update user verification")
		return
	}
	updated, err := repo.UpdateAdminUserVerification(c.Request.Context(), id, req.EmailVerified, req.PhoneVerified, req.ExpectedVersion)
	if err != nil {
		auditFailure(c, h.auditor, "user.admin.verification.update", "user", id, err, map[string]any{"reason": req.Reason})
		writeAdminError(c, err, "user not found", "user was modified concurrently", "failed to update user verification")
		return
	}
	auditSuccess(c, h.auditor, "user.admin.verification.update", "user", id, map[string]any{
		"email_verified_before": current.EmailVerified, "email_verified_after": updated.EmailVerified,
		"phone_verified_before": current.PhoneVerified, "phone_verified_after": updated.PhoneVerified,
		"reason": req.Reason,
	})
	c.JSON(http.StatusOK, AdminUserResponse{User: adminUserView(updated)})
}
