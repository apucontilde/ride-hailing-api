//go:build integration

package repository

import (
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"
)

type paymentMethodRowState struct {
	IsDefault bool  `db:"is_default"`
	Version   int64 `db:"version"`
}

func loadPaymentMethodState(t *testing.T, db *sqlx.DB, id string) paymentMethodRowState {
	t.Helper()
	var state paymentMethodRowState
	if err := db.Get(&state, `SELECT is_default, version FROM rider_payment_methods WHERE id = $1`, id); err != nil {
		t.Fatalf("load payment method state %s: %v", id, err)
	}
	return state
}

func countRiderDefaultMethods(t *testing.T, db *sqlx.DB, riderID string) int {
	t.Helper()
	var count int
	if err := db.Get(&count, `SELECT COUNT(*) FROM rider_payment_methods WHERE rider_id = $1 AND is_default`, riderID); err != nil {
		t.Fatalf("count default payment methods: %v", err)
	}
	return count
}

func TestSetDefaultPaymentMethodMovesSingleDefaultAndBumpsChangedRows(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	repo := NewPaymentMethodRepo(db)

	// Establish deterministic newest-first ordering: method2 newer than method1.
	mustExec(t, db, `UPDATE rider_payment_methods SET created_at = $1 WHERE id = $2`,
		time.Now().Add(-time.Hour), paymentITMethod)

	list, err := repo.ListByRider(paymentITRider)
	if err != nil {
		t.Fatalf("initial list: %v", err)
	}
	if len(list) != 2 || list[0].ID != paymentITMethod2 || list[1].ID != paymentITMethod {
		t.Fatalf("initial list order = %+v, want newest method2 then method1", list)
	}
	for _, pm := range list {
		if pm.IsDefault {
			t.Fatalf("new method unexpectedly default: %+v", pm)
		}
	}

	// A -> default.
	updated, err := repo.SetDefaultPaymentMethod(paymentITRider, paymentITMethod)
	if err != nil {
		t.Fatalf("set default A: %v", err)
	}
	if updated.ID != paymentITMethod || !updated.IsDefault {
		t.Fatalf("set default A returned %+v, want A with is_default=true", updated)
	}
	if got := loadPaymentMethodState(t, db, paymentITMethod); !got.IsDefault || got.Version != 2 {
		t.Fatalf("A state = %+v, want default version 2", got)
	}
	if got := loadPaymentMethodState(t, db, paymentITMethod2); got.IsDefault || got.Version != 1 {
		t.Fatalf("B state after A default = %+v, want non-default version 1", got)
	}
	if got := countRiderDefaultMethods(t, db, paymentITRider); got != 1 {
		t.Fatalf("default count after A = %d, want 1", got)
	}

	// B -> default: atomically demotes A and promotes B, bumping both rows.
	updatedB, err := repo.SetDefaultPaymentMethod(paymentITRider, paymentITMethod2)
	if err != nil {
		t.Fatalf("set default B: %v", err)
	}
	if updatedB.ID != paymentITMethod2 || !updatedB.IsDefault {
		t.Fatalf("set default B returned %+v, want B with is_default=true", updatedB)
	}
	if got := loadPaymentMethodState(t, db, paymentITMethod); got.IsDefault || got.Version != 3 {
		t.Fatalf("A state after B default = %+v, want demoted version 3", got)
	}
	if got := loadPaymentMethodState(t, db, paymentITMethod2); !got.IsDefault || got.Version != 2 {
		t.Fatalf("B state after B default = %+v, want default version 2", got)
	}
	if got := countRiderDefaultMethods(t, db, paymentITRider); got != 1 {
		t.Fatalf("default count after B = %d, want 1", got)
	}

	list, err = repo.ListByRider(paymentITRider)
	if err != nil {
		t.Fatalf("list after B default: %v", err)
	}
	defaults := 0
	for _, pm := range list {
		if pm.IsDefault {
			defaults++
			if pm.ID != paymentITMethod2 {
				t.Fatalf("unexpected default method %s, want B", pm.ID)
			}
		}
	}
	if defaults != 1 {
		t.Fatalf("list defaults = %d, want exactly 1 (B)", defaults)
	}

	// Repeating the already-default target is an idempotent no-op with no extra
	// version bump on either row.
	repeat, err := repo.SetDefaultPaymentMethod(paymentITRider, paymentITMethod2)
	if err != nil {
		t.Fatalf("repeat set default B: %v", err)
	}
	if repeat.ID != paymentITMethod2 || !repeat.IsDefault {
		t.Fatalf("repeat returned %+v, want B default", repeat)
	}
	if got := loadPaymentMethodState(t, db, paymentITMethod); got.Version != 3 {
		t.Fatalf("A version bumped on repeat: %+v, want 3", got)
	}
	if got := loadPaymentMethodState(t, db, paymentITMethod2); got.Version != 2 {
		t.Fatalf("B version bumped on repeat: %+v, want 2", got)
	}

	// Another rider's method and an unknown id both answer ErrNotFound and do
	// not disturb the existing default.
	otherMethodID := "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
	mustExec(t, db, `INSERT INTO rider_payment_methods (id, rider_id, method_type, brand, last4)
		VALUES ($1, $2, 'card', 'visa', '1111')`, otherMethodID, paymentITRider2)
	if _, err := repo.SetDefaultPaymentMethod(paymentITRider, otherMethodID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("set foreign method default error = %v, want ErrNotFound", err)
	}
	if _, err := repo.SetDefaultPaymentMethod(paymentITRider, "99999999-9999-9999-9999-999999999999"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("set unknown method default error = %v, want ErrNotFound", err)
	}
	if got := loadPaymentMethodState(t, db, paymentITMethod2); !got.IsDefault || got.Version != 2 {
		t.Fatalf("foreign/unknown attempt changed B state: %+v", got)
	}

	// List stays rider-scoped.
	otherList, err := repo.ListByRider(paymentITRider2)
	if err != nil {
		t.Fatalf("other rider list: %v", err)
	}
	if len(otherList) != 1 || otherList[0].ID != otherMethodID || otherList[0].IsDefault {
		t.Fatalf("other rider list = %+v, want only own non-default method", otherList)
	}
}

func TestDeleteDefaultPaymentMethodClearsDefaultAndKeepsConflictRules(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)
	repo := NewPaymentMethodRepo(db)

	if _, err := repo.SetDefaultPaymentMethod(paymentITRider, paymentITMethod); err != nil {
		t.Fatalf("set default A: %v", err)
	}
	if err := repo.DeletePaymentMethod(paymentITRider, paymentITMethod); err != nil {
		t.Fatalf("delete default A: %v", err)
	}
	if got := countRiderDefaultMethods(t, db, paymentITRider); got != 0 {
		t.Fatalf("default count after deleting default = %d, want 0", got)
	}
	list, err := repo.ListByRider(paymentITRider)
	if err != nil {
		t.Fatalf("list after delete default: %v", err)
	}
	if len(list) != 1 || list[0].ID != paymentITMethod2 || list[0].IsDefault {
		t.Fatalf("list after delete default = %+v, want remaining B non-default", list)
	}

	// Deleting an in-use default still conflicts and leaves the row/default intact.
	if _, err := repo.SetDefaultPaymentMethod(paymentITRider, paymentITMethod2); err != nil {
		t.Fatalf("set default B: %v", err)
	}
	seedPaymentRide(t, db, paymentITRide1, paymentITRider, paymentITMethod2, "pending", "pending", 12.5)
	if err := repo.DeletePaymentMethod(paymentITRider, paymentITMethod2); !errors.Is(err, ErrConflict) {
		t.Fatalf("delete in-use default error = %v, want ErrConflict", err)
	}
	if got := loadPaymentMethodState(t, db, paymentITMethod2); !got.IsDefault {
		t.Fatalf("in-use default was cleared by conflicting delete: %+v", got)
	}
	mustExec(t, db, `UPDATE rides SET status='completed', payment_status='paid' WHERE id=$1`, paymentITRide1)
	if err := repo.DeletePaymentMethod(paymentITRider, paymentITMethod2); err != nil {
		t.Fatalf("delete settled default B: %v", err)
	}
	if got := countRiderDefaultMethods(t, db, paymentITRider); got != 0 {
		t.Fatalf("default count after deleting settled default = %d, want 0", got)
	}
}

func TestSetDefaultPaymentMethodConcurrentSerialization(t *testing.T) {
	t.Run("concurrent set-default different targets leaves exactly one default", func(t *testing.T) {
		db := setupPaymentSchema(t)
		seedPaymentActors(t, db)
		repo := NewPaymentMethodRepo(db)

		for i := 0; i < 5; i++ {
			start := make(chan struct{})
			errs := make([]error, 2)
			var wg sync.WaitGroup
			wg.Add(2)
			go func() {
				defer wg.Done()
				<-start
				_, errs[0] = repo.SetDefaultPaymentMethod(paymentITRider, paymentITMethod)
			}()
			go func() {
				defer wg.Done()
				<-start
				_, errs[1] = repo.SetDefaultPaymentMethod(paymentITRider, paymentITMethod2)
			}()
			close(start)
			done := make(chan struct{})
			go func() { wg.Wait(); close(done) }()
			select {
			case <-done:
			case <-time.After(10 * time.Second):
				t.Fatal("concurrent set-default deadlocked")
			}
			for idx, err := range errs {
				if err != nil {
					t.Fatalf("iteration %d worker %d: unexpected error %v", i, idx, err)
				}
			}
			if got := countRiderDefaultMethods(t, db, paymentITRider); got != 1 {
				t.Fatalf("iteration %d default count = %d, want exactly 1", i, got)
			}
			a := loadPaymentMethodState(t, db, paymentITMethod)
			b := loadPaymentMethodState(t, db, paymentITMethod2)
			if a.IsDefault == b.IsDefault {
				t.Fatalf("iteration %d defaults = (%v,%v), want exactly one true", i, a.IsDefault, b.IsDefault)
			}
		}
	})

	t.Run("concurrent set-default and delete serialize without deadlock or violation", func(t *testing.T) {
		db := setupPaymentSchema(t)
		seedPaymentActors(t, db)
		repo := NewPaymentMethodRepo(db)

		for i := 0; i < 5; i++ {
			methodID := fmt.Sprintf("bbbbbbbb-bbbb-bbbb-bbbb-%012d", i+1)
			mustExec(t, db, `INSERT INTO rider_payment_methods (id, rider_id, method_type, brand, last4)
				VALUES ($1, $2, 'card', 'visa', '4242')`, methodID, paymentITRider)

			start := make(chan struct{})
			var (
				setErr    error
				deleteErr error
				wg        sync.WaitGroup
			)
			wg.Add(2)
			go func() {
				defer wg.Done()
				<-start
				_, setErr = repo.SetDefaultPaymentMethod(paymentITRider, methodID)
			}()
			go func() {
				defer wg.Done()
				<-start
				deleteErr = repo.DeletePaymentMethod(paymentITRider, methodID)
			}()
			close(start)
			done := make(chan struct{})
			go func() { wg.Wait(); close(done) }()
			select {
			case <-done:
			case <-time.After(10 * time.Second):
				t.Fatal("set-default-vs-delete race deadlocked")
			}
			if deleteErr != nil {
				t.Fatalf("iteration %d delete error = %v, want nil (unreferenced method)", i, deleteErr)
			}
			if setErr != nil && !errors.Is(setErr, ErrNotFound) {
				t.Fatalf("iteration %d set-default error = %v, want nil or ErrNotFound", i, setErr)
			}
			var exists bool
			if err := db.Get(&exists, `SELECT EXISTS(SELECT 1 FROM rider_payment_methods WHERE id = $1)`, methodID); err != nil {
				t.Fatalf("iteration %d check method exists: %v", i, err)
			}
			if exists {
				t.Fatalf("iteration %d deleted method still exists", i)
			}
			if got := countRiderDefaultMethods(t, db, paymentITRider); got != 0 {
				t.Fatalf("iteration %d default count = %d, want 0 after deleted default", i, got)
			}
		}
	})
}

func TestPartialUniqueIndexRejectsSecondDefaultPerRider(t *testing.T) {
	db := setupPaymentSchema(t)
	seedPaymentActors(t, db)

	mustExec(t, db, `UPDATE rider_payment_methods SET is_default = TRUE WHERE id = $1`, paymentITMethod)
	if _, err := db.Exec(`UPDATE rider_payment_methods SET is_default = TRUE WHERE id = $1`, paymentITMethod2); err == nil {
		t.Fatal("second default update for same rider must violate ux_rider_payment_methods_one_default")
	}
	if _, err := db.Exec(`INSERT INTO rider_payment_methods (id, rider_id, method_type, brand, last4, is_default)
		VALUES ('cccccccc-cccc-cccc-cccc-cccccccccccc', $1, 'card', 'visa', '1111', TRUE)`, paymentITRider); err == nil {
		t.Fatal("second default insert for same rider must violate ux_rider_payment_methods_one_default")
	}
	// The rejected writes did not disturb the original default.
	if got := countRiderDefaultMethods(t, db, paymentITRider); got != 1 {
		t.Fatalf("default count after rejected writes = %d, want 1", got)
	}
	if got := loadPaymentMethodState(t, db, paymentITMethod2); got.IsDefault {
		t.Fatalf("rejected update left method2 default: %+v", got)
	}
	// A different rider may have their own single default.
	mustExec(t, db, `INSERT INTO rider_payment_methods (id, rider_id, method_type, brand, last4, is_default)
		VALUES ('dddddddd-dddd-dddd-dddd-dddddddddddd', $1, 'card', 'visa', '2222', TRUE)`, paymentITRider2)
	if got := countRiderDefaultMethods(t, db, paymentITRider2); got != 1 {
		t.Fatalf("other rider default count = %d, want 1", got)
	}
}
