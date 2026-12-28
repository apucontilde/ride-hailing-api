//go:build integration

package repository

import (
	"context"
	"errors"
	"fmt"
	"os"
	"testing"
	"time"

	"ride-hailing-api/internal/config"
)

func TestAdminOpsRepositoriesIntegration(t *testing.T) {
	admin := connectPG(t)
	schema := fmt.Sprintf("admin_ops_it_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })
	db := connectDSN(t, config.Load().DatabaseURL()+"&search_path="+schema+",public")
	db.SetMaxOpenConns(2)
	ctx := context.Background()

	// Routing regions + feature overrides via the real 032 migration.
	mustExec(t, db, `CREATE TABLE routing_regions (
		region_id TEXT PRIMARY KEY, default_region BOOLEAN NOT NULL DEFAULT FALSE)`)
	mustExec(t, db, `INSERT INTO routing_regions (region_id) VALUES ('cr-sj')`)
	raw, err := os.ReadFile("../database/migrations/032_region_features.up.sql")
	if err != nil {
		t.Fatalf("read migration 032: %v", err)
	}
	mustExec(t, db, string(raw))
	featureRepo := NewAdminFeatureRepo(db)
	if _, err := featureRepo.SetRegionFeature(ctx, "tips", "missing-region", true); !errors.Is(err, ErrNotFound) {
		t.Fatalf("SetRegionFeature missing region err = %v, want ErrNotFound", err)
	}
	set, err := featureRepo.SetRegionFeature(ctx, "tips", "cr-sj", true)
	if err != nil || !set.Enabled || set.RegionID != "cr-sj" || set.FeatureKey != "tips" {
		t.Fatalf("SetRegionFeature = %+v, %v", set, err)
	}
	found, err := featureRepo.FindRegionFeature(ctx, "tips", "cr-sj")
	if err != nil || !found.Enabled {
		t.Fatalf("FindRegionFeature = %+v, %v", found, err)
	}
	again, err := featureRepo.SetRegionFeature(ctx, "tips", "cr-sj", false)
	if err != nil || again.Enabled {
		t.Fatalf("SetRegionFeature upsert = %+v, %v", again, err)
	}
	rows, err := featureRepo.ListRegionFeatures(ctx)
	if err != nil || len(rows) != 1 || rows[0].Enabled {
		t.Fatalf("ListRegionFeatures = %+v, %v", rows, err)
	}
	cleared, err := featureRepo.DeleteRegionFeature(ctx, "tips", "cr-sj")
	if err != nil || !cleared {
		t.Fatalf("DeleteRegionFeature = %v, %v", cleared, err)
	}
	cleared, err = featureRepo.DeleteRegionFeature(ctx, "tips", "cr-sj")
	if err != nil || cleared {
		t.Fatalf("idempotent DeleteRegionFeature = %v, %v", cleared, err)
	}

	// Users: masked-safe admin list/update with optimistic concurrency.
	mustExec(t, db, `CREATE TABLE users (
		id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		email TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '',
		password_hash TEXT NOT NULL DEFAULT 'secret-hash',
		role TEXT NOT NULL DEFAULT 'rider',
		email_verified BOOLEAN NOT NULL DEFAULT FALSE,
		phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
		status TEXT NOT NULL DEFAULT 'active',
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		version BIGINT NOT NULL DEFAULT 1)`)
	mustExec(t, db, `INSERT INTO users (id, email, phone, role, created_at) VALUES
		('10000000-0000-0000-0000-000000000001', 'a@test.com', '+12000000001', 'rider', NOW() - INTERVAL '2 minutes'),
		('10000000-0000-0000-0000-000000000002', 'b@test.com', '+12000000002', 'driver', NOW() - INTERVAL '1 minute')`)
	userRepo := NewUserRepo(db)
	page1, err := userRepo.ListUsersForAdmin(ctx, AdminUserFilter{Limit: 1})
	if err != nil || len(page1.Users) != 1 || page1.NextCursor == "" {
		t.Fatalf("ListUsersForAdmin page1 = %+v, %v", page1, err)
	}
	if page1.Users[0].PasswordHash != "" {
		t.Fatalf("admin user list leaked password hash field")
	}
	page2, err := userRepo.ListUsersForAdmin(ctx, AdminUserFilter{Limit: 1, Cursor: page1.NextCursor})
	if err != nil || len(page2.Users) != 1 || page2.NextCursor != "" ||
		page2.Users[0].ID == page1.Users[0].ID {
		t.Fatalf("ListUsersForAdmin page2 = %+v, %v", page2, err)
	}
	byEmail, err := userRepo.ListUsersForAdmin(ctx, AdminUserFilter{Email: "B@TEST.COM"})
	if err != nil || len(byEmail.Users) != 1 || byEmail.Users[0].Role != "driver" {
		t.Fatalf("ListUsersForAdmin email filter = %+v, %v", byEmail, err)
	}
	if _, err := userRepo.ListUsersForAdmin(ctx, AdminUserFilter{Cursor: "bad-cursor"}); !errors.Is(err, ErrInvalidAdminCursor) {
		t.Fatalf("invalid admin cursor err = %v, want ErrInvalidAdminCursor", err)
	}
	updatedUser, err := userRepo.UpdateAdminUserStatus(ctx, "10000000-0000-0000-0000-000000000001", "suspended", ptrInt64(1))
	if err != nil || updatedUser.Status != "suspended" || updatedUser.Version != 2 || updatedUser.PasswordHash != "" {
		t.Fatalf("UpdateAdminUserStatus = %+v, %v", updatedUser, err)
	}
	if _, err := userRepo.UpdateAdminUserStatus(ctx, "10000000-0000-0000-0000-000000000001", "active", ptrInt64(1)); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale admin user status update err = %v, want ErrConflict", err)
	}
	emailTrue := true
	verified, err := userRepo.UpdateAdminUserVerification(ctx, "10000000-0000-0000-0000-000000000001", &emailTrue, nil, ptrInt64(2))
	if err != nil || !verified.EmailVerified || verified.PhoneVerified || verified.Version != 3 {
		t.Fatalf("UpdateAdminUserVerification = %+v, %v", verified, err)
	}
	adminUser, err := userRepo.FindAdminUserByID(ctx, "10000000-0000-0000-0000-000000000001")
	if err != nil || adminUser.PasswordHash != "" || adminUser.Email != "a@test.com" {
		t.Fatalf("FindAdminUserByID = %+v, %v", adminUser, err)
	}

	// Rides list filters + cursor.
	mustExec(t, db, `CREATE TABLE rides (
		id UUID PRIMARY KEY, rider_id UUID NOT NULL, driver_id UUID,
		status TEXT NOT NULL, fare_region_id TEXT,
		created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL)`)
	mustExec(t, db, `INSERT INTO rides (id, rider_id, status, fare_region_id, created_at, updated_at) VALUES
		('20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'pending', 'cr-sj', NOW() - INTERVAL '2 minutes', NOW()),
		('20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'accepted', 'cr-lc', NOW() - INTERVAL '1 minute', NOW())`)
	rideRepo := NewRideRepo(db)
	ridePage1, err := rideRepo.ListRidesForAdmin(ctx, AdminRideFilter{RegionID: "cr-sj", Limit: 1})
	if err != nil || len(ridePage1.Rides) != 1 || ridePage1.Rides[0].ID != "20000000-0000-0000-0000-000000000001" {
		t.Fatalf("ListRidesForAdmin region = %+v, %v", ridePage1, err)
	}
	ridePage, err := rideRepo.ListRidesForAdmin(ctx, AdminRideFilter{Limit: 1})
	if err != nil || len(ridePage.Rides) != 1 || ridePage.NextCursor == "" {
		t.Fatalf("ListRidesForAdmin page1 = %+v, %v", ridePage, err)
	}
	ridePage2, err := rideRepo.ListRidesForAdmin(ctx, AdminRideFilter{Limit: 1, Cursor: ridePage.NextCursor})
	if err != nil || len(ridePage2.Rides) != 1 || ridePage2.Rides[0].ID == ridePage.Rides[0].ID {
		t.Fatalf("ListRidesForAdmin page2 = %+v, %v", ridePage2, err)
	}

	// Payments/webhooks/reconciliation admin list surfaces.
	mustExec(t, db, `CREATE TABLE payments (
		id UUID PRIMARY KEY, ride_id UUID NOT NULL, rider_id UUID NOT NULL, driver_id UUID,
		kind TEXT NOT NULL, amount_cents BIGINT NOT NULL, currency TEXT NOT NULL,
		status TEXT NOT NULL, failure_reason TEXT NOT NULL DEFAULT '',
		payment_method_id UUID, method_type TEXT NOT NULL DEFAULT '',
		method_brand TEXT NOT NULL DEFAULT '', method_last4 TEXT NOT NULL DEFAULT '',
		provider TEXT NOT NULL DEFAULT '', provider_payment_id TEXT NOT NULL DEFAULT '',
		authorized_at TIMESTAMPTZ, paid_at TIMESTAMPTZ, failed_at TIMESTAMPTZ,
		cancelled_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL)`)
	mustExec(t, db, `INSERT INTO payments (id, ride_id, rider_id, kind, amount_cents, currency, status, provider, provider_payment_id, created_at, updated_at) VALUES
		('30000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'ride_fare', 1250, 'USD', 'paid', 'stripe', 'ch_secret_1', NOW() - INTERVAL '1 minute', NOW()),
		('30000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', 'ride_fare', 900, 'USD', 'failed', 'stripe', 'ch_secret_2', NOW(), NOW())`)
	paymentRepo := NewPaymentDomainRepo(db)
	payments, err := paymentRepo.ListPaymentsForAdmin(ctx, AdminPaymentFilter{Status: "paid", RiderID: "10000000-0000-0000-0000-000000000001"})
	if err != nil || len(payments.Payments) != 1 || payments.Payments[0].ID != "30000000-0000-0000-0000-000000000001" {
		t.Fatalf("ListPaymentsForAdmin = %+v, %v", payments, err)
	}
	mustExec(t, db, `CREATE TABLE payment_webhook_events (
		id UUID PRIMARY KEY, provider TEXT NOT NULL, provider_event_id TEXT NOT NULL,
		event_type TEXT NOT NULL DEFAULT '', payload_hash TEXT NOT NULL DEFAULT '',
		status TEXT NOT NULL DEFAULT 'received', attempts INTEGER NOT NULL DEFAULT 1,
		received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), processed_at TIMESTAMPTZ)`)
	mustExec(t, db, `INSERT INTO payment_webhook_events (id, provider, provider_event_id, status)
		VALUES ('40000000-0000-0000-0000-000000000001', 'stripe', 'evt_1', 'processed')`)
	hooks, err := paymentRepo.ListPaymentWebhooksForAdmin(ctx, AdminWebhookFilter{Provider: "stripe", Status: "processed"})
	if err != nil || len(hooks.Events) != 1 || hooks.Events[0].ProviderEventID != "evt_1" {
		t.Fatalf("ListPaymentWebhooksForAdmin = %+v, %v", hooks, err)
	}
	mustExec(t, db, `CREATE TABLE payment_reconciliation_records (
		id UUID PRIMARY KEY, provider TEXT NOT NULL, batch_id TEXT NOT NULL,
		line_id TEXT NOT NULL, payment_id UUID, attempt_id UUID,
		amount_cents BIGINT NOT NULL, currency TEXT NOT NULL,
		expected_amount_cents BIGINT NOT NULL DEFAULT 0, outcome TEXT NOT NULL,
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
	mustExec(t, db, `INSERT INTO payment_reconciliation_records
		(id, provider, batch_id, line_id, amount_cents, currency, expected_amount_cents, outcome)
		VALUES ('50000000-0000-0000-0000-000000000001', 'stripe', 'batch_1', 'line_1', 1250, 'USD', 1250, 'matched')`)
	recon, err := paymentRepo.ListReconciliationForAdmin(ctx, AdminReconciliationFilter{BatchID: "batch_1", Outcome: "matched"})
	if err != nil || len(recon.Records) != 1 || recon.Records[0].LineID != "line_1" {
		t.Fatalf("ListReconciliationForAdmin = %+v, %v", recon, err)
	}

	// Promotions admin list.
	mustExec(t, db, `CREATE TABLE promotions (
		id UUID PRIMARY KEY, code TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL,
		description TEXT NOT NULL DEFAULT '', region_id TEXT NOT NULL, currency TEXT NOT NULL,
		discount_type TEXT NOT NULL, discount_cents BIGINT NOT NULL DEFAULT 0,
		discount_bps INTEGER NOT NULL DEFAULT 0, max_discount_cents BIGINT NOT NULL DEFAULT 0,
		min_fare_cents BIGINT NOT NULL DEFAULT 0, eligible_vehicle_types TEXT[] NOT NULL DEFAULT '{}',
		new_riders_only BOOLEAN NOT NULL DEFAULT FALSE, effective_from TIMESTAMPTZ NOT NULL,
		effective_to TIMESTAMPTZ, is_active BOOLEAN NOT NULL DEFAULT TRUE, archived_at TIMESTAMPTZ,
		max_redemptions INTEGER NOT NULL DEFAULT 0, per_rider_limit INTEGER NOT NULL DEFAULT 0,
		current_uses INTEGER NOT NULL DEFAULT 0,
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
	mustExec(t, db, `INSERT INTO promotions (id, code, slug, name, region_id, currency, discount_type, discount_cents, effective_from, is_active)
		VALUES ('60000000-0000-0000-0000-000000000001', 'ADMIN5', 'admin5', 'Admin 5', 'cr-sj', 'USD', 'fixed_cents', 500, NOW() - INTERVAL '1 hour', TRUE)`)
	promotionRepo := NewPromotionRepo(db)
	promos, err := promotionRepo.ListPromotionsForAdmin(ctx, AdminPromotionFilter{RegionID: "cr-sj", Code: "admin5"})
	if err != nil || len(promos.Promotions) != 1 || promos.Promotions[0].Code != "ADMIN5" {
		t.Fatalf("ListPromotionsForAdmin = %+v, %v", promos, err)
	}
}

func ptrInt64(v int64) *int64 { return &v }
