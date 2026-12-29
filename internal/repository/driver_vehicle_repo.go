package repository

import (
	"database/sql"
	"errors"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

// DriverVehicleRepository persists the authenticated driver's single active
// vehicle row (api_plans/[vehicles]_driver_vehicle_details.md). Every query is
// scoped by the driver id from the verified actor; there is no cross-driver
// lookup.
type DriverVehicleRepository interface {
	// FindActiveByDriverID returns the driver's active vehicle or a typed
	// repository.ErrNotFound when the driver has no active row yet.
	FindActiveByDriverID(driverID string) (*model.DriverVehicle, error)
	// UpsertActive atomically updates the driver's active vehicle or inserts
	// the first one. Existing rows are guarded by expectedVersion when supplied
	// (otherwise the freshly loaded row version) and a lost race returns a
	// stale-version conflict. First create always inserts version 1 and ignores
	// any supplied expectedVersion.
	UpsertActive(driverID string, input model.DriverVehicle, expectedVersion *int64) (*model.DriverVehicle, error)
}

var _ DriverVehicleRepository = (*DriverVehicleRepo)(nil)

type DriverVehicleRepo struct {
	db *sqlx.DB
}

func NewDriverVehicleRepo(db *sqlx.DB) *DriverVehicleRepo {
	return &DriverVehicleRepo{db: db}
}

const driverVehicleColumns = `id, driver_id, make, model, color, year, plate_number, vehicle_type, is_active, created_at, updated_at, version`

func (r *DriverVehicleRepo) FindActiveByDriverID(driverID string) (*model.DriverVehicle, error) {
	v := &model.DriverVehicle{}
	err := r.db.Get(v, `
		SELECT `+driverVehicleColumns+`
		FROM driver_vehicles
		WHERE driver_id = $1 AND is_active = TRUE
		ORDER BY created_at DESC, id DESC
		LIMIT 1`, driverID)
	if err != nil {
		return nil, wrapDB("load active driver vehicle", err)
	}
	return v, nil
}

func (r *DriverVehicleRepo) UpsertActive(driverID string, input model.DriverVehicle, expectedVersion *int64) (*model.DriverVehicle, error) {
	tx, err := r.db.Beginx()
	if err != nil {
		return nil, wrapDB("begin driver vehicle upsert", err)
	}
	defer func() { _ = tx.Rollback() }()

	// Lock the driver profile row FOR UPDATE to serialize concurrent writes
	// for one driver and prevent duplicate first-insert races. A missing driver
	// profile surfaces as ErrNotFound (404 at the handler).
	var lockedDriverID string
	if lockErr := tx.Get(&lockedDriverID, `SELECT user_id FROM drivers WHERE user_id = $1 FOR UPDATE`, driverID); lockErr != nil {
		return nil, wrapDB("lock driver for vehicle upsert", lockErr)
	}

	existing := &model.DriverVehicle{}
	err = tx.Get(existing, `
		SELECT `+driverVehicleColumns+`
		FROM driver_vehicles
		WHERE driver_id = $1 AND is_active = TRUE
		ORDER BY created_at DESC, id DESC
		LIMIT 1`, driverID)
	if errors.Is(err, sql.ErrNoRows) {
		// No active row: create the first one. Any supplied expected_version is
		// ignored because there is no existing row to be stale against. The
		// partial unique index ux_driver_vehicles_one_active is the final guard
		// against concurrent first inserts.
		created := &model.DriverVehicle{}
		if ierr := tx.Get(created, `
			INSERT INTO driver_vehicles
				(driver_id, make, model, color, year, plate_number, vehicle_type, is_active, version)
			VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE, 1)
			RETURNING `+driverVehicleColumns,
			driverID, input.Make, input.Model, input.Color, input.Year,
			input.PlateNumber, input.VehicleType); ierr != nil {
			return nil, wrapDB("create driver vehicle", ierr)
		}
		if cerr := tx.Commit(); cerr != nil {
			return nil, wrapDB("commit create driver vehicle", cerr)
		}
		return created, nil
	}
	if err != nil {
		return nil, wrapDB("load active driver vehicle for upsert", err)
	}

	// Existing active row: guard the update with the supplied expected version,
	// or the freshly loaded version when omitted so even an omission is
	// protected against a read-modify-write race.
	expected := existing.Version
	if expectedVersion != nil {
		expected = *expectedVersion
	}
	updated := &model.DriverVehicle{}
	uerr := tx.Get(updated, `
		UPDATE driver_vehicles
		SET make = $1,
		    model = $2,
		    color = $3,
		    year = $4,
		    plate_number = $5,
		    vehicle_type = $6,
		    updated_at = NOW(),
		    version = version + 1
		WHERE id = $7 AND driver_id = $8 AND is_active = TRUE AND version = $9
		RETURNING `+driverVehicleColumns,
		input.Make, input.Model, input.Color, input.Year,
		input.PlateNumber, input.VehicleType,
		existing.ID, driverID, expected)
	if errors.Is(uerr, sql.ErrNoRows) {
		return nil, staleVersionError("update driver vehicle")
	}
	if uerr != nil {
		return nil, wrapDB("update driver vehicle", uerr)
	}
	if cerr := tx.Commit(); cerr != nil {
		return nil, wrapDB("commit update driver vehicle", cerr)
	}
	return updated, nil
}
