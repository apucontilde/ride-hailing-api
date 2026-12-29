package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

const (
	maxDriverVehicleBodyBytes = 64 * 1024
	maxDriverVehicleTextRunes = 64
	minDriverVehicleYear      = 1980
)

var allowedDriverVehicleTypes = map[string]bool{
	"sedan":      true,
	"suv":        true,
	"hatchback":  true,
	"van":        true,
	"premium":    true,
	"motorcycle": true,
	"bicycle":    true,
}

// PutDriverVehicleRequest is the strict body for
// PUT /api/v1/driver/me/vehicle. Only mutable vehicle details plus optional
// expected_version are accepted; server-owned fields (id, driver_id,
// is_active, version, timestamps) are rejected as unknown fields.
type PutDriverVehicleRequest struct {
	Make            string `json:"make" example:"Toyota"`
	Model           string `json:"model" example:"Camry"`
	Color           string `json:"color" example:"Blanco"`
	Year            int    `json:"year" example:"2020"`
	PlateNumber     string `json:"plate_number" example:"BCC123"`
	VehicleType     string `json:"vehicle_type" example:"sedan" enums:"sedan,suv,hatchback,van,premium,motorcycle,bicycle"`
	ExpectedVersion *int64 `json:"expected_version,omitempty" example:"1"`
}

// DriverVehicleHandler serves the authenticated driver's own active vehicle
// (api_plans/[vehicles]_driver_vehicle_details.md). Identity always comes from
// the verified JWT actor, never from the request body or path.
type DriverVehicleHandler struct {
	userRepo    repository.UserRepository
	vehicleRepo repository.DriverVehicleRepository
}

func NewDriverVehicleHandler(userRepo repository.UserRepository, vehicleRepo repository.DriverVehicleRepository) *DriverVehicleHandler {
	return &DriverVehicleHandler{userRepo: userRepo, vehicleRepo: vehicleRepo}
}

// GetVehicle godoc
//
//	@Summary		Get the driver's active vehicle
//	@Description	Returns the authenticated driver's active vehicle, including its optimistic-concurrency version. Returns {"vehicle":null} with 200 when the driver has not saved a vehicle yet (never 404 for an unset optional sub-resource). Only the authenticated driver can read their own vehicle.
//	@Tags			driver
//	@Produce		json
//	@Security		BearerAuth
//	@Success		200	{object}	DriverVehicleResponse
//	@Header			200	{string}	X-Entity-Version	"Current optimistic-concurrency version when a vehicle exists"
//	@Failure		401	{object}	ErrorResponse		"Authentication required"
//	@Failure		403	{object}	ErrorResponse		"Driver access required"
//	@Failure		404	{object}	ErrorResponse		"Driver profile not found"
//	@Failure		500	{object}	ErrorResponse		"Failed to load vehicle"
//	@Router			/api/v1/driver/me/vehicle [get]
func (h *DriverVehicleHandler) GetVehicle(c *gin.Context) {
	if h.vehicleRepo == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to load vehicle",
			errors.New("driver vehicle repository is not configured"))
		return
	}
	actor, ok := requireSelfUser(c)
	if !ok {
		return
	}
	if _, err := h.userRepo.FindDriverByID(actor.UserID); err != nil {
		respondRepo(c, err, "driver not found", "", "failed to load driver")
		return
	}
	vehicle, err := h.vehicleRepo.FindActiveByDriverID(actor.UserID)
	if err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			c.JSON(http.StatusOK, DriverVehicleResponse{Vehicle: nil})
			return
		}
		respondRepo(c, err, "", "", "failed to load vehicle")
		return
	}
	setEntityVersionHeader(c, vehicle.Version)
	c.JSON(http.StatusOK, DriverVehicleResponse{Vehicle: vehicle})
}

// PutVehicle godoc
//
//	@Summary		Save the driver's active vehicle
//	@Description	Updates the authenticated driver's active vehicle or creates the first one. The body is strict JSON: unknown or server-owned fields (id, driver_id, is_active, version, timestamps) are rejected with 422. make, model, color and plate_number are trimmed, must be non-empty, at most 64 runes and free of control characters; year is 1980 through the current UTC year + 1; vehicle_type is one of sedan, suv, hatchback, van, premium, motorcycle, bicycle. expected_version is optional (body field or X-Expected-Version / If-Match header): on an existing active vehicle a stale version returns 409 with the public message "vehicle details were modified; refresh and retry"; on first create any supplied expected_version is ignored and the row is inserted at version 1. No Idempotency-Key is required.
//	@Tags			driver
//	@Accept			json
//	@Produce		json
//	@Security		BearerAuth
//	@Param			body				body		PutDriverVehicleRequest	true	"Vehicle details to save"
//	@Param			X-Expected-Version	header		string					false	"Optimistic-concurrency version; alternative to expected_version in the body"
//	@Param			If-Match			header		string					false	"Optimistic-concurrency version (weak/version= forms accepted); alternative to expected_version"
//	@Param			expected_version	query		string					false	"Optimistic-concurrency version; alternative to expected_version in the body/header"
//	@Success		200					{object}	DriverVehicleResponse
//	@Header			200					{string}	X-Entity-Version	"Current optimistic-concurrency version after the save"
//	@Failure		400					{object}	ErrorResponse		"Malformed request body"
//	@Failure		401					{object}	ErrorResponse		"Authentication required"
//	@Failure		403					{object}	ErrorResponse		"Driver access required"
//	@Failure		404					{object}	ErrorResponse		"Driver profile not found"
//	@Failure		409					{object}	ErrorResponse		"Vehicle details were modified (stale version)"
//	@Failure		422					{object}	ErrorResponse		"Validation error"
//	@Failure		500					{object}	ErrorResponse		"Failed to save vehicle"
//	@Router			/api/v1/driver/me/vehicle [put]
func (h *DriverVehicleHandler) PutVehicle(c *gin.Context) {
	if h.vehicleRepo == nil {
		fail(c, http.StatusInternalServerError, "INTERNAL", "failed to save vehicle",
			errors.New("driver vehicle repository is not configured"))
		return
	}
	actor, ok := requireSelfUser(c)
	if !ok {
		return
	}
	var req PutDriverVehicleRequest
	if !bindStrictJSON(c, &req, maxDriverVehicleBodyBytes, "[driver-vehicle]") {
		return
	}
	vehicle, msg, cause := validatePutDriverVehicleRequest(&req)
	if cause != nil {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", msg, cause)
		return
	}
	expectedVersion, ok := parseExpectedVersion(c, req.ExpectedVersion)
	if !ok {
		return
	}
	if _, err := h.userRepo.FindDriverByID(actor.UserID); err != nil {
		respondRepo(c, err, "driver not found", "", "failed to load driver")
		return
	}
	updated, err := h.vehicleRepo.UpsertActive(actor.UserID, vehicle, expectedVersion)
	if err != nil {
		respondRepo(c, err,
			"driver not found",
			"vehicle details were modified; refresh and retry",
			"failed to save vehicle")
		return
	}
	setEntityVersionHeader(c, updated.Version)
	c.JSON(http.StatusOK, DriverVehicleResponse{Vehicle: updated})
}

func validatePutDriverVehicleRequest(req *PutDriverVehicleRequest) (model.DriverVehicle, string, error) {
	var vehicle model.DriverVehicle
	var cause error

	var msg string
	if vehicle.Make, msg, cause = validateVehicleText("make", "Make", req.Make); cause != nil {
		return vehicle, msg, cause
	}
	if vehicle.Model, msg, cause = validateVehicleText("model", "Model", req.Model); cause != nil {
		return vehicle, msg, cause
	}
	if vehicle.Color, msg, cause = validateVehicleText("color", "Color", req.Color); cause != nil {
		return vehicle, msg, cause
	}
	if vehicle.PlateNumber, msg, cause = validateVehicleText("plate_number", "Plate number", req.PlateNumber); cause != nil {
		return vehicle, msg, cause
	}

	maxYear := time.Now().UTC().Year() + 1
	if req.Year < minDriverVehicleYear || req.Year > maxYear {
		return vehicle, "Invalid year", fmt.Errorf("[driver-vehicle] year %d out of range %d..%d",
			req.Year, minDriverVehicleYear, maxYear)
	}
	if !allowedDriverVehicleTypes[req.VehicleType] {
		return vehicle, "Invalid vehicle type", fmt.Errorf("[driver-vehicle] invalid vehicle_type=%q", req.VehicleType)
	}

	vehicle.Year = req.Year
	vehicle.VehicleType = req.VehicleType
	vehicle.IsActive = true
	return vehicle, "", nil
}

// validateVehicleText rejects control characters on the raw value, trims
// surrounding whitespace, and enforces non-empty plus the 64-rune cap. It
// returns the trimmed value, the public validation message on failure, and the
// server-side cause (never rendered publicly).
func validateVehicleText(field, label, raw string) (string, string, error) {
	if strings.IndexFunc(raw, unicode.IsControl) >= 0 {
		return "", "Invalid " + label, fmt.Errorf("[driver-vehicle] %s contains control characters", field)
	}
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", label + " is required", fmt.Errorf("[driver-vehicle] %s is empty", field)
	}
	if count := utf8.RuneCountInString(trimmed); count > maxDriverVehicleTextRunes {
		return "", "Invalid " + label, fmt.Errorf("[driver-vehicle] %s exceeds %d runes (%d)",
			field, maxDriverVehicleTextRunes, count)
	}
	return trimmed, "", nil
}
