package testutil

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

const (
	mockCashConfirmRider  = "rider-cash-confirm"
	mockCashConfirmDriver = "driver-cash-confirm"
)

func newMockCashConfirmFixture(t *testing.T, fare float64, amountCents int64) (*MockPaymentDomainRepo, *MockRideRepo, *MockEarningsRepo, *model.Ride) {
	t.Helper()
	return newMockCashConfirmFixtureCurrency(t, "USD", fare, amountCents)
}

func newMockCashConfirmFixtureCurrency(t *testing.T, currency string, fare float64, amountCents int64) (*MockPaymentDomainRepo, *MockRideRepo, *MockEarningsRepo, *model.Ride) {
	t.Helper()
	rideRepo := NewMockRideRepo()
	earningsRepo := NewMockEarningsRepo()
	domain := NewMockPaymentDomainRepo()
	domain.SetConfirmCashLinks(rideRepo, earningsRepo)
	driverID := mockCashConfirmDriver
	ride := &model.Ride{
		RiderID:           mockCashConfirmRider,
		DriverID:          &driverID,
		PickupLat:         9.93,
		PickupLng:         -84.08,
		DropoffLat:        9.94,
		DropoffLng:        -84.07,
		PaymentMethodType: model.PaymentMethodTypeCash,
		PaymentStatus:     model.PaymentStatusPending,
		TotalFare:         fare,
		FareCurrency:      &currency,
	}
	if err := rideRepo.CreateRide(ride); err != nil {
		t.Fatalf("seed cash ride: %v", err)
	}
	if err := rideRepo.UpdateRideStatus(ride.ID, "completed", nil); err != nil {
		t.Fatalf("complete cash ride: %v", err)
	}
	if amountCents > 0 {
		earningsRepo.CreditCash(mockCashConfirmDriver, ride.ID, amountCents)
	}
	return domain, rideRepo, earningsRepo, ride
}

func seedMockCashObligation(t *testing.T, domain *MockPaymentDomainRepo, ride *model.Ride, amountCents int64) *model.Payment {
	t.Helper()
	currency := "USD"
	if ride.FareCurrency != nil {
		currency = *ride.FareCurrency
	}
	payment, err := domain.EnsureRideObligation(context.Background(), repository.EnsurePaymentRequest{
		RideID: ride.ID, RiderID: ride.RiderID, DriverID: ride.DriverID,
		MethodType: model.PaymentMethodTypeCash, Kind: model.PaymentKindRideFare,
		AmountCents: amountCents, Currency: currency,
	})
	if err != nil || payment == nil {
		t.Fatalf("seed obligation: payment=%+v err=%v", payment, err)
	}
	return payment
}

func TestMockConfirmCashReplayIgnoresExpectedVersionAndVerifiesPaidState(t *testing.T) {
	ctx := context.Background()
	domain, rideRepo, earningsRepo, ride := newMockCashConfirmFixture(t, 12.5, 1250)
	before, err := rideRepo.FindByID(ride.ID)
	if err != nil {
		t.Fatalf("load ride: %v", err)
	}
	confirmed, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
		RideID: ride.ID, DriverID: mockCashConfirmDriver, ExpectedVersion: &before.Version,
	})
	if err != nil {
		t.Fatalf("confirm cash: %v", err)
	}
	if confirmed.AlreadyPaid || confirmed.Ride.Version != before.Version+1 {
		t.Fatalf("confirmation result = %+v, want version %d", confirmed, before.Version+1)
	}

	// A retry carrying the pre-transition expected_version must still replay
	// idempotently without bumping the ride or invoking hooks.
	staleVersion := before.Version
	replayHooks := 0
	replay, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
		RideID: ride.ID, DriverID: mockCashConfirmDriver, ExpectedVersion: &staleVersion,
		Hooks: repository.CashConfirmationHooks{
			EnqueueOutbox: func(context.Context, *sqlx.Tx, repository.CashConfirmationInfo) error {
				replayHooks++
				return nil
			},
		},
	})
	if err != nil {
		t.Fatalf("replay: %v", err)
	}
	if !replay.AlreadyPaid || replay.Ride.Version != before.Version+1 || replayHooks != 0 {
		t.Fatalf("replay = %+v hooks=%d, want already-paid unchanged version and no hooks", replay, replayHooks)
	}

	payment, err := domain.FindPaymentByRide(ctx, ride.ID, model.PaymentKindRideFare)
	if err != nil {
		t.Fatalf("load payment: %v", err)
	}
	saved := *payment
	if saved.PaidAt == nil {
		t.Fatal("confirmed payment has nil paid_at")
	}

	// Replay verification must reject a confirmed earning assigned to a
	// different driver, pending payment status, missing paid_at, and a paid_at
	// that disagrees with the ride.
	earningsRepo.mu.Lock()
	earningsRepo.rows[0].DriverID = "other-driver"
	earningsRepo.mu.Unlock()
	if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
		RideID: ride.ID, DriverID: mockCashConfirmDriver,
	}); !errors.Is(err, repository.ErrCashPaymentInconsistent) {
		t.Fatalf("replay with wrong-driver earning error = %v, want ErrCashPaymentInconsistent", err)
	}
	earningsRepo.mu.Lock()
	earningsRepo.rows[0].DriverID = mockCashConfirmDriver
	earningsRepo.mu.Unlock()

	domain.mu.Lock()
	domain.payments[payment.ID].Status = model.PaymentDomainStatusPending
	domain.mu.Unlock()
	if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
		RideID: ride.ID, DriverID: mockCashConfirmDriver,
	}); !errors.Is(err, repository.ErrCashPaymentInconsistent) {
		t.Fatalf("replay with pending obligation error = %v, want ErrCashPaymentInconsistent", err)
	}

	domain.mu.Lock()
	domain.payments[payment.ID].Status = model.PaymentDomainStatusPaid
	domain.payments[payment.ID].PaidAt = nil
	domain.mu.Unlock()
	if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
		RideID: ride.ID, DriverID: mockCashConfirmDriver,
	}); !errors.Is(err, repository.ErrCashPaymentInconsistent) {
		t.Fatalf("replay with missing payment paid_at error = %v, want ErrCashPaymentInconsistent", err)
	}

	otherPaidAt := saved.PaidAt.Add(time.Minute)
	domain.mu.Lock()
	domain.payments[payment.ID].PaidAt = &otherPaidAt
	domain.mu.Unlock()
	if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
		RideID: ride.ID, DriverID: mockCashConfirmDriver,
	}); !errors.Is(err, repository.ErrCashPaymentInconsistent) {
		t.Fatalf("replay with mismatched paid_at error = %v, want ErrCashPaymentInconsistent", err)
	}
}

func TestMockConfirmCashRollsBackEveryFailurePath(t *testing.T) {
	ctx := context.Background()

	t.Run("stale expected version after writes rolls back all stores", func(t *testing.T) {
		domain, rideRepo, earningsRepo, ride := newMockCashConfirmFixture(t, 12.5, 1250)
		payment := seedMockCashObligation(t, domain, ride, 1250)
		before, _ := rideRepo.FindByID(ride.ID)
		stale := before.Version - 1
		hooksCalled := 0
		_, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
			RideID: ride.ID, DriverID: mockCashConfirmDriver, ExpectedVersion: &stale,
			Hooks: repository.CashConfirmationHooks{
				EnqueueOutbox: func(context.Context, *sqlx.Tx, repository.CashConfirmationInfo) error {
					hooksCalled++
					return nil
				},
				RecordAudit: func(context.Context, *sqlx.Tx, repository.CashConfirmationInfo) error {
					hooksCalled++
					return nil
				},
			},
		})
		if !errors.Is(err, repository.ErrStaleVersion) || !errors.Is(err, repository.ErrConflict) {
			t.Fatalf("stale expected version error = %v, want stale + conflict", err)
		}
		if hooksCalled != 0 {
			t.Fatalf("hooks called = %d before guarded ride write, want 0", hooksCalled)
		}
		assertMockCashConfirmState(t, domain, rideRepo, earningsRepo, ride.ID, before.Version, 0)
		stored, err := domain.FindPaymentByRide(ctx, ride.ID, model.PaymentKindRideFare)
		if err != nil || stored.ID != payment.ID || stored.Status != model.PaymentDomainStatusPending || stored.PaidAt != nil {
			t.Fatalf("payment after rollback = %+v err=%v, want pending without paid_at", stored, err)
		}
		if entries, _ := domain.ListLedgerEntries(ctx, payment.ID); len(entries) != 0 {
			t.Fatalf("ledger after rollback = %+v, want empty", entries)
		}
	})

	t.Run("hook failure rolls back existing payment and ensured obligation paths", func(t *testing.T) {
		for _, ensureObligation := range []bool{false, true} {
			name := "ensured-obligation"
			if ensureObligation {
				name = "existing-obligation"
			}
			t.Run(name, func(t *testing.T) {
				domain, rideRepo, earningsRepo, ride := newMockCashConfirmFixture(t, 12.5, 1250)
				var seeded *model.Payment
				if ensureObligation {
					seeded = seedMockCashObligation(t, domain, ride, 1250)
				}
				before, _ := rideRepo.FindByID(ride.ID)
				hookErr := errors.New("audit write failed")
				order := []string{}
				_, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
					RideID: ride.ID, DriverID: mockCashConfirmDriver, Now: time.Now().UTC(),
					Hooks: repository.CashConfirmationHooks{
						EnqueueOutbox: func(context.Context, *sqlx.Tx, repository.CashConfirmationInfo) error {
							order = append(order, "outbox")
							return nil
						},
						RecordAudit: func(context.Context, *sqlx.Tx, repository.CashConfirmationInfo) error {
							order = append(order, "audit")
							return hookErr
						},
					},
				})
				if !errors.Is(err, hookErr) {
					t.Fatalf("hook failure error = %v, want hook error", err)
				}
				if len(order) != 2 || order[0] != "outbox" || order[1] != "audit" {
					t.Fatalf("hook order = %v, want outbox then audit", order)
				}
				assertMockCashConfirmState(t, domain, rideRepo, earningsRepo, ride.ID, before.Version, 0)
				stored, err := domain.FindPaymentByRide(ctx, ride.ID, model.PaymentKindRideFare)
				if ensureObligation {
					if err != nil || stored.ID != seeded.ID || stored.Status != model.PaymentDomainStatusPending || stored.PaidAt != nil {
						t.Fatalf("pre-seeded payment after hook rollback = %+v err=%v, want pending unchanged", stored, err)
					}
				} else if !errors.Is(err, repository.ErrNotFound) {
					t.Fatalf("ensured obligation survived hook rollback: payment=%+v err=%v", stored, err)
				}
			})
		}
	})

	t.Run("zero fare hook failure rolls back ride", func(t *testing.T) {
		domain, rideRepo, earningsRepo, ride := newMockCashConfirmFixture(t, 0, 0)
		before, _ := rideRepo.FindByID(ride.ID)
		hookErr := errors.New("audit write failed")
		calls := 0
		_, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
			RideID: ride.ID, DriverID: mockCashConfirmDriver, Now: time.Now().UTC(),
			Hooks: repository.CashConfirmationHooks{
				RecordAudit: func(context.Context, *sqlx.Tx, repository.CashConfirmationInfo) error {
					calls++
					return hookErr
				},
			},
		})
		if !errors.Is(err, hookErr) || calls != 1 {
			t.Fatalf("zero fare hook error = %v calls=%d, want hook error once", err, calls)
		}
		after, _ := rideRepo.FindByID(ride.ID)
		if after.PaymentStatus != model.PaymentStatusPending || after.PaymentPaidAt != nil || after.Version != before.Version {
			t.Fatalf("ride after zero-fare hook rollback = %+v, want pending/version %d", after, before.Version)
		}
		if _, _, ok := earningsRepo.CashEarningStatus(mockCashConfirmDriver, ride.ID); ok {
			t.Fatal("zero fare rollback created an earning row")
		}
	})
}

func TestMockConfirmCashHooksRunAfterWritesAndCommitOnce(t *testing.T) {
	ctx := context.Background()
	domain, rideRepo, earningsRepo, ride := newMockCashConfirmFixture(t, 12.5, 1250)
	payment := seedMockCashObligation(t, domain, ride, 1250)
	before, _ := rideRepo.FindByID(ride.ID)
	now := time.Date(2026, 12, 30, 10, 0, 0, 0, time.UTC)
	order := []string{}
	checkWrites := func(stage string) {
		t.Helper()
		liveRide, err := rideRepo.FindByID(ride.ID)
		if err != nil || liveRide.PaymentStatus != model.PaymentStatusPaid || liveRide.Version != before.Version+1 {
			t.Fatalf("%s: ride = %+v err=%v, want paid version %d", stage, liveRide, err, before.Version+1)
		}
		livePayment, err := domain.FindPaymentByRide(ctx, ride.ID, model.PaymentKindRideFare)
		if err != nil || livePayment.Status != model.PaymentDomainStatusPaid || livePayment.PaidAt == nil {
			t.Fatalf("%s: payment = %+v err=%v, want paid with paid_at", stage, livePayment, err)
		}
		if entries, _ := domain.ListLedgerEntries(ctx, payment.ID); len(entries) != 1 {
			t.Fatalf("%s: ledger = %+v, want one capture", stage, entries)
		}
		if status, settlement, ok := earningsRepo.CashEarningStatus(mockCashConfirmDriver, ride.ID); !ok || status != "confirmed" || settlement != model.SettlementTypeCash {
			t.Fatalf("%s: earning = %q/%q ok=%v, want confirmed cash", stage, status, settlement, ok)
		}
	}
	var enqueued, audited repository.CashConfirmationInfo
	result, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
		RideID: ride.ID, DriverID: mockCashConfirmDriver, Now: now,
		Hooks: repository.CashConfirmationHooks{
			EnqueueOutbox: func(_ context.Context, _ *sqlx.Tx, info repository.CashConfirmationInfo) error {
				order = append(order, "outbox")
				enqueued = info
				checkWrites("outbox")
				return nil
			},
			RecordAudit: func(_ context.Context, _ *sqlx.Tx, info repository.CashConfirmationInfo) error {
				order = append(order, "audit")
				audited = info
				checkWrites("audit")
				return nil
			},
		},
	})
	if err != nil {
		t.Fatalf("confirm cash: %v", err)
	}
	if result.AlreadyPaid || result.PaymentID != payment.ID || result.Ride.Version != before.Version+1 {
		t.Fatalf("result = %+v, want payment %s version %d", result, payment.ID, before.Version+1)
	}
	if len(order) != 2 || order[0] != "outbox" || order[1] != "audit" {
		t.Fatalf("hook order = %v, want outbox then audit", order)
	}
	wantInfo := repository.CashConfirmationInfo{
		RideID: ride.ID, PaymentID: payment.ID, DriverID: mockCashConfirmDriver,
		AmountCents: 1250, Currency: "USD",
	}
	if enqueued != wantInfo || audited != wantInfo {
		t.Fatalf("hook info outbox=%+v audit=%+v, want %+v", enqueued, audited, wantInfo)
	}

	// Replay never invokes hooks or appends a second ledger/earning change.
	replayCalls := 0
	replay, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
		RideID: ride.ID, DriverID: mockCashConfirmDriver,
		Hooks: repository.CashConfirmationHooks{
			EnqueueOutbox: func(context.Context, *sqlx.Tx, repository.CashConfirmationInfo) error {
				replayCalls++
				return nil
			},
			RecordAudit: func(context.Context, *sqlx.Tx, repository.CashConfirmationInfo) error {
				replayCalls++
				return nil
			},
		},
	})
	if err != nil || !replay.AlreadyPaid || replayCalls != 0 {
		t.Fatalf("replay = %+v err=%v calls=%d, want already-paid without hooks", replay, err, replayCalls)
	}
	checkWrites("after-replay")
}

func TestMockConfirmCashZeroNetPositiveFareMarksPaidWithoutEarning(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name       string
		fare       float64
		commission float64
		wantAmount int64
	}{
		{"full commission", 12.5, 1.0, 1250},
		{"rounding to zero", 0.01, 0.6, 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			domain, rideRepo, earningsRepo, ride := newMockCashConfirmFixture(t, tc.fare, 0)
			payment := seedMockCashObligation(t, domain, ride, tc.wantAmount)
			before, _ := rideRepo.FindByID(ride.ID)
			confirmed, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
				RideID: ride.ID, DriverID: mockCashConfirmDriver,
				ExpectedVersion: &before.Version, CommissionRate: tc.commission,
			})
			if err != nil {
				t.Fatalf("confirm zero-net cash: %v", err)
			}
			if confirmed.AlreadyPaid || confirmed.Ride.PaymentStatus != model.PaymentStatusPaid ||
				confirmed.Ride.Version != before.Version+1 || confirmed.PaymentID != payment.ID {
				t.Fatalf("confirmation result = %+v, want paid version %d payment %s", confirmed, before.Version+1, payment.ID)
			}
			stored, err := domain.FindPaymentByRide(ctx, ride.ID, model.PaymentKindRideFare)
			if err != nil || stored.Status != model.PaymentDomainStatusPaid || stored.PaidAt == nil {
				t.Fatalf("payment after zero-net confirmation = %+v err=%v", stored, err)
			}
			entries, err := domain.ListLedgerEntries(ctx, payment.ID)
			if err != nil || len(entries) != 1 || entries[0].EntryType != model.LedgerEntryCapture || entries[0].AmountCents != tc.wantAmount {
				t.Fatalf("zero-net capture ledger = %+v err=%v", entries, err)
			}
			if _, _, ok := earningsRepo.CashEarningStatus(mockCashConfirmDriver, ride.ID); ok {
				t.Fatal("zero-net confirmation created or kept an earning row")
			}
			replay, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
				RideID: ride.ID, DriverID: mockCashConfirmDriver, CommissionRate: tc.commission,
			})
			if err != nil || !replay.AlreadyPaid || replay.Ride.Version != before.Version+1 {
				t.Fatalf("replay = %+v err=%v", replay, err)
			}
			entries, _ = domain.ListLedgerEntries(ctx, payment.ID)
			if len(entries) != 1 {
				t.Fatalf("replay duplicated ledger entries: %+v", entries)
			}
		})
	}
}

func TestMockConfirmCashEarningConsistencyFailClosed(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name       string
		fare       float64
		earning    int64
		commission float64
	}{
		{"missing earning when net positive", 12.5, 0, 0},
		{"wrong earning amount", 12.5, 1000, 0},
		{"zero-net ride unexpectedly has earning", 12.5, 1250, 1.0},
		{"invalid commission rate", 12.5, 1250, 1.5},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			domain, rideRepo, earningsRepo, ride := newMockCashConfirmFixture(t, tc.fare, tc.earning)
			before, _ := rideRepo.FindByID(ride.ID)
			_, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
				RideID: ride.ID, DriverID: mockCashConfirmDriver, CommissionRate: tc.commission,
			})
			if !errors.Is(err, repository.ErrCashPaymentInconsistent) {
				t.Fatalf("error = %v, want ErrCashPaymentInconsistent", err)
			}
			after, _ := rideRepo.FindByID(ride.ID)
			if after.PaymentStatus != model.PaymentStatusPending || after.Version != before.Version {
				t.Fatalf("ride after rejected confirmation = %+v, want pending version %d", after, before.Version)
			}
			if _, err := domain.FindPaymentByRide(ctx, ride.ID, model.PaymentKindRideFare); !errors.Is(err, repository.ErrNotFound) {
				t.Fatalf("rejected confirmation persisted obligation: err=%v", err)
			}
			if status, settlement, ok := earningsRepo.CashEarningStatus(mockCashConfirmDriver, ride.ID); ok {
				if status != "pending" || settlement != model.SettlementTypeCash {
					t.Fatalf("rejected confirmation changed earning to %q/%q", status, settlement)
				}
			}
		})
	}
}

func TestMockConfirmCashCurrencyExponentNetEarning(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name       string
		currency   string
		fare       float64
		grossMinor int64
		netMinor   int64
		commission float64
	}{
		{"USD half-cent half-up", "USD", 1.01, 101, 51, 0.5},
		{"JPY zero exponent", "JPY", 1000, 1000, 900, 0.10},
		{"KWD three exponent", "KWD", 12.345, 12345, 10493, 0.15},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			domain, rideRepo, earningsRepo, ride := newMockCashConfirmFixtureCurrency(t, tc.currency, tc.fare, tc.netMinor)
			payment := seedMockCashObligation(t, domain, ride, tc.grossMinor)
			before, err := rideRepo.FindByID(ride.ID)
			if err != nil {
				t.Fatalf("load ride: %v", err)
			}
			confirmed, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
				RideID: ride.ID, DriverID: mockCashConfirmDriver,
				ExpectedVersion: &before.Version, CommissionRate: tc.commission,
			})
			if err != nil {
				t.Fatalf("confirm cash: %v", err)
			}
			if confirmed.AlreadyPaid || confirmed.PaymentID != payment.ID ||
				confirmed.Ride.PaymentStatus != model.PaymentStatusPaid {
				t.Fatalf("confirmation = %+v, want paid with payment %s", confirmed, payment.ID)
			}
			stored, err := domain.FindPaymentByRide(ctx, ride.ID, model.PaymentKindRideFare)
			if err != nil || stored.AmountCents != tc.grossMinor || stored.Currency != tc.currency || stored.Status != model.PaymentDomainStatusPaid {
				t.Fatalf("payment after confirmation = %+v err=%v, want paid %d %s", stored, err, tc.grossMinor, tc.currency)
			}
			if status, settlement, ok := earningsRepo.CashEarningStatus(mockCashConfirmDriver, ride.ID); !ok || status != "confirmed" || settlement != model.SettlementTypeCash {
				t.Fatalf("earning after confirmation = %q/%q ok=%v, want confirmed cash", status, settlement, ok)
			}
		})
	}

	t.Run("wrong currency-scaled earning fails closed", func(t *testing.T) {
		domain, rideRepo, _, ride := newMockCashConfirmFixtureCurrency(t, "JPY", 1000, 90000)
		seedMockCashObligation(t, domain, ride, 1000)
		before, _ := rideRepo.FindByID(ride.ID)
		if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
			RideID: ride.ID, DriverID: mockCashConfirmDriver,
			ExpectedVersion: &before.Version, CommissionRate: 0.10,
		}); !errors.Is(err, repository.ErrCashPaymentInconsistent) {
			t.Fatalf("wrong JPY earning error = %v, want ErrCashPaymentInconsistent", err)
		}
	})
}

func TestMockConfirmCashZeroFareRejectsUnexpectedRowsAndReplayTampering(t *testing.T) {
	ctx := context.Background()
	appendRideLedger := func(domain *MockPaymentDomainRepo, rideID string) {
		t.Helper()
		id := rideID
		domain.mu.Lock()
		domain.ledger = append(domain.ledger, &model.PaymentLedgerEntry{
			ID: newID(), PaymentID: "other-payment", RideID: &id,
			EntryType: model.LedgerEntryCapture, AmountCents: 1, Currency: "USD",
		})
		domain.mu.Unlock()
	}
	assertPending := func(t *testing.T, rideRepo *MockRideRepo, ride *model.Ride, wantVersion int64) {
		t.Helper()
		after, err := rideRepo.FindByID(ride.ID)
		if err != nil {
			t.Fatalf("load ride: %v", err)
		}
		if after.PaymentStatus != model.PaymentStatusPending || after.PaymentPaidAt != nil || after.Version != wantVersion {
			t.Fatalf("ride after rejected zero-fare confirmation = %+v, want pending/version %d", after, wantVersion)
		}
	}

	t.Run("initial unexpected obligation", func(t *testing.T) {
		domain, rideRepo, _, ride := newMockCashConfirmFixture(t, 0, 0)
		seedMockCashObligation(t, domain, ride, 1)
		before, _ := rideRepo.FindByID(ride.ID)
		if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
			RideID: ride.ID, DriverID: mockCashConfirmDriver,
		}); !errors.Is(err, repository.ErrCashPaymentInconsistent) {
			t.Fatalf("error = %v, want ErrCashPaymentInconsistent", err)
		}
		assertPending(t, rideRepo, ride, before.Version)
	})

	t.Run("initial unexpected ledger", func(t *testing.T) {
		domain, rideRepo, _, ride := newMockCashConfirmFixture(t, 0, 0)
		appendRideLedger(domain, ride.ID)
		before, _ := rideRepo.FindByID(ride.ID)
		if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
			RideID: ride.ID, DriverID: mockCashConfirmDriver,
		}); !errors.Is(err, repository.ErrCashPaymentInconsistent) {
			t.Fatalf("error = %v, want ErrCashPaymentInconsistent", err)
		}
		assertPending(t, rideRepo, ride, before.Version)
	})

	t.Run("initial unexpected earning", func(t *testing.T) {
		domain, rideRepo, earningsRepo, ride := newMockCashConfirmFixture(t, 0, 0)
		earningsRepo.CreditCash(mockCashConfirmDriver, ride.ID, 1)
		before, _ := rideRepo.FindByID(ride.ID)
		if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
			RideID: ride.ID, DriverID: mockCashConfirmDriver,
		}); !errors.Is(err, repository.ErrCashPaymentInconsistent) {
			t.Fatalf("error = %v, want ErrCashPaymentInconsistent", err)
		}
		assertPending(t, rideRepo, ride, before.Version)
	})

	confirmZero := func(t *testing.T) (*MockPaymentDomainRepo, *MockRideRepo, *MockEarningsRepo, *model.Ride) {
		t.Helper()
		domain, rideRepo, earningsRepo, ride := newMockCashConfirmFixture(t, 0, 0)
		if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
			RideID: ride.ID, DriverID: mockCashConfirmDriver,
		}); err != nil {
			t.Fatalf("confirm zero fare: %v", err)
		}
		return domain, rideRepo, earningsRepo, ride
	}

	t.Run("replay missing ride payment_paid_at", func(t *testing.T) {
		domain, rideRepo, _, ride := confirmZero(t)
		rideRepo.mu.Lock()
		rideRepo.rides[ride.ID].PaymentPaidAt = nil
		rideRepo.mu.Unlock()
		if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
			RideID: ride.ID, DriverID: mockCashConfirmDriver,
		}); !errors.Is(err, repository.ErrCashPaymentInconsistent) {
			t.Fatalf("error = %v, want ErrCashPaymentInconsistent", err)
		}
	})

	t.Run("replay unexpected obligation", func(t *testing.T) {
		domain, _, _, ride := confirmZero(t)
		seedMockCashObligation(t, domain, ride, 1)
		if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
			RideID: ride.ID, DriverID: mockCashConfirmDriver,
		}); !errors.Is(err, repository.ErrCashPaymentInconsistent) {
			t.Fatalf("error = %v, want ErrCashPaymentInconsistent", err)
		}
	})

	t.Run("replay unexpected ledger", func(t *testing.T) {
		domain, _, _, ride := confirmZero(t)
		appendRideLedger(domain, ride.ID)
		if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
			RideID: ride.ID, DriverID: mockCashConfirmDriver,
		}); !errors.Is(err, repository.ErrCashPaymentInconsistent) {
			t.Fatalf("error = %v, want ErrCashPaymentInconsistent", err)
		}
	})

	t.Run("replay unexpected earning", func(t *testing.T) {
		domain, _, earningsRepo, ride := confirmZero(t)
		earningsRepo.CreditCash(mockCashConfirmDriver, ride.ID, 1)
		if _, err := domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
			RideID: ride.ID, DriverID: mockCashConfirmDriver,
		}); !errors.Is(err, repository.ErrCashPaymentInconsistent) {
			t.Fatalf("error = %v, want ErrCashPaymentInconsistent", err)
		}
	})
}

func assertMockCashConfirmState(
	t *testing.T,
	domain *MockPaymentDomainRepo,
	rideRepo *MockRideRepo,
	earningsRepo *MockEarningsRepo,
	rideID string,
	wantVersion int64,
	wantLedger int,
) {
	t.Helper()
	ride, err := rideRepo.FindByID(rideID)
	if err != nil {
		t.Fatalf("load ride after failure: %v", err)
	}
	if ride.PaymentStatus != model.PaymentStatusPending || ride.PaymentPaidAt != nil ||
		ride.PaymentFailedAt != nil || ride.Version != wantVersion {
		t.Fatalf("ride after failure = %+v, want pending/no paid_at/version %d", ride, wantVersion)
	}
	if status, settlement, ok := earningsRepo.CashEarningStatus(mockCashConfirmDriver, rideID); ok {
		if status != "pending" || settlement != model.SettlementTypeCash {
			t.Fatalf("earning after failure = %q/%q, want pending/cash", status, settlement)
		}
	}
	ledger := 0
	domain.mu.Lock()
	ledger = len(domain.ledger)
	domain.mu.Unlock()
	if ledger != wantLedger {
		t.Fatalf("ledger entries after failure = %d, want %d", ledger, wantLedger)
	}
}
