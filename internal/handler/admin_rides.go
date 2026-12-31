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
	"ride-hailing-api/internal/service"
)

// AdminRideListItem is the stable, PII-minimized admin ride projection. It
// carries only operational ride fields and opaque rider/driver ids; contact
// details and payment-method/provider internals are never included.
type AdminRideListItem struct {
	ID                      string     `json:"id"`
	Status                  string     `json:"status"`
	PaymentStatus           string     `json:"payment_status"`
	PaymentMethodType       string     `json:"payment_method_type" enums:"cash,card,wallet"`
	RiderID                 string     `json:"rider_id"`
	DriverID                *string    `json:"driver_id"`
	RegionID                *string    `json:"region_id"`
	VehicleType             string     `json:"vehicle_type"`
	PickupAddress           string     `json:"pickup_address"`
	DropoffAddress          string     `json:"dropoff_address"`
	TotalFare               float64    `json:"total_fare"`
	Currency                *string    `json:"currency"`
	CancellationFeeCents    int64      `json:"cancellation_fee_cents"`
	CancellationReasonCode  string     `json:"cancellation_reason_code,omitempty"`
	CancellationReasonLabel string     `json:"cancellation_reason_label,omitempty"`
	RequestedAt             *time.Time `json:"requested_at"`
	AcceptedAt              *time.Time `json:"accepted_at"`
	DriverArrivedAt         *time.Time `json:"driver_arrived_at"`
	StartedAt               *time.Time `json:"started_at"`
	CompletedAt             *time.Time `json:"completed_at"`
	CancelledAt             *time.Time `json:"cancelled_at"`
	CreatedAt               time.Time  `json:"created_at"`
	UpdatedAt               time.Time  `json:"updated_at"`
	Version                 int64      `json:"version"`
}

// AdminPartySummary is the safe rider/driver summary shown to support/admin:
// name and operational status only, never email/phone/payment data.
type AdminPartySummary struct {
	UserID           string `json:"user_id"`
	Role             string `json:"role"`
	FirstName        string `json:"first_name"`
	LastName         string `json:"last_name"`
	Status           string `json:"status"`
	OnboardingStatus string `json:"onboarding_status,omitempty"`
	RatingSummary    string `json:"rating_summary,omitempty"`
}

type AdminRideListResponse struct {
	Rides      []AdminRideListItem `json:"rides"`
	NextCursor string              `json:"next_cursor,omitempty"`
}

// AdminRideStop is the coordinate-free admin stop projection: itinerary
// ordering/kind/address/progress only — never raw or snapped coordinates.
type AdminRideStop struct {
	ID        string     `json:"id"`
	RideID    string     `json:"ride_id"`
	Sequence  int        `json:"sequence"`
	Kind      string     `json:"kind"`
	Address   string     `json:"address"`
	Status    string     `json:"status" enums:"pending,passed"`
	PassedAt  *time.Time `json:"passed_at"`
	CreatedAt time.Time  `json:"created_at"`
	UpdatedAt time.Time  `json:"updated_at"`
}

type AdminRideDetailResponse struct {
	Ride   AdminRideListItem  `json:"ride"`
	Stops  []AdminRideStop    `json:"stops"`
	Rider  *AdminPartySummary `json:"rider,omitempty"`
	Driver *AdminPartySummary `json:"driver,omitempty"`
}

type AdminRideResponse struct {
	Ride AdminRideListItem `json:"ride"`
}

func adminRideListItem(ride model.Ride) AdminRideListItem {
	currency := ride.FareCurrency
	return AdminRideListItem{
		ID:                      ride.ID,
		Status:                  ride.Status,
		PaymentStatus:           ride.PaymentStatus,
		PaymentMethodType:       ride.PaymentMethodType,
		RiderID:                 ride.RiderID,
		DriverID:                ride.DriverID,
		RegionID:                ride.FareRegionID,
		VehicleType:             ride.VehicleType,
		PickupAddress:           ride.PickupAddress,
		DropoffAddress:          ride.DropoffAddress,
		TotalFare:               ride.TotalFare,
		Currency:                currency,
		CancellationFeeCents:    ride.CancellationFeeCents,
		CancellationReasonCode:  ride.CancellationReasonCode,
		CancellationReasonLabel: ride.CancellationReasonLabel,
		RequestedAt:             ride.RequestedAt,
		AcceptedAt:              ride.AcceptedAt,
		DriverArrivedAt:         ride.DriverArrivedAt,
		StartedAt:               ride.StartedAt,
		CompletedAt:             ride.CompletedAt,
		CancelledAt:             ride.CancelledAt,
		CreatedAt:               ride.CreatedAt,
		UpdatedAt:               ride.UpdatedAt,
		Version:                 ride.Version,
	}
}

func isValidAdminRideStatus(status string) bool {
	switch status {
	case "pending", "accepted", "driver_arrived", "in_progress", "completed", "cancelled", "no_driver_available":
		return true
	}
	return false
}

type adminRideCancelRequest struct {
	ReasonCode     string `json:"reason_code"`
	Note           string `json:"note"`
	Reason         string `json:"reason"`
	IdempotencyKey string `json:"idempotency_key"`
}

type adminRideStatusRequest struct {
	Status         string `json:"status"`
	Reason         string `json:"reason"`
	IdempotencyKey string `json:"idempotency_key"`
}

// AdminListRides godoc
//
//	@Summary		List rides for admin/support operations
//	@Description	Scoped admin/support read (rides:read or rides:write) with bounded filters and cursor pagination newest-first. Returns PII-minimized ride summaries only (no rider/driver contact details or payment/provider internals). The read itself is audited.
//	@Tags			admin-rides
//	@Produce		json
//	@Security		BearerAuth
//	@Param			status		query		string	false	"Filter by ride status"
//	@Param			region_id	query		string	false	"Filter by fare region"
//	@Param			rider_id	query		string	false	"Filter by rider id (UUID)"
//	@Param			driver_id	query		string	false	"Filter by driver id (UUID)"
//	@Param			from		query		string	false	"Created-at lower bound (inclusive, RFC3339)"	format(date-time)
//	@Param			to			query		string	false	"Created-at upper bound (exclusive, RFC3339)"	format(date-time)
//	@Param			cursor		query		string	false	"Opaque keyset cursor from next_cursor"
//	@Param			limit		query		int		false	"Page size (default 50, max 200)"	default(50)
//	@Success		200			{object}	AdminRideListResponse
//	@Failure		401			{object}	ErrorResponse	"Authentication required"
//	@Failure		403			{object}	ErrorResponse	"Admin/support ride access required"
//	@Failure		422			{object}	ErrorResponse	"Validation error"
//	@Failure		500			{object}	ErrorResponse	"Failed to load rides"
//	@Router			/api/v1/admin/rides [get]
func (h *AdminHandler) AdminListRides(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAdminRides(actor), authzErrorMessages{
		forbidden:       "admin/support ride access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "ride.admin.list", "ride", "list", nil)
		return
	}
	lister, ok := h.rideRepo.(repository.AdminRideLister)
	if !ok || lister == nil {
		err := errors.New("admin ride listing is not configured")
		auditFailure(c, h.auditor, "ride.admin.list", "ride", "list", err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load rides", err)
		return
	}
	var filter repository.AdminRideFilter
	filter.Status = strings.TrimSpace(c.Query("status"))
	if filter.Status != "" && !isValidAdminRideStatus(filter.Status) {
		err := fmt.Errorf("invalid status %q", filter.Status)
		auditFailure(c, h.auditor, "ride.admin.list", "ride", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid status", err)
		return
	}
	filter.RegionID = strings.TrimSpace(c.Query("region_id"))
	filter.RiderID = strings.TrimSpace(c.Query("rider_id"))
	filter.DriverID = strings.TrimSpace(c.Query("driver_id"))
	for name, id := range map[string]string{"rider_id": filter.RiderID, "driver_id": filter.DriverID} {
		if id != "" && !uuidRE.MatchString(id) {
			err := fmt.Errorf("invalid %s %q", name, id)
			auditFailure(c, h.auditor, "ride.admin.list", "ride", "list", err, nil)
			fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid "+strings.ReplaceAll(name, "_", " "), err)
			return
		}
	}
	from, err := parseAdminTimeQuery(c.Query("from"), "from")
	if err != nil {
		auditFailure(c, h.auditor, "ride.admin.list", "ride", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	to, err := parseAdminTimeQuery(c.Query("to"), "to")
	if err != nil {
		auditFailure(c, h.auditor, "ride.admin.list", "ride", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	if !from.IsZero() && !to.IsZero() && !to.After(from) {
		verr := errors.New("to must be after from")
		auditFailure(c, h.auditor, "ride.admin.list", "ride", "list", verr, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "to must be after from", verr)
		return
	}
	filter.From, filter.To = from, to
	limit, err := parseAdminLimit(c)
	if err != nil {
		auditFailure(c, h.auditor, "ride.admin.list", "ride", "list", err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", err.Error(), err)
		return
	}
	filter.Limit = limit
	filter.Cursor = strings.TrimSpace(c.Query("cursor"))
	page, err := lister.ListRidesForAdmin(c.Request.Context(), filter)
	if err != nil {
		auditFailure(c, h.auditor, "ride.admin.list", "ride", "list", err, map[string]any{
			"status": filter.Status, "limit": filter.Limit,
		})
		writeAdminError(c, err, "ride not found", "", "failed to load rides")
		return
	}
	items := make([]AdminRideListItem, 0, len(page.Rides))
	for i := range page.Rides {
		items = append(items, adminRideListItem(page.Rides[i]))
	}
	auditSuccess(c, h.auditor, "ride.admin.list", "ride", "list", map[string]any{
		"status":       filter.Status,
		"region_id":    filter.RegionID,
		"limit":        filter.Limit,
		"has_cursor":   filter.Cursor != "",
		"result_count": len(items),
	})
	c.JSON(http.StatusOK, AdminRideListResponse{Rides: items, NextCursor: page.NextCursor})
}

// AdminGetRide godoc
//
//	@Summary		Inspect a ride for admin/support operations
//	@Description	Scoped admin/support read returning the PII-minimized ride, itinerary stops and safe rider/driver name/status summaries. Unknown ids are 404. The read is audited.
//	@Tags			admin-rides
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id	path		string	true	"Ride ID (UUID)"
//	@Success		200	{object}	AdminRideDetailResponse
//	@Failure		401	{object}	ErrorResponse	"Authentication required"
//	@Failure		403	{object}	ErrorResponse	"Admin/support ride access required"
//	@Failure		404	{object}	ErrorResponse	"Ride not found"
//	@Failure		422	{object}	ErrorResponse	"Invalid ride id"
//	@Failure		500	{object}	ErrorResponse	"Failed to load ride"
//	@Router			/api/v1/admin/rides/{id} [get]
func (h *AdminHandler) AdminGetRide(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanReadAdminRides(actor), authzErrorMessages{
		forbidden:       "admin/support ride access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "ride.admin.read", "ride", c.Param("id"), nil)
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if !uuidRE.MatchString(id) {
		err := fmt.Errorf("invalid ride id %q", id)
		auditFailure(c, h.auditor, "ride.admin.read", "ride", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id", err)
		return
	}
	if h.rideRepo == nil {
		err := errors.New("ride repository is not configured")
		auditFailure(c, h.auditor, "ride.admin.read", "ride", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride", err)
		return
	}
	ride, err := h.rideRepo.FindByID(id)
	if err != nil {
		auditFailure(c, h.auditor, "ride.admin.read", "ride", id, err, nil)
		respondRepo(c, err, "ride not found", "", "failed to load ride")
		return
	}
	stops, err := h.rideRepo.FindStopsByRideID(id)
	if err != nil {
		auditFailure(c, h.auditor, "ride.admin.read", "ride", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride", err)
		return
	}
	// Admin rides stay coordinate-free: no raw or snapped coordinates on the
	// itinerary projection.
	adminStops := make([]AdminRideStop, 0, len(stops))
	for _, stop := range stops {
		adminStops = append(adminStops, AdminRideStop{
			ID: stop.ID, RideID: stop.RideID, Sequence: stop.Sequence, Kind: stop.Kind,
			Address: stop.Address, Status: stop.Status, PassedAt: stop.PassedAt,
			CreatedAt: stop.CreatedAt, UpdatedAt: stop.UpdatedAt,
		})
	}
	detail := AdminRideDetailResponse{Ride: adminRideListItem(*ride), Stops: adminStops}
	if h.userRepo != nil {
		if rider, rerr := h.userRepo.FindRiderByID(ride.RiderID); rerr == nil && rider != nil {
			detail.Rider = &AdminPartySummary{
				UserID: rider.UserID, Role: "rider",
				FirstName: rider.FirstName, LastName: rider.LastName, Status: rider.Status,
			}
		} else if rerr != nil && !errors.Is(rerr, repository.ErrNotFound) {
			auditFailure(c, h.auditor, "ride.admin.read", "ride", id, rerr, nil)
			fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride", rerr)
			return
		}
		if ride.DriverID != nil && *ride.DriverID != "" {
			if driver, derr := h.userRepo.FindDriverByID(*ride.DriverID); derr == nil && driver != nil {
				detail.Driver = &AdminPartySummary{
					UserID: driver.UserID, Role: "driver",
					FirstName: driver.FirstName, LastName: driver.LastName, Status: driver.Status,
					OnboardingStatus: driver.OnboardingStatus, RatingSummary: driver.RatingSummary,
				}
			} else if derr != nil && !errors.Is(derr, repository.ErrNotFound) {
				auditFailure(c, h.auditor, "ride.admin.read", "ride", id, derr, nil)
				fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load ride", derr)
				return
			}
		}
	}
	auditSuccess(c, h.auditor, "ride.admin.read", "ride", id, map[string]any{
		"status":     ride.Status,
		"stop_count": len(detail.Stops),
	})
	c.JSON(http.StatusOK, detail)
}

// AdminCancelRide godoc
//
//	@Summary		Cancel a ride as an audited admin intervention
//	@Description	Admin-only (rides:write) cancellation backed by the same atomic cancellation reason/fee/payment/outbox path as public cancel. Requires an explicit operator reason and Idempotency-Key (header or body). The route is audited before/after the mutation.
//	@Tags			admin-rides
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id				path		string					true	"Ride ID (UUID)"
//	@Param			Idempotency-Key	header		string					false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminRideCancelRequest	true	"Operator reason and optional catalog reason code/note"
//	@Success		200				{object}	AdminRideResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin ride write access required"
//	@Failure		404				{object}	ErrorResponse	"Ride not found"
//	@Failure		409				{object}	ErrorResponse	"Ride can no longer be cancelled"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to cancel ride"
//	@Router			/api/v1/admin/rides/{id}/cancel [post]
func (h *AdminHandler) AdminCancelRide(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanManageAdminRides(actor), authzErrorMessages{
		forbidden:       "admin ride write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "ride.admin.cancel", "ride", c.Param("id"), nil)
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if !uuidRE.MatchString(id) {
		err := fmt.Errorf("invalid ride id %q", id)
		auditFailure(c, h.auditor, "ride.admin.cancel", "ride", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id", err)
		return
	}
	var req adminRideCancelRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-rides-cancel]") {
		auditFailure(c, h.auditor, "ride.admin.cancel", "ride", id, errors.New("malformed request body"), nil)
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "ride.admin.cancel", "ride", id,
			errors.New("missing operator reason or idempotency key"), nil)
		return
	}
	if h.rideService == nil {
		err := errors.New("ride service is not configured")
		auditFailure(c, h.auditor, "ride.admin.cancel", "ride", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to cancel ride", err)
		return
	}
	note := strings.TrimSpace(req.Note)
	if note == "" {
		note = strings.TrimSpace(req.Reason)
	}
	ride, err := h.rideService.AdminCancelRide(c.Request.Context(), id, req.ReasonCode, note)
	if err != nil {
		auditFailure(c, h.auditor, "ride.admin.cancel", "ride", id, err, map[string]any{
			"reason": req.Reason, "reason_code": strings.TrimSpace(req.ReasonCode),
		})
		switch {
		case errors.Is(err, repository.ErrNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
		case errors.Is(err, service.ErrCannotCancel), errors.Is(err, repository.ErrConflict):
			fail(c, http.StatusConflict, "CONFLICT", "ride can no longer be cancelled", err)
		default:
			writeAdminError(c, err, "ride not found", "ride can no longer be cancelled", "failed to cancel ride")
		}
		return
	}
	auditSuccess(c, h.auditor, "ride.admin.cancel", "ride", id, map[string]any{
		"status":      ride.Status,
		"reason":      req.Reason,
		"reason_code": ride.CancellationReasonCode,
	})
	c.JSON(http.StatusOK, AdminRideResponse{Ride: adminRideListItem(*ride)})
}

// AdminAdvanceRideStatus godoc
//
//	@Summary		Advance a ride's state as an audited admin intervention
//	@Description	Admin-only (rides:write) explicit state-machine transition using the same CAS/outbox/completion path as driver status updates with actor system. Rejects cancellation (use the cancel endpoint) and invalid edges with 409. Requires operator reason and Idempotency-Key; audited.
//	@Tags			admin-rides
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			id				path		string					true	"Ride ID (UUID)"
//	@Param			Idempotency-Key	header		string					false	"Idempotency key (or body idempotency_key)"
//	@Param			body			body		adminRideStatusRequest	true	"Target status and operator reason"
//	@Success		200				{object}	AdminRideResponse
//	@Failure		400				{object}	ErrorResponse	"Malformed request body"
//	@Failure		401				{object}	ErrorResponse	"Authentication required"
//	@Failure		403				{object}	ErrorResponse	"Admin ride write access required"
//	@Failure		404				{object}	ErrorResponse	"Ride not found"
//	@Failure		409				{object}	ErrorResponse	"Invalid or conflicting state transition"
//	@Failure		422				{object}	ErrorResponse	"Validation error"
//	@Failure		500				{object}	ErrorResponse	"Failed to update ride status"
//	@Router			/api/v1/admin/rides/{id}/status [post]
func (h *AdminHandler) AdminAdvanceRideStatus(c *gin.Context) {
	actor := actorFromContext(c)
	if failAuthz(c, authz.CanManageAdminRides(actor), authzErrorMessages{
		forbidden:       "admin ride write access required",
		unauthenticated: "authentication required",
	}, nil) {
		auditDenied(c, h.auditor, "ride.admin.status.update", "ride", c.Param("id"), nil)
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if !uuidRE.MatchString(id) {
		err := fmt.Errorf("invalid ride id %q", id)
		auditFailure(c, h.auditor, "ride.admin.status.update", "ride", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid ride id", err)
		return
	}
	var req adminRideStatusRequest
	if !bindStrictJSON(c, &req, adminMutationBodyBytes, "[admin-rides-status]") {
		auditFailure(c, h.auditor, "ride.admin.status.update", "ride", id, errors.New("malformed request body"), nil)
		return
	}
	if _, ok := requireAdminMutationContext(c, req.Reason, req.IdempotencyKey); !ok {
		auditFailure(c, h.auditor, "ride.admin.status.update", "ride", id,
			errors.New("missing operator reason or idempotency key"), nil)
		return
	}
	status := strings.TrimSpace(req.Status)
	if !isValidAdminRideStatus(status) || status == "pending" {
		err := fmt.Errorf("invalid target status %q", status)
		auditFailure(c, h.auditor, "ride.admin.status.update", "ride", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid status", err)
		return
	}
	if status == "cancelled" {
		err := errors.New("use the admin cancel endpoint for cancellation")
		auditFailure(c, h.auditor, "ride.admin.status.update", "ride", id, err, nil)
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Use the cancel endpoint to cancel a ride", err)
		return
	}
	if h.rideService == nil {
		err := errors.New("ride service is not configured")
		auditFailure(c, h.auditor, "ride.admin.status.update", "ride", id, err, nil)
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to update ride status", err)
		return
	}
	ride, err := h.rideService.AdvanceStatus(id, status, "system", actor.UserID)
	if err != nil {
		auditFailure(c, h.auditor, "ride.admin.status.update", "ride", id, err, map[string]any{
			"to_status": status, "reason": req.Reason,
		})
		switch {
		case errors.Is(err, repository.ErrNotFound):
			fail(c, http.StatusNotFound, "NOT_FOUND", "ride not found", err)
		case errors.Is(err, service.ErrInvalidTransition), errors.Is(err, service.ErrTransitionConflict),
			errors.Is(err, repository.ErrConflict):
			fail(c, http.StatusConflict, "CONFLICT", "invalid or conflicting ride status transition", err)
		default:
			writeAdminError(c, err, "ride not found", "invalid or conflicting ride status transition", "failed to update ride status")
		}
		return
	}
	auditSuccess(c, h.auditor, "ride.admin.status.update", "ride", id, map[string]any{
		"from_status": "", "to_status": ride.Status, "reason": req.Reason,
	})
	c.JSON(http.StatusOK, AdminRideResponse{Ride: adminRideListItem(*ride)})
}
