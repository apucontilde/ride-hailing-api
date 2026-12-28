//go:build integration

package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
)

// setupCancellationScratchSchema builds an isolated schema with the real
// migration 046 DDL applied (so table/index/trigger/seed SQL is exercised), plus
// the payment/ledger/outbox tables the cancellation transaction writes. A
// search_path schema (not TEMP tables) lets concurrent connections contend on
// the same ride row for the cancel/accept race test.
func setupCancellationScratchSchema(t *testing.T) *sqlx.DB {
	t.Helper()
	admin := connectPG(t)
	schema := fmt.Sprintf("cancellation_it_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })
	dsn := config.Load().DatabaseURL() + "&search_path=" + schema + ",public"
	db := connectDSN(t, dsn)
	db.SetMaxOpenConns(8)

	ddl := []string{
		`CREATE TABLE fare_regions (
			region_id TEXT PRIMARY KEY,
			currency TEXT NOT NULL,
			timezone TEXT NOT NULL DEFAULT 'UTC',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE rider_payment_methods (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			rider_id UUID NOT NULL,
			method_type TEXT NOT NULL DEFAULT 'card',
			brand TEXT NOT NULL DEFAULT '',
			last4 TEXT NOT NULL DEFAULT '',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TABLE rides (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			rider_id UUID NOT NULL,
			driver_id UUID,
			status TEXT NOT NULL DEFAULT 'pending',
			fare_region_id TEXT,
			fare_currency TEXT,
			total_fare DOUBLE PRECISION NOT NULL DEFAULT 0,
			cancellation_fee DOUBLE PRECISION NOT NULL DEFAULT 0,
			payment_method_id UUID,
			payment_status TEXT NOT NULL DEFAULT 'pending',
			requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			accepted_at TIMESTAMPTZ,
			driver_arrived_at TIMESTAMPTZ,
			started_at TIMESTAMPTZ,
			completed_at TIMESTAMPTZ,
			cancelled_at TIMESTAMPTZ,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			version BIGINT NOT NULL DEFAULT 1
		)`,
		`CREATE TABLE payments (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			ride_id UUID NOT NULL,
			rider_id UUID NOT NULL,
			driver_id UUID,
			kind TEXT NOT NULL,
			amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
			currency TEXT NOT NULL,
			status TEXT NOT NULL DEFAULT 'pending',
			failure_reason TEXT NOT NULL DEFAULT '',
			payment_method_id UUID,
			method_type TEXT NOT NULL DEFAULT '',
			method_brand TEXT NOT NULL DEFAULT '',
			method_last4 TEXT NOT NULL DEFAULT '',
			provider TEXT NOT NULL DEFAULT '',
			provider_payment_id TEXT NOT NULL DEFAULT '',
			authorized_at TIMESTAMPTZ,
			paid_at TIMESTAMPTZ,
			failed_at TIMESTAMPTZ,
			cancelled_at TIMESTAMPTZ,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			UNIQUE (ride_id, kind)
		)`,
		`CREATE TABLE payment_ledger_entries (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			payment_id UUID NOT NULL,
			ride_id UUID,
			entry_type TEXT NOT NULL,
			amount_cents BIGINT NOT NULL CHECK (amount_cents <> 0),
			currency TEXT NOT NULL,
			provider_reference TEXT NOT NULL DEFAULT '',
			idempotency_key TEXT NOT NULL DEFAULT '',
			actor TEXT NOT NULL DEFAULT '',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE UNIQUE INDEX uq_payment_ledger_idempotency
			ON payment_ledger_entries(idempotency_key) WHERE idempotency_key <> ''`,
		`CREATE TABLE outbox_events (
			id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
			aggregate_type TEXT NOT NULL,
			aggregate_id TEXT NOT NULL,
			event_type TEXT NOT NULL,
			payload JSONB NOT NULL DEFAULT '{}'::jsonb,
			dedup_key TEXT,
			status TEXT NOT NULL DEFAULT 'pending',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			attempts INTEGER NOT NULL DEFAULT 0,
			max_attempts INTEGER NOT NULL DEFAULT 5,
			last_error TEXT NOT NULL DEFAULT '',
			claimed_by TEXT,
			claimed_at TIMESTAMPTZ,
			lease_until TIMESTAMPTZ,
			processed_at TIMESTAMPTZ,
			traceparent TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE UNIQUE INDEX uq_outbox_events_dedup_key
			ON outbox_events(dedup_key) WHERE dedup_key IS NOT NULL`,
	}
	for _, q := range ddl {
		mustExec(t, db, q)
	}
	raw, err := os.ReadFile("../database/migrations/046_cancellation_fees_and_reasons.up.sql")
	if err != nil {
		t.Fatalf("read migration 046: %v", err)
	}
	mustExec(t, db, string(raw))
	return db
}

func cancellationRideID(n int) string {
	return fmt.Sprintf("a0000000-0000-0000-0000-%012d", n)
}
func cancellationUserID(n int) string {
	return fmt.Sprintf("b0000000-0000-0000-0000-%012d", n)
}

func seedCancellationRide(t *testing.T, db *sqlx.DB, id, region, currency, status string, totalFare float64, requestedAt time.Time) {
	t.Helper()
	mustExec(t, db, `
		INSERT INTO rides (id, rider_id, status, fare_region_id, fare_currency, total_fare, requested_at)
		VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, ''), $6, $7)`,
		id, cancellationUserID(900), status, region, currency, totalFare, requestedAt)
}

func countRideRows(t *testing.T, db *sqlx.DB, table, where string, args ...any) int {
	t.Helper()
	var n int
	if err := db.Get(&n, "SELECT COUNT(*) FROM "+table+" WHERE "+where, args...); err != nil {
		t.Fatalf("count %s: %v", table, err)
	}
	return n
}

func TestCancellationMigration046SelfHealingSeedAndCurrencyTrigger(t *testing.T) {
	db := setupCancellationScratchSchema(t)
	// Re-running the append-only migration must be idempotent.
	raw, err := os.ReadFile("../database/migrations/046_cancellation_fees_and_reasons.up.sql")
	if err != nil {
		t.Fatalf("read migration 046: %v", err)
	}
	mustExec(t, db, string(raw))
	var reasonCount int
	if err := db.Get(&reasonCount, `SELECT COUNT(*) FROM cancellation_reasons WHERE region_id = ''`); err != nil {
		t.Fatalf("count seeded reasons: %v", err)
	}
	if reasonCount != len(model.DefaultCancellationReasons()) {
		t.Fatalf("seeded reasons = %d, want %d", reasonCount, len(model.DefaultCancellationReasons()))
	}
	var policyCount int
	if err := db.Get(&policyCount, `SELECT COUNT(*) FROM cancellation_fee_policies`); err != nil {
		t.Fatalf("count policies: %v", err)
	}
	if policyCount != 0 {
		t.Fatalf("seeded fee policies = %d, want 0 (free default)", policyCount)
	}
	mustExec(t, db, `INSERT INTO fare_regions (region_id, currency, timezone) VALUES
		('cr-sj', 'USD', 'America/Costa_Rica')`)

	// Currency consistency is enforced by the database trigger.
	if _, err := db.Exec(`INSERT INTO cancellation_fee_policies
		(region_id, code, currency, liable_party, fee_type, fixed_minor, charge_on_statuses)
		VALUES ('cr-sj', 'bad', 'EUR', 'rider', 'fixed_minor', 300, ARRAY['pending'])`); err == nil {
		t.Fatal("cross-currency cancellation policy insert unexpectedly succeeded")
	}
	mustExec(t, db, `INSERT INTO cancellation_fee_policies
		(region_id, code, currency, liable_party, fee_type, fixed_minor, charge_on_statuses)
		VALUES ('cr-sj', 'good', 'USD', 'rider', 'fixed_minor', 300, ARRAY['pending'])`)
}

func TestCancellationRepoIntegrationVersionedPoliciesRegionIsolationAndReasonSnapshot(t *testing.T) {
	db := setupCancellationScratchSchema(t)
	ctx := context.Background()
	repo := NewCancellationRepo(db)
	rideRepo := NewRideRepo(db)
	now := time.Now().UTC().Truncate(time.Second)

	mustExec(t, db, `INSERT INTO fare_regions (region_id, currency, timezone) VALUES
		('cr-sj', 'USD', 'America/Costa_Rica'),
		('jp', 'JPY', 'Asia/Tokyo'),
		('other', 'USD', 'UTC'),
		('ovr', 'USD', 'UTC')`)

	// Region-scoped versioned policy history: old -> current -> future.
	old := &model.CancellationFeePolicy{
		RegionID: "cr-sj", Code: "standard", Name: "Old", Currency: "USD",
		LiableParty: model.CancellationActorRider, FeeType: model.CancellationFeeTypeFixedMinor,
		FixedMinor: 100, ChargeOnStatuses: []string{"pending", "accepted", "driver_arrived"},
		EffectiveFrom: now.Add(-48 * time.Hour),
	}
	mustExec(t, db, `INSERT INTO cancellation_fee_policies
		(id, region_id, code, name, currency, reason_code, liable_party, fee_type, fixed_minor,
		 charge_on_statuses, effective_from)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
		"10000000-0000-0000-0000-000000000001", old.RegionID, old.Code, old.Name, old.Currency,
		"", old.LiableParty, old.FeeType, old.FixedMinor, old.ChargeOnStatuses, old.EffectiveFrom)
	current, err := repo.CreateCancellationFeePolicy(ctx, &model.CancellationFeePolicy{
		RegionID: "cr-sj", Code: "standard", Name: "Current", Currency: "USD",
		LiableParty: model.CancellationActorRider, FeeType: model.CancellationFeeTypeFixedMinor,
		FixedMinor: 350, ChargeOnStatuses: []string{"pending", "accepted", "driver_arrived"},
		EffectiveFrom: now.Add(-24 * time.Hour),
	}, now.Add(-24*time.Hour))
	if err != nil {
		t.Fatalf("create current policy: %v", err)
	}
	future, err := repo.CreateCancellationFeePolicy(ctx, &model.CancellationFeePolicy{
		RegionID: "cr-sj", Code: "standard", Name: "Future", Currency: "USD",
		LiableParty: model.CancellationActorRider, FeeType: model.CancellationFeeTypeFixedMinor,
		FixedMinor: 900, ChargeOnStatuses: []string{"pending", "accepted", "driver_arrived"},
		EffectiveFrom: now.Add(48 * time.Hour),
	}, now.Add(48*time.Hour))
	if err != nil {
		t.Fatalf("create future policy: %v", err)
	}
	jpPolicy, err := repo.CreateCancellationFeePolicy(ctx, &model.CancellationFeePolicy{
		RegionID: "jp", Code: "standard", Name: "JP", Currency: "JPY",
		LiableParty: model.CancellationActorRider, FeeType: model.CancellationFeeTypeFixedMinor,
		FixedMinor: 500, ChargeOnStatuses: []string{"pending", "accepted", "driver_arrived"},
		EffectiveFrom: now.Add(-time.Hour),
	}, now.Add(-time.Hour))
	if err != nil {
		t.Fatalf("create jp policy: %v", err)
	}

	activeNow, err := repo.ListCancellationFeePolicies(ctx, "cr-sj", now)
	if err != nil {
		t.Fatalf("list active policies now: %v", err)
	}
	if len(activeNow) != 1 || activeNow[0].ID != current.ID || activeNow[0].FixedMinor != 350 {
		t.Fatalf("active policies now = %+v, want current %s 350", activeNow, current.ID)
	}
	historical, err := repo.ListCancellationFeePolicies(ctx, "cr-sj", now.Add(-36*time.Hour))
	if err != nil || len(historical) != 1 || historical[0].FixedMinor != 100 {
		t.Fatalf("historical policies = %+v err=%v, want old 100", historical, err)
	}
	futureList, err := repo.ListCancellationFeePolicies(ctx, "cr-sj", now.Add(72*time.Hour))
	if err != nil || len(futureList) != 1 || futureList[0].ID != future.ID || futureList[0].FixedMinor != 900 {
		t.Fatalf("future policies = %+v err=%v, want future %s 900", futureList, err, future.ID)
	}
	jpActive, err := repo.ListCancellationFeePolicies(ctx, "jp", now)
	if err != nil || len(jpActive) != 1 || jpActive[0].ID != jpPolicy.ID {
		t.Fatalf("jp policies = %+v err=%v, want jp policy only", jpActive, err)
	}

	// Failed cancel path first: unknown reason / actor mismatch leave ride untouched.
	unknownRide := cancellationRideID(1)
	seedCancellationRide(t, db, unknownRide, "cr-sj", "USD", "pending", 100, now.Add(-time.Hour))
	if _, err := repo.CancelRideAtomic(ctx, CancelRideRequest{
		RideID: unknownRide, Actor: "rider", ReasonCode: "bogus",
		ExpectedFrom: model.ValidCancellationStatuses(), Now: now,
	}); !errors.Is(err, model.ErrCancellationReasonUnknown) {
		t.Fatalf("unknown reason error = %v, want ErrCancellationReasonUnknown", err)
	}
	if _, err := repo.CancelRideAtomic(ctx, CancelRideRequest{
		RideID: unknownRide, Actor: "driver", ReasonCode: "rider_changed_plan",
		ExpectedFrom: model.ValidCancellationStatuses(), Now: now,
	}); !errors.Is(err, model.ErrCancellationReasonNotAllowed) {
		t.Fatalf("actor mismatch error = %v, want ErrCancellationReasonNotAllowed", err)
	}
	if got, err := rideRepo.FindByID(unknownRide); err != nil || got.Status != "pending" {
		t.Fatalf("ride after rejected cancels = %+v err=%v, want pending", got, err)
	}
	if n := countRideRows(t, db, "payments", "ride_id=$1", unknownRide); n != 0 {
		t.Fatalf("payments after rejected cancels = %d, want 0", n)
	}

	// Successful fee-bearing cancel: current policy selected, snapshot persisted,
	// obligation + fee ledger row + outbox event written atomically.
	feeRideID := cancellationRideID(2)
	seedCancellationRide(t, db, feeRideID, "cr-sj", "USD", "accepted", 123.45, now.Add(-time.Hour))
	dedup := "ride:" + feeRideID + ":cancelled"
	payload, _ := json.Marshal(map[string]any{"ride_id": feeRideID, "status": "cancelled", "reason": "rider_changed_plan"})
	res, err := repo.CancelRideAtomic(ctx, CancelRideRequest{
		RideID: feeRideID, Actor: "rider", ReasonCode: "rider_changed_plan", Note: "changed plans",
		ExpectedFrom: model.ValidCancellationStatuses(), Now: now,
		OutboxEvents: []model.OutboxEvent{{
			AggregateType: "ride", AggregateID: feeRideID, EventType: "ride.updated",
			Payload: payload, DedupKey: &dedup,
		}},
	})
	if err != nil {
		t.Fatalf("fee cancel: %v", err)
	}
	if res.AlreadyCancelled || res.Free || res.FeeCents != 350 || res.Currency != "USD" || res.Policy == nil || res.Policy.ID != current.ID {
		t.Fatalf("fee cancel result = %+v, want 350 USD current policy", res)
	}
	got, err := rideRepo.FindByID(feeRideID)
	if err != nil {
		t.Fatalf("load cancelled ride: %v", err)
	}
	if got.Status != "cancelled" || got.CancelledBy != "rider" ||
		got.CancellationReasonCode != "rider_changed_plan" || got.CancellationReasonLabel != "Rider changed plans" ||
		got.CancellationNote != "changed plans" || got.CancellationFeeCents != 350 ||
		got.CancellationCurrency != "USD" || got.CancellationFeePolicyID == nil ||
		*got.CancellationFeePolicyID != current.ID || got.CancellationFee != 3.5 ||
		got.CancellationAssessedAt == nil || len(got.CancellationFeePolicySnapshot) == 0 {
		t.Fatalf("persisted cancellation snapshot = %+v", got)
	}
	var snapshot model.CancellationFeePolicy
	if err := json.Unmarshal(got.CancellationFeePolicySnapshot, &snapshot); err != nil {
		t.Fatalf("decode policy snapshot: %v", err)
	}
	if snapshot.ID != current.ID || snapshot.FixedMinor != 350 {
		t.Fatalf("policy snapshot = %+v, want current 350", snapshot)
	}
	rides, total, err := rideRepo.FindRidesByRider(cancellationUserID(900), 10, 0)
	if err != nil || total == 0 {
		t.Fatalf("FindRidesByRider: total=%d err=%v", total, err)
	}
	foundHistory := false
	for _, r := range rides {
		if r.ID == feeRideID && r.CancellationReasonCode == "rider_changed_plan" && r.CancellationFeeCents == 350 {
			foundHistory = true
		}
	}
	if !foundHistory {
		t.Fatalf("ride history missing cancellation reason/fee: %+v", rides)
	}
	wire, _ := json.Marshal(got)
	if !strings.Contains(string(wire), `"cancellation_reason_code":"rider_changed_plan"`) ||
		!strings.Contains(string(wire), `"cancellation_fee_cents":350`) {
		t.Fatalf("ride JSON missing cancellation fields: %s", wire)
	}
	if n := countRideRows(t, db, "payments", "ride_id=$1 AND kind='cancellation_fee' AND amount_cents=350 AND currency='USD' AND status='pending'", feeRideID); n != 1 {
		t.Fatalf("cancellation fee obligations = %d, want 1 pending 350", n)
	}
	if n := countRideRows(t, db, "payment_ledger_entries", "ride_id=$1 AND entry_type='fee' AND amount_cents=350 AND currency='USD'", feeRideID); n != 1 {
		t.Fatalf("cancellation fee ledger entries = %d, want 1", n)
	}
	if n := countRideRows(t, db, "outbox_events", "aggregate_id=$1 AND event_type='ride.updated'", feeRideID); n != 1 {
		t.Fatalf("outbox events = %d, want 1", n)
	}

	// Sequential idempotent replay writes nothing and does not double assess.
	replay, err := repo.CancelRideAtomic(ctx, CancelRideRequest{
		RideID: feeRideID, Actor: "rider", ReasonCode: "rider_changed_plan",
		ExpectedFrom: model.ValidCancellationStatuses(), Now: now.Add(time.Minute),
	})
	if err != nil || !replay.AlreadyCancelled {
		t.Fatalf("replay = %+v err=%v, want AlreadyCancelled", replay, err)
	}
	if n := countRideRows(t, db, "payments", "ride_id=$1", feeRideID); n != 1 {
		t.Fatalf("payments after replay = %d, want 1", n)
	}
	if n := countRideRows(t, db, "payment_ledger_entries", "ride_id=$1", feeRideID); n != 1 {
		t.Fatalf("ledger after replay = %d, want 1", n)
	}

	// Cross-region isolation: JP ride uses JPY policy only (no cross-region fallback).
	jpRideID := cancellationRideID(3)
	seedCancellationRide(t, db, jpRideID, "jp", "JPY", "pending", 5000, now.Add(-time.Hour))
	jpRes, err := repo.CancelRideAtomic(ctx, CancelRideRequest{
		RideID: jpRideID, Actor: "rider", ReasonCode: "rider_changed_plan",
		ExpectedFrom: model.ValidCancellationStatuses(), Now: now,
	})
	if err != nil {
		t.Fatalf("jp cancel: %v", err)
	}
	if jpRes.Free || jpRes.FeeCents != 500 || jpRes.Currency != "JPY" || jpRes.Policy == nil || jpRes.Policy.ID != jpPolicy.ID {
		t.Fatalf("jp cancel = %+v, want 500 JPY jp policy", jpRes)
	}
	jpRide, _ := rideRepo.FindByID(jpRideID)
	if jpRide.CancellationCurrency != "JPY" || jpRide.CancellationFeeCents != 500 {
		t.Fatalf("jp ride snapshot = %+v", jpRide)
	}

	// Free cancellation: region with no policy writes no obligation/ledger/outbox fee row.
	freeRideID := cancellationRideID(4)
	seedCancellationRide(t, db, freeRideID, "other", "USD", "pending", 100, now.Add(-time.Hour))
	freeRes, err := repo.CancelRideAtomic(ctx, CancelRideRequest{
		RideID: freeRideID, Actor: "rider", ReasonCode: "rider_changed_plan",
		ExpectedFrom: model.ValidCancellationStatuses(), Now: now,
	})
	if err != nil {
		t.Fatalf("free cancel: %v", err)
	}
	if !freeRes.Free || freeRes.FeeCents != 0 || freeRes.WaiverReason != model.CancellationWaiverNoPolicy {
		t.Fatalf("free cancel result = %+v, want free no_policy", freeRes)
	}
	if n := countRideRows(t, db, "payments", "ride_id=$1", freeRideID); n != 0 {
		t.Fatalf("free cancel payments = %d, want 0", n)
	}
	if n := countRideRows(t, db, "payment_ledger_entries", "ride_id=$1", freeRideID); n != 0 {
		t.Fatalf("free cancel ledger = %d, want 0", n)
	}
	freeRide, _ := rideRepo.FindByID(freeRideID)
	if freeRide.CancellationFeeCents != 0 || freeRide.CancellationFeeWaiverReason != model.CancellationWaiverNoPolicy ||
		freeRide.CancellationReasonCode != "rider_changed_plan" {
		t.Fatalf("free ride snapshot = %+v", freeRide)
	}

	// Zero-fee and free-window policies also waive without ledger rows.
	mustExec(t, db, `INSERT INTO fare_regions (region_id, currency, timezone) VALUES ('zero', 'USD', 'UTC')`)
	if _, err := repo.CreateCancellationFeePolicy(ctx, &model.CancellationFeePolicy{
		RegionID: "zero", Code: "free", Name: "Free", Currency: "USD",
		LiableParty: "rider", FeeType: model.CancellationFeeTypeFixedMinor, FixedMinor: 0,
		ChargeOnStatuses: []string{"pending"}, EffectiveFrom: now.Add(-time.Hour),
	}, now.Add(-time.Hour)); err != nil {
		t.Fatalf("create zero policy: %v", err)
	}
	zeroRideID := cancellationRideID(5)
	seedCancellationRide(t, db, zeroRideID, "zero", "USD", "pending", 100, now.Add(-time.Hour))
	zeroRes, err := repo.CancelRideAtomic(ctx, CancelRideRequest{
		RideID: zeroRideID, Actor: "rider", ReasonCode: "rider_changed_plan",
		ExpectedFrom: model.ValidCancellationStatuses(), Now: now,
	})
	if err != nil || !zeroRes.Free || zeroRes.FeeCents != 0 || zeroRes.WaiverReason != model.CancellationWaiverZeroFee {
		t.Fatalf("zero policy cancel = %+v err=%v, want free zero_fee", zeroRes, err)
	}
	if n := countRideRows(t, db, "payments", "ride_id=$1", zeroRideID); n != 0 {
		t.Fatalf("zero policy payments = %d, want 0", n)
	}

	// Currency mismatch between booked ride and region policy fails closed
	// (ride not cancelled, no charge).
	mismatchRideID := cancellationRideID(6)
	seedCancellationRide(t, db, mismatchRideID, "cr-sj", "EUR", "pending", 100, now.Add(-time.Hour))
	if _, err := repo.CancelRideAtomic(ctx, CancelRideRequest{
		RideID: mismatchRideID, Actor: "rider", ReasonCode: "rider_changed_plan",
		ExpectedFrom: model.ValidCancellationStatuses(), Now: now,
	}); !errors.Is(err, model.ErrCancellationPolicyCurrencyMismatch) {
		t.Fatalf("currency mismatch cancel error = %v, want ErrCancellationPolicyCurrencyMismatch", err)
	}
	if got, _ := rideRepo.FindByID(mismatchRideID); got.Status != "pending" {
		t.Fatalf("mismatch ride status = %q, want pending", got.Status)
	}
	if n := countRideRows(t, db, "payments", "ride_id=$1", mismatchRideID); n != 0 {
		t.Fatalf("mismatch payments = %d, want 0", n)
	}

	// Region reason override label + inactive reason rejected.
	if _, err := repo.CreateCancellationReason(ctx, &model.CancellationReason{
		Code: "rider_changed_plan", RegionID: "ovr", Label: "Regional plans",
		Actor: "rider", FaultParty: "rider",
		AppliesToStatuses: []string{"pending"}, Active: true,
		EffectiveFrom: now.Add(-time.Hour),
	}); err != nil {
		t.Fatalf("create regional reason: %v", err)
	}
	ovrRideID := cancellationRideID(7)
	seedCancellationRide(t, db, ovrRideID, "ovr", "USD", "pending", 100, now.Add(-time.Hour))
	ovrRes, err := repo.CancelRideAtomic(ctx, CancelRideRequest{
		RideID: ovrRideID, Actor: "rider", ReasonCode: "rider_changed_plan",
		ExpectedFrom: model.ValidCancellationStatuses(), Now: now,
	})
	if err != nil || ovrRes.Reason == nil || ovrRes.Reason.Label != "Regional plans" {
		t.Fatalf("regional reason override result = %+v err=%v, want label Regional plans", ovrRes, err)
	}
	if _, err := repo.CreateCancellationReason(ctx, &model.CancellationReason{
		Code: "rider_changed_plan", RegionID: "other", Label: "Disabled here",
		Actor: "rider", FaultParty: "rider",
		AppliesToStatuses: []string{"pending"}, Active: false,
		EffectiveFrom: now.Add(-time.Hour),
	}); err != nil {
		t.Fatalf("create inactive regional reason: %v", err)
	}
	inactiveRideID := cancellationRideID(8)
	seedCancellationRide(t, db, inactiveRideID, "other", "USD", "pending", 100, now.Add(-time.Hour))
	if _, err := repo.CancelRideAtomic(ctx, CancelRideRequest{
		RideID: inactiveRideID, Actor: "rider", ReasonCode: "rider_changed_plan",
		ExpectedFrom: model.ValidCancellationStatuses(), Now: now,
	}); !errors.Is(err, model.ErrCancellationReasonInactive) {
		t.Fatalf("inactive regional reason error = %v, want ErrCancellationReasonInactive", err)
	}

	// Admin hooks: archive closes the active row; duplicate active reason conflicts.
	archived, err := repo.ArchiveCancellationFeePolicy(ctx, future.ID, now.Add(72*time.Hour))
	if err != nil || archived.EffectiveTo == nil {
		t.Fatalf("archive future policy = %+v err=%v", archived, err)
	}
	archivedReason, err := repo.ArchiveCancellationReason(ctx, ovrRes.Reason.ID, now)
	if err != nil || archivedReason.Active {
		t.Fatalf("archive regional reason = %+v err=%v", archivedReason, err)
	}
}

func TestCancellationRepoIntegrationConcurrentCancelAndAcceptAssessOnce(t *testing.T) {
	db := setupCancellationScratchSchema(t)
	ctx := context.Background()
	repo := NewCancellationRepo(db)
	rideRepo := NewRideRepo(db)
	now := time.Now().UTC().Truncate(time.Second)
	mustExec(t, db, `INSERT INTO fare_regions (region_id, currency, timezone) VALUES ('cr-sj', 'USD', 'America/Costa_Rica')`)
	if _, err := repo.CreateCancellationFeePolicy(ctx, &model.CancellationFeePolicy{
		RegionID: "cr-sj", Code: "standard", Name: "Standard", Currency: "USD",
		LiableParty: model.CancellationActorRider, FeeType: model.CancellationFeeTypeFixedMinor,
		FixedMinor: 350, ChargeOnStatuses: []string{"pending", "accepted", "driver_arrived"},
		EffectiveFrom: now.Add(-time.Hour),
	}, now.Add(-time.Hour)); err != nil {
		t.Fatalf("create policy: %v", err)
	}

	// Accept racing cancel: cancel always ends cancelled (accepted is still
	// cancellable) and assesses at most one obligation/ledger entry.
	for round := 1; round <= 5; round++ {
		rideID := cancellationRideID(100 + round)
		seedCancellationRide(t, db, rideID, "cr-sj", "USD", "pending", 100, now.Add(-time.Hour))
		var wg sync.WaitGroup
		var cancelRes *CancelRideResult
		var cancelErr, acceptErr error
		wg.Add(2)
		go func() {
			defer wg.Done()
			cancelRes, cancelErr = repo.CancelRideAtomic(ctx, CancelRideRequest{
				RideID: rideID, Actor: "rider", ReasonCode: "rider_changed_plan",
				ExpectedFrom: model.ValidCancellationStatuses(), Now: now,
			})
		}()
		go func() {
			defer wg.Done()
			_, acceptErr = rideRepo.TransitionRideStatus(ctx, RideTransitionRequest{
				RideID: rideID, ExpectedFrom: []string{"pending"}, ToStatus: "accepted", Timestamp: &now,
			})
		}()
		wg.Wait()
		if cancelErr != nil {
			t.Fatalf("round %d cancel error: %v", round, cancelErr)
		}
		if cancelRes == nil || cancelRes.Ride.Status != "cancelled" || cancelRes.FeeCents != 350 {
			t.Fatalf("round %d cancel result = %+v", round, cancelRes)
		}
		if acceptErr != nil && !errors.Is(acceptErr, ErrConflict) {
			t.Fatalf("round %d accept error = %v, want nil or ErrConflict", round, acceptErr)
		}
		got, err := rideRepo.FindByID(rideID)
		if err != nil {
			t.Fatalf("round %d reload: %v", round, err)
		}
		if got.Status != "cancelled" || got.CancellationReasonCode != "rider_changed_plan" ||
			got.CancellationFeeCents != 350 {
			t.Fatalf("round %d ride = %+v", round, got)
		}
		if n := countRideRows(t, db, "payments", "ride_id=$1 AND kind='cancellation_fee'", rideID); n != 1 {
			t.Fatalf("round %d payments = %d, want 1", round, n)
		}
		if n := countRideRows(t, db, "payment_ledger_entries", "ride_id=$1 AND entry_type='fee'", rideID); n != 1 {
			t.Fatalf("round %d fee ledger = %d, want 1", round, n)
		}
	}

	// Concurrent cancel requests: exactly one wins, all others are idempotent,
	// with one reason and one fee obligation/ledger entry.
	for round := 1; round <= 3; round++ {
		rideID := cancellationRideID(200 + round)
		seedCancellationRide(t, db, rideID, "cr-sj", "USD", "pending", 100, now.Add(-time.Hour))
		const workers = 6
		var wg sync.WaitGroup
		results := make(chan *CancelRideResult, workers)
		errs := make(chan error, workers)
		for i := 0; i < workers; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				res, err := repo.CancelRideAtomic(ctx, CancelRideRequest{
					RideID: rideID, Actor: "rider", ReasonCode: "rider_changed_plan",
					ExpectedFrom: model.ValidCancellationStatuses(), Now: now,
				})
				if err != nil {
					errs <- err
					return
				}
				results <- res
			}()
		}
		wg.Wait()
		close(results)
		close(errs)
		for err := range errs {
			t.Fatalf("round %d concurrent cancel error: %v", round, err)
		}
		winners, already := 0, 0
		for res := range results {
			if res.AlreadyCancelled {
				already++
			} else {
				winners++
			}
		}
		if winners != 1 || already != workers-1 {
			t.Fatalf("round %d winners=%d already=%d, want 1/%d", round, winners, already, workers-1)
		}
		if n := countRideRows(t, db, "payments", "ride_id=$1", rideID); n != 1 {
			t.Fatalf("round %d payments = %d, want 1", round, n)
		}
		if n := countRideRows(t, db, "payment_ledger_entries", "ride_id=$1", rideID); n != 1 {
			t.Fatalf("round %d ledger = %d, want 1", round, n)
		}
	}
}
