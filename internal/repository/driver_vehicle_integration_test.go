//go:build integration

package repository

import (
	"errors"
	"fmt"
	"os"
	"sync"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
)

// setupDriverVehicleSchema creates a dedicated per-test schema containing the
// 004 driver_vehicles shape and applies the real migration 050 so the
// partial-unique index and version column are exercised against the actual DDL.
func setupDriverVehicleSchema(t *testing.T) *sqlx.DB {
	t.Helper()
	admin := connectPG(t)
	schema := fmt.Sprintf("driver_vehicle_it_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	dsn := config.Load().DatabaseURL() + "&search_path=" + schema + ",public"
	db := connectDSN(t, dsn)
	db.SetMaxOpenConns(20)

	mustExec(t, db, `CREATE TABLE users (id UUID PRIMARY KEY)`)
	mustExec(t, db, `CREATE TABLE drivers (
		user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
	)`)
	mustExec(t, db, `CREATE TABLE driver_vehicles (
		id           UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
		driver_id    UUID        NOT NULL REFERENCES drivers(user_id) ON DELETE CASCADE,
		make         TEXT        NOT NULL,
		model        TEXT        NOT NULL,
		color        TEXT        NOT NULL,
		year         INTEGER     NOT NULL,
		plate_number TEXT        NOT NULL,
		vehicle_type TEXT        NOT NULL DEFAULT 'sedan'
			CHECK (vehicle_type IN ('sedan', 'suv', 'hatchback', 'van',
				'premium', 'motorcycle', 'bicycle')),
		is_active    BOOLEAN     NOT NULL DEFAULT TRUE,
		created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `CREATE INDEX idx_driver_vehicles_driver ON driver_vehicles(driver_id)`)

	migration, err := os.ReadFile("../database/migrations/050_driver_vehicle_details.up.sql")
	if err != nil {
		t.Fatalf("read migration 050: %v", err)
	}
	mustExec(t, db, string(migration))
	return db
}

func seedDriverVehicleDriver(t *testing.T, db *sqlx.DB, id string) string {
	t.Helper()
	mustExec(t, db, `INSERT INTO users (id) VALUES ($1)`, id)
	mustExec(t, db, `INSERT INTO drivers (user_id) VALUES ($1)`, id)
	return id
}

func vehicleInput(make, mdl, color, plate, vehicleType string, year int) model.DriverVehicle {
	return model.DriverVehicle{
		Make:        make,
		Model:       mdl,
		Color:       color,
		Year:        year,
		PlateNumber: plate,
		VehicleType: vehicleType,
	}
}

func TestDriverVehicleRepoUpsertCreateUpdateAndCAS(t *testing.T) {
	db := setupDriverVehicleSchema(t)
	driverID := seedDriverVehicleDriver(t, db, "11111111-1111-1111-1111-111111111111")
	repo := NewDriverVehicleRepo(db)

	// Unset active vehicle is a typed not-found, not a row or an internal error.
	if got, err := repo.FindActiveByDriverID(driverID); got != nil || !errors.Is(err, ErrNotFound) {
		t.Fatalf("FindActiveByDriverID empty = (%+v, %v), want (nil, ErrNotFound)", got, err)
	}

	// First create inserts version 1 and ignores a supplied expected_version.
	supplied := int64(99)
	created, err := repo.UpsertActive(driverID, vehicleInput("Toyota", "Camry", "Blanco", "BCC123", "sedan", 2020), &supplied)
	if err != nil {
		t.Fatalf("first UpsertActive: %v", err)
	}
	if created.Version != 1 || !created.IsActive || created.DriverID != driverID || created.ID == "" {
		t.Fatalf("created = %+v, want version=1 active row for driver", created)
	}
	if created.Make != "Toyota" || created.Model != "Camry" || created.Color != "Blanco" ||
		created.Year != 2020 || created.PlateNumber != "BCC123" || created.VehicleType != "sedan" {
		t.Fatalf("created fields = %+v", created)
	}
	var total, active int
	if err := db.Get(&total, `SELECT COUNT(*) FROM driver_vehicles WHERE driver_id = $1`, driverID); err != nil {
		t.Fatalf("count vehicles: %v", err)
	}
	if err := db.Get(&active, `SELECT COUNT(*) FROM driver_vehicles WHERE driver_id = $1 AND is_active`, driverID); err != nil {
		t.Fatalf("count active vehicles: %v", err)
	}
	if total != 1 || active != 1 {
		t.Fatalf("rows total/active = %d/%d, want 1/1", total, active)
	}

	// Second save updates the same row (no duplicate) and increments version.
	updated, err := repo.UpsertActive(driverID, vehicleInput("Honda", "Civic", "Rojo", "XYZ999", "suv", 2021), nil)
	if err != nil {
		t.Fatalf("second UpsertActive: %v", err)
	}
	if updated.ID != created.ID || updated.Version != 2 ||
		updated.Make != "Honda" || updated.Model != "Civic" || updated.VehicleType != "suv" {
		t.Fatalf("updated = %+v, want same row id=%s version=2 updated fields", updated, created.ID)
	}
	if err := db.Get(&total, `SELECT COUNT(*) FROM driver_vehicles WHERE driver_id = $1`, driverID); err != nil {
		t.Fatalf("count after update: %v", err)
	}
	if total != 1 {
		t.Fatalf("total vehicles after update = %d, want 1 (no duplicate)", total)
	}

	// Supplied current version succeeds and bumps version.
	current := int64(2)
	third, err := repo.UpsertActive(driverID, vehicleInput("Mazda", "3", "Azul", "ABC111", "hatchback", 2022), &current)
	if err != nil {
		t.Fatalf("CAS current UpsertActive: %v", err)
	}
	if third.Version != 3 || third.ID != created.ID || third.Make != "Mazda" {
		t.Fatalf("third = %+v, want version=3 same row", third)
	}

	// Stale / forged expected versions on an existing row conflict without a write.
	for _, stale := range []int64{2, 1, 999} {
		_, err := repo.UpsertActive(driverID, vehicleInput("Bad", "Write", "Negro", "BAD000", "van", 2023), &stale)
		if !errors.Is(err, ErrStaleVersion) || !errors.Is(err, ErrConflict) {
			t.Fatalf("stale expected=%d err = %v, want ErrStaleVersion + ErrConflict", stale, err)
		}
	}
	after, err := repo.FindActiveByDriverID(driverID)
	if err != nil {
		t.Fatalf("FindActiveByDriverID after stale: %v", err)
	}
	if after.Version != 3 || after.Make != "Mazda" || after.ID != created.ID {
		t.Fatalf("row after stale writes = %+v, want unchanged version=3 Mazda", after)
	}

	// Missing driver profile surfaces as ErrNotFound (404 at the handler).
	missingDriver := "22222222-2222-2222-2222-222222222222"
	if _, err := repo.UpsertActive(missingDriver, vehicleInput("Toyota", "Camry", "Blanco", "BCC123", "sedan", 2020), nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("UpsertActive missing driver err = %v, want ErrNotFound", err)
	}
	if _, err := repo.FindActiveByDriverID(missingDriver); !errors.Is(err, ErrNotFound) {
		t.Fatalf("FindActiveByDriverID missing driver err = %v, want ErrNotFound", err)
	}
}

func TestDriverVehicleRepoPartialUniqueIndexRejectsSecondActive(t *testing.T) {
	db := setupDriverVehicleSchema(t)
	driverID := seedDriverVehicleDriver(t, db, "33333333-3333-3333-3333-333333333333")
	repo := NewDriverVehicleRepo(db)
	created, err := repo.UpsertActive(driverID, vehicleInput("Toyota", "Camry", "Blanco", "BCC123", "sedan", 2020), nil)
	if err != nil {
		t.Fatalf("UpsertActive: %v", err)
	}

	// Direct second active insert violates ux_driver_vehicles_one_active.
	_, err = db.Exec(`
		INSERT INTO driver_vehicles (driver_id, make, model, color, year, plate_number, vehicle_type, is_active, version)
		VALUES ($1, 'Kia', 'Rio', 'Gris', 2019, 'B222222', 'hatchback', TRUE, 1)`, driverID)
	if err == nil {
		t.Fatal("direct second active insert succeeded, want partial unique index violation")
	}

	// An inactive row is allowed, but flipping it active while another active
	// row exists also violates the partial unique index.
	var inactiveID string
	if err := db.Get(&inactiveID, `
		INSERT INTO driver_vehicles (driver_id, make, model, color, year, plate_number, vehicle_type, is_active, version)
		VALUES ($1, 'Kia', 'Rio', 'Gris', 2019, 'B222222', 'hatchback', FALSE, 1)
		RETURNING id`, driverID); err != nil {
		t.Fatalf("insert inactive vehicle: %v", err)
	}
	if _, err := db.Exec(`UPDATE driver_vehicles SET is_active = TRUE WHERE id = $1`, inactiveID); err == nil {
		t.Fatal("activating a second vehicle succeeded, want partial unique index violation")
	}

	var active int
	if err := db.Get(&active, `SELECT COUNT(*) FROM driver_vehicles WHERE driver_id = $1 AND is_active`, driverID); err != nil {
		t.Fatalf("count active: %v", err)
	}
	if active != 1 {
		t.Fatalf("active vehicles = %d, want 1", active)
	}
	got, err := repo.FindActiveByDriverID(driverID)
	if err != nil || got.ID != created.ID {
		t.Fatalf("FindActiveByDriverID = (%+v, %v), want original active row %s", got, err, created.ID)
	}
}

func TestDriverVehicleRepoConcurrentFirstSavesSerialize(t *testing.T) {
	db := setupDriverVehicleSchema(t)
	driverID := seedDriverVehicleDriver(t, db, "44444444-4444-4444-4444-444444444444")
	repo := NewDriverVehicleRepo(db)

	const workers = 4
	var wg sync.WaitGroup
	errs := make([]error, workers)
	results := make([]*model.DriverVehicle, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			input := vehicleInput(
				fmt.Sprintf("Make%d", idx),
				fmt.Sprintf("Model%d", idx),
				"Blanco",
				fmt.Sprintf("PL%04d", idx),
				"sedan",
				2020,
			)
			results[idx], errs[idx] = repo.UpsertActive(driverID, input, nil)
		}(i)
	}
	wg.Wait()

	for i, err := range errs {
		if err != nil {
			t.Fatalf("concurrent first save %d failed: %v", i, err)
		}
		if results[i] == nil || !results[i].IsActive {
			t.Fatalf("concurrent first save %d result = %+v", i, results[i])
		}
	}
	var total, active int
	var maxVersion int64
	if err := db.Get(&total, `SELECT COUNT(*) FROM driver_vehicles WHERE driver_id = $1`, driverID); err != nil {
		t.Fatalf("count vehicles: %v", err)
	}
	if err := db.Get(&active, `SELECT COUNT(*) FROM driver_vehicles WHERE driver_id = $1 AND is_active`, driverID); err != nil {
		t.Fatalf("count active vehicles: %v", err)
	}
	if err := db.Get(&maxVersion, `SELECT version FROM driver_vehicles WHERE driver_id = $1 AND is_active`, driverID); err != nil {
		t.Fatalf("read version: %v", err)
	}
	if total != 1 || active != 1 {
		t.Fatalf("rows total/active = %d/%d, want 1/1 (unique index must not fire)", total, active)
	}
	if maxVersion != workers {
		t.Fatalf("version = %d, want %d (serialized creates/updates)", maxVersion, workers)
	}
}

func TestDriverVehicleRepoConcurrentUpdatesOneWinner(t *testing.T) {
	db := setupDriverVehicleSchema(t)
	driverID := seedDriverVehicleDriver(t, db, "55555555-5555-5555-5555-555555555555")
	repo := NewDriverVehicleRepo(db)
	created, err := repo.UpsertActive(driverID, vehicleInput("Toyota", "Camry", "Blanco", "BCC123", "sedan", 2020), nil)
	if err != nil {
		t.Fatalf("seed UpsertActive: %v", err)
	}

	const workers = 4
	expected := created.Version
	var wg sync.WaitGroup
	errs := make([]error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			_, errs[idx] = repo.UpsertActive(driverID, vehicleInput(
				fmt.Sprintf("Make%d", idx), fmt.Sprintf("Model%d", idx),
				"Rojo", fmt.Sprintf("PL%04d", idx), "suv", 2021), &expected)
		}(i)
	}
	wg.Wait()

	winners := 0
	conflicts := 0
	for i, err := range errs {
		switch {
		case err == nil:
			winners++
		case errors.Is(err, ErrStaleVersion) && errors.Is(err, ErrConflict):
			conflicts++
		default:
			t.Fatalf("concurrent update %d unexpected error: %v", i, err)
		}
	}
	if winners != 1 || conflicts != workers-1 {
		t.Fatalf("winners=%d conflicts=%d, want 1/%d", winners, conflicts, workers-1)
	}
	var active int
	var version int64
	if err := db.Get(&active, `SELECT COUNT(*) FROM driver_vehicles WHERE driver_id = $1 AND is_active`, driverID); err != nil {
		t.Fatalf("count active: %v", err)
	}
	if err := db.Get(&version, `SELECT version FROM driver_vehicles WHERE driver_id = $1 AND is_active`, driverID); err != nil {
		t.Fatalf("read version: %v", err)
	}
	if active != 1 || version != expected+1 {
		t.Fatalf("active=%d version=%d, want 1/%d", active, version, expected+1)
	}
}

func TestDriverVehicleDispatchReadsUpdatedVehicle(t *testing.T) {
	db := setupDriverVehicleSchema(t)
	driverID := seedDriverVehicleDriver(t, db, "66666666-6666-6666-6666-666666666666")
	repo := NewDriverVehicleRepo(db)
	if _, err := repo.UpsertActive(driverID, vehicleInput("Toyota", "Camry", "Blanco", "BCC123", "sedan", 2020), nil); err != nil {
		t.Fatalf("create UpsertActive: %v", err)
	}
	if _, err := repo.UpsertActive(driverID, vehicleInput("Honda", "CR-V", "Gris", "NEW777", "suv", 2023), nil); err != nil {
		t.Fatalf("update UpsertActive: %v", err)
	}

	// RideRepo.FindVehicleByDriverID remains the dispatch read path and scans
	// the new version column cleanly alongside the updated mutable fields.
	rideRepo := NewRideRepo(db)
	vehicle, err := rideRepo.FindVehicleByDriverID(driverID)
	if err != nil {
		t.Fatalf("FindVehicleByDriverID: %v", err)
	}
	if vehicle.Make != "Honda" || vehicle.Model != "CR-V" || vehicle.Color != "Gris" ||
		vehicle.PlateNumber != "NEW777" || vehicle.VehicleType != "suv" || vehicle.Year != 2023 {
		t.Fatalf("dispatch vehicle = %+v, want updated active fields", vehicle)
	}
	if vehicle.Version != 2 || !vehicle.IsActive {
		t.Fatalf("dispatch vehicle version/active = %d/%v, want 2/true", vehicle.Version, vehicle.IsActive)
	}
}
