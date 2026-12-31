//go:build integration

package repository

import (
	"errors"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
)

const (
	tipITRider   = "a1111111-1111-1111-1111-111111111111"
	tipITRider2  = "a2222222-2222-2222-2222-222222222222"
	tipITMethod  = "a3333333-3333-3333-3333-333333333333"
	tipITMethod2 = "a4444444-4444-4444-4444-444444444444"
	tipITRide    = "a5555555-5555-5555-5555-555555555555"
	tipITRide2   = "a6666666-6666-6666-6666-666666666666"
)

func setupTipSchema(t *testing.T) *sqlx.DB {
	t.Helper()
	admin := connectPG(t)
	schema := fmt.Sprintf("tip_it_%d", time.Now().UnixNano())
	mustExec(t, admin, "CREATE SCHEMA "+schema)
	t.Cleanup(func() { _, _ = admin.Exec("DROP SCHEMA IF EXISTS " + schema + " CASCADE") })

	dsn := config.Load().DatabaseURL() + "&search_path=" + schema + ",public"
	db := connectDSN(t, dsn)
	mustExec(t, db, `CREATE TABLE users (id UUID PRIMARY KEY)`)
	mustExec(t, db, `CREATE TABLE rider_payment_methods (
		id UUID PRIMARY KEY,
		rider_id UUID NOT NULL REFERENCES users(id),
		method_type TEXT NOT NULL DEFAULT 'card',
		brand TEXT NOT NULL DEFAULT '',
		last4 TEXT NOT NULL DEFAULT ''
	)`)
	mustExec(t, db, `CREATE TABLE rides (
		id UUID PRIMARY KEY,
		rider_id UUID NOT NULL REFERENCES users(id),
		status TEXT NOT NULL,
		fare_currency TEXT,
		payment_method_type TEXT NOT NULL DEFAULT 'card'
	)`)
	mustExec(t, db, `CREATE TABLE ride_tips (
		id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
		ride_id UUID NOT NULL UNIQUE REFERENCES rides(id) ON DELETE CASCADE,
		rider_id UUID NOT NULL REFERENCES users(id),
		payment_method_id UUID REFERENCES rider_payment_methods(id) ON DELETE SET NULL,
		amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
		currency TEXT NOT NULL DEFAULT 'USD',
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `INSERT INTO users (id) VALUES ($1), ($2)`, tipITRider, tipITRider2)
	mustExec(t, db, `INSERT INTO rider_payment_methods (id, rider_id) VALUES ($1, $2), ($3, $2)`,
		tipITMethod, tipITRider, tipITMethod2)
	mustExec(t, db, `INSERT INTO rides (id, rider_id, status, fare_currency) VALUES ($1, $2, 'completed', 'USD'), ($3, $2, 'completed', 'USD')`,
		tipITRide, tipITRider, tipITRide2)
	ddl, err := os.ReadFile("../database/migrations/035_payment_domain_model.up.sql")
	if err != nil {
		t.Fatalf("read migration 035: %v", err)
	}
	mustExec(t, db, string(ddl))
	return db
}

func TestTipRepoReplayReturnsStoredTipBeforeMethodValidation(t *testing.T) {
	db := setupTipSchema(t)
	repo := NewTipRepo(db)

	methodID := tipITMethod
	created, first, err := repo.CreateTip(&model.RideTip{
		RideID: tipITRide, RiderID: tipITRider, PaymentMethodID: &methodID, AmountCents: 500,
	})
	if err != nil {
		t.Fatalf("create tip: %v", err)
	}
	if !first {
		t.Fatalf("first CreateTip created = false, want true")
	}
	if created.AmountCents != 500 || created.Currency != "USD" || created.PaymentID == nil {
		t.Fatalf("created tip = %+v, want amount_cents 500 USD with payment obligation", created)
	}
	var ledgerCount int
	var ledgerKey, ledgerActor string
	if err := db.Get(&ledgerCount, `SELECT COUNT(*) FROM payment_ledger_entries WHERE ride_id=$1 AND entry_type='tip'`, tipITRide); err != nil {
		t.Fatalf("count tip ledger: %v", err)
	}
	if err := db.Get(&ledgerKey, `SELECT idempotency_key FROM payment_ledger_entries WHERE ride_id=$1 AND entry_type='tip'`, tipITRide); err != nil {
		t.Fatalf("read tip ledger key: %v", err)
	}
	if err := db.Get(&ledgerActor, `SELECT actor FROM payment_ledger_entries WHERE ride_id=$1 AND entry_type='tip'`, tipITRide); err != nil {
		t.Fatalf("read tip ledger actor: %v", err)
	}
	if ledgerCount != 1 || ledgerKey != "tip:"+tipITRide || ledgerActor != tipITRider {
		t.Fatalf("tip ledger = count:%d key:%q actor:%q, want canonical single tip entry", ledgerCount, ledgerKey, ledgerActor)
	}
	mustExec(t, db, `DELETE FROM rider_payment_methods WHERE id = $1`, tipITMethod)

	replay, replayed, err := repo.CreateTip(&model.RideTip{
		RideID: tipITRide, RiderID: tipITRider, PaymentMethodID: &methodID, AmountCents: 900,
	})
	if err != nil {
		t.Fatalf("replay after method delete: %v", err)
	}
	if replayed {
		t.Fatalf("replay CreateTip created = true, want false")
	}
	if replay.ID != created.ID || replay.AmountCents != created.AmountCents {
		t.Fatalf("replay = %+v, want stored tip %+v", replay, created)
	}
}

func TestTipRepoConcurrentPaymentMethodDeleteMapsToPaymentMethodNotFound(t *testing.T) {
	db := setupTipSchema(t)
	repo := NewTipRepo(db)

	// A BEFORE INSERT trigger deletes the payment method inside the same
	// transaction after the repository's EXISTS check passed, reproducing the
	// concurrent-delete FK race deterministically.
	mustExec(t, db, `
		CREATE FUNCTION delete_tip_method_before_insert() RETURNS trigger AS $$
		BEGIN
			DELETE FROM rider_payment_methods WHERE id = NEW.payment_method_id;
			RETURN NEW;
		END;
		$$ LANGUAGE plpgsql;
		CREATE TRIGGER trg_delete_tip_method_before_insert
			BEFORE INSERT ON ride_tips
			FOR EACH ROW EXECUTE FUNCTION delete_tip_method_before_insert();`)

	methodID := tipITMethod2
	_, _, err := repo.CreateTip(&model.RideTip{
		RideID: tipITRide2, RiderID: tipITRider, PaymentMethodID: &methodID, AmountCents: 500,
	})
	if !errors.Is(err, ErrPaymentMethodNotFound) {
		t.Fatalf("FK race error = %v, want ErrPaymentMethodNotFound", err)
	}
}

func TestTipRepoRejectsCashRideWithoutObligation(t *testing.T) {
	db := setupTipSchema(t)
	repo := NewTipRepo(db)
	mustExec(t, db, `UPDATE rides SET payment_method_type = 'cash', fare_currency = 'USD' WHERE id = $1`, tipITRide)
	mustExec(t, db, `UPDATE rides SET payment_method_type = 'wallet', fare_currency = 'USD' WHERE id = $1`, tipITRide2)

	methodID := tipITMethod
	_, _, err := repo.CreateTip(&model.RideTip{
		RideID: tipITRide, RiderID: tipITRider, PaymentMethodID: &methodID, AmountCents: 500,
	})
	if !errors.Is(err, ErrConflict) || !errors.Is(err, ErrCashPaymentOperationDenied) {
		t.Fatalf("cash ride tip error = %v, want ErrConflict + ErrCashPaymentOperationDenied", err)
	}
	var tipCount, paymentCount, ledgerCount int
	if err := db.Get(&tipCount, `SELECT COUNT(*) FROM ride_tips WHERE ride_id = $1`, tipITRide); err != nil {
		t.Fatalf("count cash tips: %v", err)
	}
	if err := db.Get(&paymentCount, `SELECT COUNT(*) FROM payments WHERE ride_id = $1 AND kind = 'tip'`, tipITRide); err != nil {
		t.Fatalf("count cash tip obligations: %v", err)
	}
	if err := db.Get(&ledgerCount, `SELECT COUNT(*) FROM payment_ledger_entries WHERE ride_id = $1 AND entry_type = 'tip'`, tipITRide); err != nil {
		t.Fatalf("count cash tip ledger entries: %v", err)
	}
	if tipCount != 0 || paymentCount != 0 || ledgerCount != 0 {
		t.Fatalf("cash ride tip wrote rows: tips=%d obligations=%d ledger=%d, want 0", tipCount, paymentCount, ledgerCount)
	}

	// Wallet rides remain eligible and create the canonical obligation + ledger.
	walletMethodID := tipITMethod2
	walletTip, created, err := repo.CreateTip(&model.RideTip{
		RideID: tipITRide2, RiderID: tipITRider, PaymentMethodID: &walletMethodID, AmountCents: 500,
	})
	if err != nil {
		t.Fatalf("wallet ride tip: %v", err)
	}
	if !created || walletTip.PaymentID == nil || walletTip.AmountCents != 500 {
		t.Fatalf("wallet tip = %+v created=%v, want canonical obligation tip", walletTip, created)
	}
}
