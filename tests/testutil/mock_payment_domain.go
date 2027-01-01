package testutil

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// MockPaymentDomainRepo is the in-memory first-class payment domain store for
// db-less handler tests. It mirrors the production repo's idempotency,
// partial-refund, chargeback and webhook rules closely enough for contract
// tests; the PostgreSQL repo is the schema/lock oracle.
type MockPaymentDomainRepo struct {
	mu         sync.Mutex
	payments   map[string]*model.Payment
	ledger     []*model.PaymentLedgerEntry
	refunds    map[string]*model.PaymentRefund
	disputes   map[string]*model.PaymentDispute
	webhooks   map[string]*model.PaymentWebhookEvent
	recon      map[string]*model.PaymentReconciliationRecord
	unresolved int64

	// Linked in-memory stores so ConfirmCashReceived mirrors the production
	// single transaction's cross-table writes (ride payment_status/version and
	// cash earning pending -> confirmed).
	rideRepo     *MockRideRepo
	earningsRepo *MockEarningsRepo
	// failNextConfirm simulates a write failure inside the confirmation
	// transaction (before any mock mutation, like rollback).
	failNextConfirm error
}

func NewMockPaymentDomainRepo() *MockPaymentDomainRepo {
	return &MockPaymentDomainRepo{
		payments: make(map[string]*model.Payment),
		refunds:  make(map[string]*model.PaymentRefund),
		disputes: make(map[string]*model.PaymentDispute),
		webhooks: make(map[string]*model.PaymentWebhookEvent),
		recon:    make(map[string]*model.PaymentReconciliationRecord),
	}
}

// SetConfirmCashLinks wires the in-memory ride and earnings stores used by
// ConfirmCashReceived (db-less harnesses mirror production's one transaction).
func (m *MockPaymentDomainRepo) SetConfirmCashLinks(rideRepo *MockRideRepo, earningsRepo *MockEarningsRepo) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.rideRepo = rideRepo
	m.earningsRepo = earningsRepo
	if rideRepo != nil {
		rideRepo.SetPaymentDomainRepository(m)
	}
}

// SetFailNextConfirm injects a one-shot confirmation failure (rollback model).
func (m *MockPaymentDomainRepo) SetFailNextConfirm(err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.failNextConfirm = err
}

func clonePayment(p *model.Payment) *model.Payment {
	if p == nil {
		return nil
	}
	cp := *p
	cp.DriverID = cloneStringPtr(p.DriverID)
	cp.PaymentMethodID = cloneStringPtr(p.PaymentMethodID)
	return &cp
}

func cloneLedger(e *model.PaymentLedgerEntry) *model.PaymentLedgerEntry {
	cp := *e
	cp.RideID = cloneStringPtr(e.RideID)
	return &cp
}

func cloneRefund(r *model.PaymentRefund) *model.PaymentRefund {
	cp := *r
	return &cp
}

func cloneDispute(d *model.PaymentDispute) *model.PaymentDispute {
	cp := *d
	if d.ResolvedAt != nil {
		t := *d.ResolvedAt
		cp.ResolvedAt = &t
	}
	return &cp
}

func cloneWebhook(e *model.PaymentWebhookEvent) *model.PaymentWebhookEvent {
	cp := *e
	if e.ProcessedAt != nil {
		t := *e.ProcessedAt
		cp.ProcessedAt = &t
	}
	cp.Payload = append([]byte(nil), e.Payload...)
	return &cp
}

func cloneRecon(r *model.PaymentReconciliationRecord) *model.PaymentReconciliationRecord {
	cp := *r
	cp.PaymentID = cloneStringPtr(r.PaymentID)
	cp.AttemptID = cloneStringPtr(r.AttemptID)
	return &cp
}

// Seed adds a payment obligation directly for read/handler tests.
func (m *MockPaymentDomainRepo) SeedPayment(payment model.Payment) *model.Payment {
	m.mu.Lock()
	defer m.mu.Unlock()
	if payment.ID == "" {
		payment.ID = newID()
	}
	now := time.Now().UTC()
	if payment.Currency == "" {
		payment.Currency = "USD"
	}
	if payment.Kind == "" {
		payment.Kind = model.PaymentKindRideFare
	}
	if payment.Status == "" {
		payment.Status = model.PaymentDomainStatusPending
	}
	if payment.CreatedAt.IsZero() {
		payment.CreatedAt = now
		payment.UpdatedAt = now
	}
	cp := payment
	m.payments[payment.ID] = &cp
	return clonePayment(&cp)
}

// SeedLedgerEntry appends a ledger row directly for tests.
func (m *MockPaymentDomainRepo) SeedLedgerEntry(entry model.PaymentLedgerEntry) *model.PaymentLedgerEntry {
	m.mu.Lock()
	defer m.mu.Unlock()
	if entry.ID == "" {
		entry.ID = newID()
	}
	if entry.CreatedAt.IsZero() {
		entry.CreatedAt = time.Now().UTC()
	}
	cp := entry
	m.ledger = append(m.ledger, &cp)
	return cloneLedger(&cp)
}

func (m *MockPaymentDomainRepo) SetUnresolvedProcessingAttempts(n int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.unresolved = n
}

func (m *MockPaymentDomainRepo) EnsureRideObligation(_ context.Context, req repository.EnsurePaymentRequest) (*model.Payment, error) {
	if req.AmountCents <= 0 {
		return nil, nil
	}
	if req.Kind == "" {
		req.Kind = model.PaymentKindRideFare
	}
	m.mu.Lock()
	rideRepo := m.rideRepo
	m.mu.Unlock()
	var ride *model.Ride
	if rideRepo != nil {
		if r, err := rideRepo.FindByID(req.RideID); err == nil {
			ride = r
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, p := range m.payments {
		if p.RideID == req.RideID && p.Kind == req.Kind {
			return clonePayment(p), nil
		}
	}
	now := time.Now().UTC()
	methodID := cloneStringPtr(req.PaymentMethodID)
	methodType := strings.TrimSpace(req.MethodType)
	methodBrand, methodLast4 := "", ""
	status := model.PaymentDomainStatusPending
	if req.Kind == model.PaymentKindRideFare && ride != nil {
		methodType = ride.PaymentMethodType
		methodID = cloneStringPtr(ride.PaymentMethodID)
		if methodType == model.PaymentMethodTypeCash {
			methodID = nil
		}
		switch ride.PaymentStatus {
		case model.PaymentStatusPaid:
			status = model.PaymentDomainStatusPaid
		case model.PaymentStatusFailed:
			status = model.PaymentDomainStatusFailed
		}
	}
	if methodType == model.PaymentMethodTypeCash {
		methodID = nil
		methodBrand, methodLast4 = "", ""
	}
	p := &model.Payment{
		ID:              newID(),
		RideID:          req.RideID,
		RiderID:         req.RiderID,
		DriverID:        cloneStringPtr(req.DriverID),
		Kind:            req.Kind,
		AmountCents:     req.AmountCents,
		Currency:        model.NormalizeCurrency(req.Currency),
		Status:          status,
		PaymentMethodID: methodID,
		MethodType:      methodType,
		MethodBrand:     methodBrand,
		MethodLast4:     methodLast4,
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	m.payments[p.ID] = p
	return clonePayment(p), nil
}

// syncRideFareMethodSnapshot mirrors UpdateRidePaymentMethodForRider's same-tx
// sync of the ride_fare obligation's method snapshot for the db-less harness.
func (m *MockPaymentDomainRepo) syncRideFareMethodSnapshot(rideID string, methodID *string, methodType string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, p := range m.payments {
		if p.RideID == rideID && p.Kind == model.PaymentKindRideFare && p.Status != model.PaymentDomainStatusPaid {
			p.PaymentMethodID = cloneStringPtr(methodID)
			p.MethodType = methodType
			p.MethodBrand = ""
			p.MethodLast4 = ""
			p.Status = model.PaymentDomainStatusPending
			p.PaidAt = nil
			p.FailedAt = nil
			p.FailureReason = ""
			p.UpdatedAt = time.Now().UTC()
		}
	}
}

// ConfirmCashReceived mirrors the production atomic transaction semantics in
// memory: same idempotent replay, CAS/version bump, one capture ledger entry,
// cash earning pending -> confirmed, and transactional hooks. Every mutation
// is snapshotted so any failure path (stale version, injected write failure,
// hook error) rolls back payment/ledger/earning/ride to the pre-call state,
// and hooks run only after the transition writes, just before commit.
func (m *MockPaymentDomainRepo) ConfirmCashReceived(ctx context.Context, req repository.ConfirmCashReceivedRequest) (*repository.ConfirmCashReceivedResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	m.mu.Lock()
	failErr := m.failNextConfirm
	m.failNextConfirm = nil
	rideRepo := m.rideRepo
	earningsRepo := m.earningsRepo
	m.mu.Unlock()
	if failErr != nil {
		return nil, failErr
	}
	if rideRepo == nil {
		return nil, errors.New("mock cash confirmation: ride repository not linked")
	}
	ride, err := rideRepo.FindByID(req.RideID)
	if err != nil {
		return nil, err
	}
	if ride.DriverID == nil || *ride.DriverID == "" || *ride.DriverID != req.DriverID {
		return nil, fmt.Errorf("lock ride for cash confirmation: %w: %w", repository.ErrNotFound, errors.New("not assigned"))
	}
	if ride.PaymentMethodType != model.PaymentMethodTypeCash {
		return nil, fmt.Errorf("confirm cash payment: %w: %w", repository.ErrConflict, repository.ErrCashPaymentNotSupported)
	}
	if ride.Status != "completed" {
		return nil, fmt.Errorf("confirm cash payment: %w: %w", repository.ErrConflict, repository.ErrCashPaymentNotCompleted)
	}
	if rerr := repository.ValidateCashCommissionRate(req.CommissionRate); rerr != nil {
		return nil, fmt.Errorf("confirm cash payment: %w: %w", repository.ErrCashPaymentInconsistent, rerr)
	}
	amountCents, currency, ferr := repository.CashRideAmountMinor(ride)
	if ferr != nil {
		return nil, fmt.Errorf("confirm cash payment: %w: %w", repository.ErrCashPaymentInconsistent, ferr)
	}
	expectedNetCents, nerr := repository.CashNetEarningCents(amountCents, req.CommissionRate)
	if nerr != nil {
		return nil, fmt.Errorf("confirm cash payment: %w: %w", repository.ErrCashPaymentInconsistent, nerr)
	}

	// Snapshot the ride, obligation and ledger length before any write so a
	// failure after partial mutation can restore the full transaction state.
	rideSnapshot := cloneRideForMock(ride)
	restoreRide := func() {
		rideRepo.mu.Lock()
		rideRepo.rides[ride.ID] = cloneRideForMock(rideSnapshot)
		rideRepo.mu.Unlock()
	}
	m.mu.Lock()
	var payment *model.Payment
	for _, p := range m.payments {
		if p.RideID == ride.ID && p.Kind == model.PaymentKindRideFare {
			payment = p
			break
		}
	}
	var paymentSnapshot *model.Payment
	if payment != nil {
		paymentSnapshot = clonePayment(payment)
	}
	ledgerLen := len(m.ledger)
	m.mu.Unlock()

	// Replay path: current ride/version, no bump, no side effects, no hooks;
	// the paid obligation/status/timestamp, ledger and earning (for a positive
	// fare) must be consistent; a zero-fare replay validates the paid ride
	// timestamp and the absence of any obligation/ledger/earning row instead of
	// skipping verification. expected_version is ignored on replay.
	if ride.PaymentStatus == model.PaymentStatusPaid {
		paymentID := ""
		if amountCents > 0 {
			if paymentSnapshot == nil {
				return nil, fmt.Errorf("confirm cash payment replay: obligation missing: %w", repository.ErrCashPaymentInconsistent)
			}
			paymentID = paymentSnapshot.ID
			if err := m.verifyMockCashReplay(ride, paymentSnapshot, amountCents, currency, expectedNetCents, earningsRepo); err != nil {
				return nil, err
			}
		} else if err := m.verifyMockCashZeroFareReplay(ride, earningsRepo); err != nil {
			return nil, err
		}
		return &repository.ConfirmCashReceivedResult{Ride: ride, PaymentID: paymentID, AlreadyPaid: true}, nil
	}
	if ride.PaymentStatus != model.PaymentStatusPending {
		return nil, fmt.Errorf("confirm cash payment: %w: %w", repository.ErrConflict, repository.ErrCashPaymentNotConfirmable)
	}
	if amountCents == 0 {
		if err := m.verifyMockCashZeroFareAbsent(ride, earningsRepo); err != nil {
			return nil, err
		}
		updated, uerr := rideRepo.MarkRideCashPaid(ride.ID, req.ExpectedVersion, now)
		if uerr != nil {
			restoreRide()
			return nil, uerr
		}
		info := repository.CashConfirmationInfo{RideID: ride.ID, DriverID: req.DriverID, AmountCents: 0, Currency: currency}
		if err := invokeMockCashHooks(ctx, req.Hooks, info); err != nil {
			restoreRide()
			return nil, err
		}
		return &repository.ConfirmCashReceivedResult{Ride: updated}, nil
	}

	// Verify the cash earning row agrees with the completion-credit agreement
	// before any simulated write. For expectedNet > 0 it must exist as pending
	// with the exact expected amount; for expectedNet <= 0 completion inserted
	// no row and confirmation must find none (positive-fare capture/paid still
	// records the payment obligation and ledger).
	rideEarnings := mockRideEarningRows(earningsRepo, ride.ID)
	if expectedNetCents > 0 {
		earningPending := false
		for _, row := range rideEarnings {
			if row.DriverID == req.DriverID && row.SettlementType == model.SettlementTypeCash &&
				row.Status == "pending" && row.AmountCents == expectedNetCents {
				earningPending = true
			}
		}
		if !earningPending {
			return nil, fmt.Errorf("confirm cash payment: cash ride earning credit is missing or inconsistent (expected %d cents): %w",
				expectedNetCents, repository.ErrCashPaymentInconsistent)
		}
	} else if len(rideEarnings) > 0 {
		return nil, fmt.Errorf("confirm cash payment: zero-net cash ride unexpectedly has an earning row: %w",
			repository.ErrCashPaymentInconsistent)
	}

	ensuredPaymentID := ""
	if paymentSnapshot == nil {
		// Ensure the missing obligation inside the confirmation transaction.
		created, eerr := m.EnsureRideObligation(ctx, repository.EnsurePaymentRequest{
			RideID: ride.ID, RiderID: ride.RiderID, DriverID: ride.DriverID,
			MethodType: model.PaymentMethodTypeCash, Kind: model.PaymentKindRideFare,
			AmountCents: amountCents, Currency: currency,
		})
		if eerr != nil {
			return nil, eerr
		}
		if created == nil {
			return nil, fmt.Errorf("confirm cash payment: obligation could not be ensured: %w", repository.ErrCashPaymentInconsistent)
		}
		ensuredPaymentID = created.ID
		m.mu.Lock()
		payment = m.payments[created.ID]
		paymentSnapshot = clonePayment(payment)
		m.mu.Unlock()
	}
	if paymentSnapshot == nil {
		return nil, fmt.Errorf("confirm cash payment: obligation snapshot missing: %w", repository.ErrCashPaymentInconsistent)
	}

	// Snapshot earning rows before any mutation so failure rollback restores
	// pending status/updated_at exactly.
	earningRowsSnapshot := snapshotMockEarningRows(earningsRepo)
	rollback := func() {
		m.mu.Lock()
		if ensuredPaymentID != "" {
			delete(m.payments, ensuredPaymentID)
		} else if existing, ok := m.payments[paymentSnapshot.ID]; ok {
			*existing = *clonePayment(paymentSnapshot)
		} else {
			m.payments[paymentSnapshot.ID] = clonePayment(paymentSnapshot)
		}
		if len(m.ledger) > ledgerLen {
			m.ledger = m.ledger[:ledgerLen]
		}
		m.mu.Unlock()
		restoreMockEarningRows(earningsRepo, earningRowsSnapshot)
		restoreRide()
	}
	if paymentSnapshot.AmountCents != amountCents || model.NormalizeCurrency(paymentSnapshot.Currency) != currency ||
		paymentSnapshot.MethodType != model.PaymentMethodTypeCash || paymentSnapshot.PaymentMethodID != nil {
		rollback()
		return nil, fmt.Errorf("confirm cash payment: obligation snapshot mismatch: %w", repository.ErrCashPaymentInconsistent)
	}
	if paymentSnapshot.Status != model.PaymentDomainStatusPending {
		rollback()
		if paymentSnapshot.Status == model.PaymentDomainStatusPaid {
			return nil, fmt.Errorf("confirm cash payment: ride pending but obligation paid: %w", repository.ErrCashPaymentInconsistent)
		}
		return nil, fmt.Errorf("confirm cash payment: %w: %w", repository.ErrConflict, repository.ErrCashPaymentNotConfirmable)
	}
	captureKey := "cash-capture:" + paymentSnapshot.ID
	m.mu.Lock()
	for _, e := range m.ledger {
		if e.IdempotencyKey == captureKey {
			m.mu.Unlock()
			rollback()
			return nil, fmt.Errorf("confirm cash payment: capture ledger entry already exists: %w", repository.ErrCashPaymentInconsistent)
		}
	}
	// Write the capture ledger within the simulated transaction.
	rideID := ride.ID
	m.ledger = append(m.ledger, &model.PaymentLedgerEntry{
		ID: newID(), PaymentID: paymentSnapshot.ID, RideID: &rideID,
		EntryType: model.LedgerEntryCapture, AmountCents: amountCents,
		Currency: currency, IdempotencyKey: captureKey, Actor: req.DriverID, CreatedAt: now,
	})
	m.mu.Unlock()
	// Confirm the earning CAS only when a net earning row is expected.
	if expectedNetCents > 0 {
		if err := earningsRepo.ConfirmCashEarning(req.DriverID, ride.ID, now); err != nil {
			rollback()
			return nil, fmt.Errorf("confirm cash payment: %w: %w", repository.ErrCashPaymentInconsistent, err)
		}
	}
	// CAS the obligation pending -> paid.
	m.mu.Lock()
	livePayment, ok := m.payments[paymentSnapshot.ID]
	if !ok || livePayment.Status != model.PaymentDomainStatusPending {
		m.mu.Unlock()
		rollback()
		return nil, fmt.Errorf("confirm cash payment: payment obligation changed concurrently: %w", repository.ErrConflict)
	}
	livePayment.Status = model.PaymentDomainStatusPaid
	livePayment.PaidAt = &now
	livePayment.FailedAt = nil
	livePayment.FailureReason = ""
	livePayment.Provider = ""
	livePayment.ProviderPaymentID = ""
	livePayment.UpdatedAt = now
	m.mu.Unlock()
	// CAS the ride payment status/version.
	updated, uerr := rideRepo.MarkRideCashPaid(ride.ID, req.ExpectedVersion, now)
	if uerr != nil {
		rollback()
		return nil, uerr
	}
	info := repository.CashConfirmationInfo{
		RideID: ride.ID, PaymentID: paymentSnapshot.ID, DriverID: req.DriverID,
		AmountCents: amountCents, Currency: currency,
	}
	if err := invokeMockCashHooks(ctx, req.Hooks, info); err != nil {
		rollback()
		return nil, err
	}
	return &repository.ConfirmCashReceivedResult{Ride: updated, PaymentID: paymentSnapshot.ID}, nil
}

// ReportCashPayment mirrors production's advisory rider cash report: owner +
// completed Cash + pending validation, idempotent replay for already-reported
// or already-paid rides, version-guarded first transition setting
// cash_payment_reported_at, and a transactional audit hook. It never mutates
// payments, ledger or earnings.
func (m *MockPaymentDomainRepo) ReportCashPayment(ctx context.Context, req repository.ReportCashPaymentRequest) (*repository.ReportCashPaymentResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	m.mu.Lock()
	rideRepo := m.rideRepo
	m.mu.Unlock()
	if rideRepo == nil {
		return nil, errors.New("mock cash payment report: ride repository not linked")
	}
	ride, err := rideRepo.FindByID(req.RideID)
	if err != nil {
		return nil, err
	}
	if ride.RiderID == "" || ride.RiderID != req.RiderID {
		return nil, fmt.Errorf("lock ride for cash payment report: %w: %w", repository.ErrNotFound, errors.New("not owner"))
	}
	if ride.PaymentMethodType != model.PaymentMethodTypeCash {
		return nil, fmt.Errorf("report cash payment: %w: %w", repository.ErrConflict, repository.ErrCashPaymentNotSupported)
	}
	if ride.Status != "completed" {
		return nil, fmt.Errorf("report cash payment: %w: %w", repository.ErrConflict, repository.ErrCashPaymentNotCompleted)
	}
	if ride.PaymentStatus == model.PaymentStatusPaid || ride.CashPaymentReportedAt != nil {
		return &repository.ReportCashPaymentResult{Ride: ride, FirstReport: false}, nil
	}
	if ride.PaymentStatus != model.PaymentStatusPending {
		return nil, fmt.Errorf("report cash payment: %w: payment_status=%s: %w",
			repository.ErrConflict, ride.PaymentStatus, repository.ErrCashPaymentNotConfirmable)
	}
	if req.ExpectedVersion != nil && ride.Version != *req.ExpectedVersion {
		return nil, fmt.Errorf("report cash payment: %w: %w", repository.ErrStaleVersion, repository.ErrConflict)
	}
	snapshot := cloneRideForMock(ride)
	rideRepo.mu.Lock()
	stored, ok := rideRepo.rides[ride.ID]
	if !ok {
		rideRepo.mu.Unlock()
		return nil, fmt.Errorf("lock ride for cash payment report: %w", repository.ErrNotFound)
	}
	reportedAt := now
	stored.CashPaymentReportedAt = &reportedAt
	stored.UpdatedAt = now
	stored.Version++
	updated := cloneRideForMock(stored)
	rideRepo.mu.Unlock()

	if req.Hooks.RecordAudit != nil {
		driverID := ""
		if updated.DriverID != nil {
			driverID = *updated.DriverID
		}
		info := repository.ReportCashPaymentInfo{RideID: updated.ID, RiderID: updated.RiderID, DriverID: driverID}
		if herr := req.Hooks.RecordAudit(ctx, nil, info); herr != nil {
			rideRepo.mu.Lock()
			rideRepo.rides[ride.ID] = snapshot
			rideRepo.mu.Unlock()
			return nil, fmt.Errorf("record cash payment report audit: %w", herr)
		}
	}
	return &repository.ReportCashPaymentResult{Ride: updated, FirstReport: true}, nil
}

func (m *MockPaymentDomainRepo) verifyMockCashReplay(
	ride *model.Ride,
	payment *model.Payment,
	amountCents int64,
	currency string,
	expectedNetCents int64,
	earningsRepo *MockEarningsRepo,
) error {
	if payment.AmountCents != amountCents || model.NormalizeCurrency(payment.Currency) != currency ||
		payment.MethodType != model.PaymentMethodTypeCash || payment.PaymentMethodID != nil {
		return fmt.Errorf("confirm cash payment replay: obligation snapshot mismatch: %w", repository.ErrCashPaymentInconsistent)
	}
	if payment.Status != model.PaymentDomainStatusPaid {
		return fmt.Errorf("confirm cash payment replay: obligation status=%s is not paid: %w",
			payment.Status, repository.ErrCashPaymentInconsistent)
	}
	if payment.PaidAt == nil {
		return fmt.Errorf("confirm cash payment replay: obligation paid_at is missing: %w", repository.ErrCashPaymentInconsistent)
	}
	if ride.PaymentPaidAt == nil {
		return fmt.Errorf("confirm cash payment replay: ride payment_paid_at is missing: %w", repository.ErrCashPaymentInconsistent)
	}
	if !payment.PaidAt.Equal(*ride.PaymentPaidAt) {
		return fmt.Errorf("confirm cash payment replay: paid_at mismatch: %w", repository.ErrCashPaymentInconsistent)
	}
	m.mu.Lock()
	captureCount := int64(0)
	var captureAmount int64
	for _, e := range m.ledger {
		if e.PaymentID == payment.ID && e.EntryType == model.LedgerEntryCapture {
			captureCount++
			captureAmount += e.AmountCents
		}
	}
	m.mu.Unlock()
	if captureCount != 1 || captureAmount != amountCents {
		return fmt.Errorf("confirm cash payment replay: capture ledger inconsistent: %w", repository.ErrCashPaymentInconsistent)
	}
	rows := mockRideEarningRows(earningsRepo, ride.ID)
	if expectedNetCents <= 0 {
		if len(rows) > 0 {
			return fmt.Errorf("confirm cash payment replay: zero-net cash ride unexpectedly has an earning row: %w", repository.ErrCashPaymentInconsistent)
		}
		return nil
	}
	driverID := ""
	if ride.DriverID != nil {
		driverID = *ride.DriverID
	}
	earningOK := len(rows) == 1 && rows[0].DriverID == driverID &&
		rows[0].SettlementType == model.SettlementTypeCash &&
		rows[0].Status == "confirmed" && rows[0].AmountCents == expectedNetCents
	if !earningOK {
		return fmt.Errorf("confirm cash payment replay: cash earning inconsistent (expected driver %q %d cents): %w",
			driverID, expectedNetCents, repository.ErrCashPaymentInconsistent)
	}
	return nil
}

func (m *MockPaymentDomainRepo) verifyMockCashZeroFareAbsent(ride *model.Ride, earningsRepo *MockEarningsRepo) error {
	m.mu.Lock()
	hasPayment := false
	for _, p := range m.payments {
		if p.RideID == ride.ID {
			hasPayment = true
			break
		}
	}
	hasLedger := false
	for _, e := range m.ledger {
		if e.RideID != nil && *e.RideID == ride.ID {
			hasLedger = true
			break
		}
	}
	m.mu.Unlock()
	if hasPayment {
		return fmt.Errorf("confirm cash payment: zero fare has an existing obligation: %w", repository.ErrCashPaymentInconsistent)
	}
	if hasLedger {
		return fmt.Errorf("confirm cash payment: zero fare unexpectedly has a ledger entry: %w", repository.ErrCashPaymentInconsistent)
	}
	if len(mockRideEarningsForRide(earningsRepo, ride.ID)) > 0 {
		return fmt.Errorf("confirm cash payment: zero fare unexpectedly has an earning row: %w", repository.ErrCashPaymentInconsistent)
	}
	return nil
}

func (m *MockPaymentDomainRepo) verifyMockCashZeroFareReplay(ride *model.Ride, earningsRepo *MockEarningsRepo) error {
	if ride.PaymentStatus != model.PaymentStatusPaid {
		return fmt.Errorf("confirm cash payment replay: ride payment_status=%s is not paid: %w",
			ride.PaymentStatus, repository.ErrCashPaymentInconsistent)
	}
	if ride.PaymentPaidAt == nil {
		return fmt.Errorf("confirm cash payment replay: ride payment_paid_at is missing: %w", repository.ErrCashPaymentInconsistent)
	}
	if err := m.verifyMockCashZeroFareAbsent(ride, earningsRepo); err != nil {
		return fmt.Errorf("confirm cash payment replay: %w", err)
	}
	return nil
}

func mockRideEarningRows(repo *MockEarningsRepo, rideID string) []model.DriverEarning {
	if repo == nil {
		return nil
	}
	repo.mu.Lock()
	defer repo.mu.Unlock()
	var out []model.DriverEarning
	for _, row := range repo.rows {
		if row.RideID != nil && *row.RideID == rideID && row.Kind == "ride_earning" {
			out = append(out, row)
		}
	}
	return out
}

func mockRideEarningsForRide(repo *MockEarningsRepo, rideID string) []model.DriverEarning {
	if repo == nil {
		return nil
	}
	repo.mu.Lock()
	defer repo.mu.Unlock()
	var out []model.DriverEarning
	for _, row := range repo.rows {
		if row.RideID != nil && *row.RideID == rideID {
			out = append(out, row)
		}
	}
	return out
}

func snapshotMockEarningRows(repo *MockEarningsRepo) []model.DriverEarning {
	if repo == nil {
		return nil
	}
	repo.mu.Lock()
	defer repo.mu.Unlock()
	out := make([]model.DriverEarning, len(repo.rows))
	copy(out, repo.rows)
	return out
}

func restoreMockEarningRows(repo *MockEarningsRepo, rows []model.DriverEarning) {
	if repo == nil {
		return
	}
	repo.mu.Lock()
	defer repo.mu.Unlock()
	repo.rows = make([]model.DriverEarning, len(rows))
	copy(repo.rows, rows)
}

func invokeMockCashHooks(ctx context.Context, hooks repository.CashConfirmationHooks, info repository.CashConfirmationInfo) error {
	if hooks.EnqueueOutbox != nil {
		if err := hooks.EnqueueOutbox(ctx, nil, info); err != nil {
			return err
		}
	}
	if hooks.RecordAudit != nil {
		if err := hooks.RecordAudit(ctx, nil, info); err != nil {
			return err
		}
	}
	return nil
}

func (m *MockPaymentDomainRepo) FindPaymentByID(_ context.Context, id string) (*model.Payment, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p, ok := m.payments[id]
	if !ok {
		return nil, fmt.Errorf("load payment: %w", repository.ErrNotFound)
	}
	return clonePayment(p), nil
}

func (m *MockPaymentDomainRepo) FindPaymentByRide(_ context.Context, rideID, kind string) (*model.Payment, error) {
	if kind == "" {
		kind = model.PaymentKindRideFare
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, p := range m.payments {
		if p.RideID == rideID && p.Kind == kind {
			return clonePayment(p), nil
		}
	}
	return nil, fmt.Errorf("load ride payment: %w", repository.ErrNotFound)
}

func (m *MockPaymentDomainRepo) ListLedgerEntries(_ context.Context, paymentID string) ([]model.PaymentLedgerEntry, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []model.PaymentLedgerEntry{}
	for _, e := range m.ledger {
		if e.PaymentID == paymentID {
			out = append(out, *cloneLedger(e))
		}
	}
	return out, nil
}

// ApplyAttemptOutcome mirrors the production attempt-finalize side effects on
// the in-memory payment obligation (status/failure/capture ledger), without
// touching rides.payment_status.
func (m *MockPaymentDomainRepo) ApplyAttemptOutcome(paymentID, attemptStatus, failureCode string, at time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p, ok := m.payments[paymentID]
	if !ok || p.Status == model.PaymentDomainStatusPaid {
		return
	}
	if attemptStatus == model.PaymentAttemptStatusPaid {
		p.Status = model.PaymentDomainStatusPaid
		p.PaidAt = &at
		p.FailedAt = nil
		p.FailureReason = ""
		for _, e := range m.ledger {
			if e.PaymentID == paymentID && e.EntryType == model.LedgerEntryCapture {
				return
			}
		}
		rideID := p.RideID
		m.ledger = append(m.ledger, &model.PaymentLedgerEntry{
			ID:             newID(),
			PaymentID:      paymentID,
			RideID:         &rideID,
			EntryType:      model.LedgerEntryCapture,
			AmountCents:    p.AmountCents,
			Currency:       p.Currency,
			IdempotencyKey: "capture:" + paymentID,
			Actor:          "system:attempt",
			CreatedAt:      at,
		})
		return
	}
	p.Status = model.PaymentDomainStatusFailed
	p.PaidAt = nil
	p.FailedAt = &at
	p.FailureReason = failureCode
}

func (m *MockPaymentDomainRepo) ListRefunds(_ context.Context, paymentID string) ([]model.PaymentRefund, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []model.PaymentRefund{}
	for _, r := range m.refunds {
		if r.PaymentID == paymentID {
			out = append(out, *cloneRefund(r))
		}
	}
	return out, nil
}

func (m *MockPaymentDomainRepo) ListDisputes(_ context.Context, paymentID string) ([]model.PaymentDispute, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []model.PaymentDispute{}
	for _, d := range m.disputes {
		if d.PaymentID == paymentID {
			out = append(out, *cloneDispute(d))
		}
	}
	return out, nil
}

func mockTotals(p *model.Payment, entries []*model.PaymentLedgerEntry) *model.PaymentTotals {
	t := &model.PaymentTotals{PaymentID: p.ID, Currency: p.Currency, AmountCents: p.AmountCents}
	for _, e := range entries {
		if e.PaymentID != p.ID {
			continue
		}
		switch e.EntryType {
		case model.LedgerEntryCapture:
			t.CapturedCents += e.AmountCents
			t.NetCents += e.AmountCents
		case model.LedgerEntryRefund:
			t.RefundedCents -= e.AmountCents
			t.NetCents += e.AmountCents
		case model.LedgerEntryChargeback:
			t.ChargebackCents -= e.AmountCents
			t.NetCents += e.AmountCents
		case model.LedgerEntryAdjustment:
			t.AdjustmentCents += e.AmountCents
			t.NetCents += e.AmountCents
		case model.LedgerEntryTip:
			t.TipCents += e.AmountCents
		case model.LedgerEntryFee:
			t.FeeCents += e.AmountCents
		}
	}
	return t
}

func (m *MockPaymentDomainRepo) GetPaymentTotals(_ context.Context, paymentID string) (*model.PaymentTotals, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p, ok := m.payments[paymentID]
	if !ok {
		return nil, fmt.Errorf("load payment totals: %w", repository.ErrNotFound)
	}
	return mockTotals(p, m.ledger), nil
}

func (m *MockPaymentDomainRepo) recomputeStatusLocked(p *model.Payment) {
	for _, d := range m.disputes {
		if d.PaymentID == p.ID && d.Status == model.PaymentDisputeStatusOpen {
			if d.Kind == model.PaymentDisputeKindChargeback {
				p.Status = model.PaymentDomainStatusChargeback
			} else {
				p.Status = model.PaymentDomainStatusDisputed
			}
			return
		}
	}
	t := mockTotals(p, m.ledger)
	switch {
	case t.CapturedCents <= 0 && t.ChargebackCents > 0:
		p.Status = model.PaymentDomainStatusChargeback
	case t.CapturedCents > 0 && t.NetCents <= 0:
		p.Status = model.PaymentDomainStatusRefunded
	case t.CapturedCents > 0 && (t.RefundedCents > 0 || t.ChargebackCents > 0 || t.NetCents < p.AmountCents):
		p.Status = model.PaymentDomainStatusPartiallyRefunded
	case t.CapturedCents > 0:
		p.Status = model.PaymentDomainStatusPaid
	}
}

func (m *MockPaymentDomainRepo) CreateRefund(_ context.Context, req repository.CreateRefundRequest) (*model.PaymentRefund, bool, error) {
	if req.AmountCents <= 0 {
		return nil, false, fmt.Errorf("create refund: amount_cents must be positive: %w", repository.ErrConflict)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if req.IdempotencyKey != "" {
		for _, r := range m.refunds {
			if r.IdempotencyKey == req.IdempotencyKey {
				if r.PaymentID != req.PaymentID {
					return nil, false, fmt.Errorf("create refund: idempotency key belongs to another payment: %w", repository.ErrConflict)
				}
				return cloneRefund(r), false, nil
			}
		}
	}
	p, ok := m.payments[req.PaymentID]
	if !ok {
		return nil, false, fmt.Errorf("lock payment for refund: %w", repository.ErrNotFound)
	}
	if p.MethodType == model.PaymentMethodTypeCash {
		return nil, false, fmt.Errorf("create refund: cash payments are settled directly with the driver: %w: %w",
			repository.ErrConflict, repository.ErrCashPaymentOperationDenied)
	}
	if req.Currency != "" && model.NormalizeCurrency(req.Currency) != p.Currency {
		return nil, false, fmt.Errorf("create refund: currency mismatch: %w", repository.ErrConflict)
	}
	totals := mockTotals(p, m.ledger)
	if totals.NetCents <= 0 || req.AmountCents > totals.NetCents {
		return nil, false, fmt.Errorf("create refund: amount exceeds captured balance: %w", repository.ErrConflict)
	}
	now := time.Now().UTC()
	refund := &model.PaymentRefund{
		ID:               newID(),
		PaymentID:        p.ID,
		AmountCents:      req.AmountCents,
		Currency:         p.Currency,
		Status:           model.PaymentRefundStatusSucceeded,
		Reason:           req.Reason,
		ProviderRefundID: req.ProviderRefundID,
		IdempotencyKey:   req.IdempotencyKey,
		Actor:            req.Actor,
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	m.refunds[refund.ID] = refund
	m.ledger = append(m.ledger, &model.PaymentLedgerEntry{
		ID: newID(), PaymentID: p.ID, RideID: &p.RideID,
		EntryType: model.LedgerEntryRefund, AmountCents: -req.AmountCents,
		Currency: p.Currency, ProviderReference: req.ProviderRefundID,
		IdempotencyKey: "refund:" + refund.ID, Actor: req.Actor, CreatedAt: now,
	})
	m.recomputeStatusLocked(p)
	p.UpdatedAt = now
	return cloneRefund(refund), true, nil
}

func (m *MockPaymentDomainRepo) CreateDispute(_ context.Context, req repository.CreateDisputeRequest) (*model.PaymentDispute, bool, error) {
	if !model.IsValidPaymentDisputeKind(req.Kind) {
		return nil, false, fmt.Errorf("create dispute: invalid kind %q", req.Kind)
	}
	if req.AmountCents <= 0 {
		return nil, false, fmt.Errorf("create dispute: amount_cents must be positive: %w", repository.ErrConflict)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, d := range m.disputes {
		if req.IdempotencyKey != "" && d.IdempotencyKey == req.IdempotencyKey {
			if d.PaymentID != req.PaymentID {
				return nil, false, fmt.Errorf("create dispute: idempotency key belongs to another payment: %w", repository.ErrConflict)
			}
			return cloneDispute(d), false, nil
		}
		if req.ProviderDisputeID != "" && d.ProviderDisputeID == req.ProviderDisputeID {
			return cloneDispute(d), false, nil
		}
	}
	p, ok := m.payments[req.PaymentID]
	if !ok {
		return nil, false, fmt.Errorf("lock payment for dispute: %w", repository.ErrNotFound)
	}
	if p.MethodType == model.PaymentMethodTypeCash {
		return nil, false, fmt.Errorf("create dispute: cash payments are settled directly with the driver: %w: %w",
			repository.ErrConflict, repository.ErrCashPaymentOperationDenied)
	}
	if req.Currency != "" && model.NormalizeCurrency(req.Currency) != p.Currency {
		return nil, false, fmt.Errorf("create dispute: currency mismatch: %w", repository.ErrConflict)
	}
	totals := mockTotals(p, m.ledger)
	if req.AmountCents > p.AmountCents || totals.NetCents <= 0 || req.AmountCents > totals.NetCents {
		return nil, false, fmt.Errorf("create dispute: amount exceeds captured balance: %w", repository.ErrConflict)
	}
	now := time.Now().UTC()
	dispute := &model.PaymentDispute{
		ID: newID(), PaymentID: p.ID, Kind: req.Kind,
		ProviderDisputeID: req.ProviderDisputeID, ProviderEventID: req.ProviderEventID,
		AmountCents: req.AmountCents, Currency: p.Currency,
		Status: model.PaymentDisputeStatusOpen, Reason: req.Reason,
		IdempotencyKey: req.IdempotencyKey, CreatedAt: now, UpdatedAt: now,
	}
	m.disputes[dispute.ID] = dispute
	m.ledger = append(m.ledger, &model.PaymentLedgerEntry{
		ID: newID(), PaymentID: p.ID, RideID: &p.RideID,
		EntryType: model.LedgerEntryChargeback, AmountCents: -req.AmountCents,
		Currency: p.Currency, ProviderReference: req.ProviderDisputeID,
		IdempotencyKey: "dispute:" + dispute.ID, Actor: req.Actor, CreatedAt: now,
	})
	m.recomputeStatusLocked(p)
	p.UpdatedAt = now
	return cloneDispute(dispute), true, nil
}

func (m *MockPaymentDomainRepo) ResolveDispute(_ context.Context, req repository.ResolveDisputeRequest) (*model.PaymentDispute, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	d, ok := m.disputes[req.DisputeID]
	if !ok || d.PaymentID != req.PaymentID {
		return nil, fmt.Errorf("lock payment dispute: %w", repository.ErrNotFound)
	}
	if d.Status == req.Status {
		return cloneDispute(d), nil
	}
	if d.Status != model.PaymentDisputeStatusOpen {
		return nil, fmt.Errorf("resolve dispute: already %s: %w", d.Status, repository.ErrConflict)
	}
	p := m.payments[d.PaymentID]
	if p != nil && p.MethodType == model.PaymentMethodTypeCash {
		return nil, fmt.Errorf("resolve dispute: cash payments are settled directly with the driver: %w: %w",
			repository.ErrConflict, repository.ErrCashPaymentOperationDenied)
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	d.Status = req.Status
	d.ResolvedAt = &now
	d.UpdatedAt = now
	if req.Status == model.PaymentDisputeStatusWon {
		m.ledger = append(m.ledger, &model.PaymentLedgerEntry{
			ID: newID(), PaymentID: p.ID, RideID: &p.RideID,
			EntryType: model.LedgerEntryAdjustment, AmountCents: d.AmountCents,
			Currency: p.Currency, ProviderReference: d.ProviderDisputeID,
			IdempotencyKey: "dispute-won:" + d.ID, Actor: req.Actor, CreatedAt: now,
		})
	}
	if p != nil {
		m.recomputeStatusLocked(p)
		p.UpdatedAt = now
	}
	return cloneDispute(d), nil
}

func (m *MockPaymentDomainRepo) ProcessWebhookEvent(_ context.Context, req repository.ProcessWebhookEventRequest) (*repository.WebhookProcessResult, error) {
	now := req.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	key := req.Provider + "\x00" + req.ProviderEventID
	m.mu.Lock()
	defer m.mu.Unlock()
	event, exists := m.webhooks[key]
	if exists && (event.Status == model.WebhookStatusProcessed || event.Status == model.WebhookStatusIgnored) {
		return &repository.WebhookProcessResult{Event: cloneWebhook(event), Duplicate: true, Ignored: event.Status == model.WebhookStatusIgnored}, nil
	}
	if !exists {
		event = &model.PaymentWebhookEvent{
			ID: newID(), Provider: req.Provider, ProviderEventID: req.ProviderEventID,
			EventType: req.EventType, PayloadHash: req.PayloadHash, Signature: req.Signature,
			SignatureTimestamp: req.SignatureTimestamp, Payload: append([]byte(nil), req.Payload...),
			Status: model.WebhookStatusReceived, Attempts: 1, ReceivedAt: now,
		}
		m.webhooks[key] = event
	} else {
		event.Status = model.WebhookStatusReceived
		event.Error = ""
		event.Attempts++
	}
	if err := m.applyWebhookLocked(event, req, now); err != nil {
		event.Status = model.WebhookStatusFailed
		event.Error = err.Error()
		return &repository.WebhookProcessResult{Event: cloneWebhook(event)}, err
	}
	event.Status = model.WebhookStatusProcessed
	event.ProcessedAt = &now
	return &repository.WebhookProcessResult{Event: cloneWebhook(event)}, nil
}

func (m *MockPaymentDomainRepo) applyWebhookLocked(event *model.PaymentWebhookEvent, req repository.ProcessWebhookEventRequest, now time.Time) error {
	eventType := strings.ToLower(strings.TrimSpace(req.EventType))
	findPayment := func() (*model.Payment, error) {
		if req.PaymentID != "" {
			if p, ok := m.payments[req.PaymentID]; ok {
				return p, nil
			}
		}
		for _, p := range m.payments {
			if req.ProviderChargeID != "" && p.ProviderPaymentID == req.ProviderChargeID {
				return p, nil
			}
		}
		return nil, errors.New("payment not found")
	}
	switch eventType {
	case "payment.succeeded", "charge.succeeded":
		p, err := findPayment()
		if err != nil {
			return err
		}
		if req.AmountCents > 0 && req.AmountCents != p.AmountCents {
			return fmt.Errorf("amount %d does not match payment %d", req.AmountCents, p.AmountCents)
		}
		if p.Status != model.PaymentDomainStatusPaid {
			p.Status = model.PaymentDomainStatusPaid
			p.PaidAt = &now
			p.FailedAt = nil
			p.FailureReason = ""
			p.ProviderPaymentID = req.ProviderChargeID
			p.UpdatedAt = now
		}
		idem := "capture:" + firstNonEmpty(req.AttemptID, req.ProviderChargeID, event.ProviderEventID)
		for _, e := range m.ledger {
			if e.IdempotencyKey == idem {
				return nil
			}
		}
		m.ledger = append(m.ledger, &model.PaymentLedgerEntry{
			ID: newID(), PaymentID: p.ID, RideID: &p.RideID,
			EntryType: model.LedgerEntryCapture, AmountCents: p.AmountCents,
			Currency: p.Currency, ProviderReference: req.ProviderChargeID,
			IdempotencyKey: idem, Actor: "system:webhook", CreatedAt: now,
		})
		return nil
	case "payment.failed", "charge.failed":
		p, err := findPayment()
		if err != nil {
			return err
		}
		if p.Status == model.PaymentDomainStatusPaid {
			return nil
		}
		p.Status = model.PaymentDomainStatusFailed
		p.FailedAt = &now
		p.PaidAt = nil
		p.FailureReason = model.NormalizePaymentFailureCode(req.FailureCode)
		p.UpdatedAt = now
		return nil
	case "charge.dispute.created", "chargeback.created":
		p, err := findPayment()
		if err != nil {
			return err
		}
		idem := "webhook:dispute:" + event.Provider + ":" + event.ProviderEventID
		for _, d := range m.disputes {
			if d.IdempotencyKey == idem {
				return nil
			}
		}
		kind := model.PaymentDisputeKindDispute
		if strings.Contains(eventType, "chargeback") {
			kind = model.PaymentDisputeKindChargeback
		}
		amount := req.AmountCents
		if amount <= 0 {
			amount = p.AmountCents
		}
		if amount > p.AmountCents {
			return fmt.Errorf("amount %d exceeds payment %d", amount, p.AmountCents)
		}
		d := &model.PaymentDispute{
			ID: newID(), PaymentID: p.ID, Kind: kind, ProviderDisputeID: req.ProviderDisputeID,
			ProviderEventID: event.ProviderEventID, AmountCents: amount, Currency: p.Currency,
			Status: model.PaymentDisputeStatusOpen, Reason: req.Reason,
			IdempotencyKey: idem, CreatedAt: now, UpdatedAt: now,
		}
		m.disputes[d.ID] = d
		m.ledger = append(m.ledger, &model.PaymentLedgerEntry{
			ID: newID(), PaymentID: p.ID, RideID: &p.RideID,
			EntryType: model.LedgerEntryChargeback, AmountCents: -amount,
			Currency: p.Currency, ProviderReference: req.ProviderDisputeID,
			IdempotencyKey: "dispute:" + d.ID, Actor: "system:webhook", CreatedAt: now,
		})
		m.recomputeStatusLocked(p)
		p.UpdatedAt = now
		return nil
	case "charge.refunded", "refund.succeeded":
		p, err := findPayment()
		if err != nil {
			return err
		}
		if req.AmountCents <= 0 {
			return errors.New("refund amount must be positive")
		}
		totals := mockTotals(p, m.ledger)
		if req.AmountCents > totals.NetCents {
			return errors.New("refund exceeds captured balance")
		}
		idem := "webhook:refund:" + event.Provider + ":" + event.ProviderEventID
		for _, r := range m.refunds {
			if r.IdempotencyKey == idem {
				return nil
			}
		}
		r := &model.PaymentRefund{
			ID: newID(), PaymentID: p.ID, AmountCents: req.AmountCents, Currency: p.Currency,
			Status: model.PaymentRefundStatusSucceeded, Reason: req.Reason,
			ProviderRefundID: req.ProviderRefundID, IdempotencyKey: idem,
			Actor: "system:webhook", CreatedAt: now, UpdatedAt: now,
		}
		m.refunds[r.ID] = r
		m.ledger = append(m.ledger, &model.PaymentLedgerEntry{
			ID: newID(), PaymentID: p.ID, RideID: &p.RideID,
			EntryType: model.LedgerEntryRefund, AmountCents: -req.AmountCents,
			Currency: p.Currency, ProviderReference: req.ProviderRefundID,
			IdempotencyKey: "refund:" + r.ID, Actor: "system:webhook", CreatedAt: now,
		})
		m.recomputeStatusLocked(p)
		p.UpdatedAt = now
		return nil
	default:
		event.Status = model.WebhookStatusIgnored
		return nil
	}
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func (m *MockPaymentDomainRepo) ReconcileBatch(_ context.Context, req repository.ReconcileBatchRequest) (*repository.ReconcileBatchResult, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	result := &repository.ReconcileBatchResult{
		Provider: req.Provider,
		BatchID:  req.BatchID,
		Records:  []model.PaymentReconciliationRecord{},
	}
	now := time.Now().UTC()
	for _, line := range req.Lines {
		key := req.Provider + "\x00" + req.BatchID + "\x00" + line.LineID
		if existing, ok := m.recon[key]; ok {
			result.Records = append(result.Records, *cloneRecon(existing))
			switch existing.Outcome {
			case model.ReconciliationMatched:
				result.Matched++
			case model.ReconciliationMismatched:
				result.Mismatched++
			default:
				result.Unmatched++
			}
			continue
		}
		outcome := model.ReconciliationUnmatched
		detail := "provider charge not found"
		var paymentID *string
		expected := int64(0)
		for _, p := range m.payments {
			for _, e := range m.ledger {
				if e.PaymentID == p.ID && e.EntryType == model.LedgerEntryCapture &&
					line.ProviderChargeID != "" && e.ProviderReference == line.ProviderChargeID {
					pid := p.ID
					paymentID = &pid
					expected = p.AmountCents
					if line.AmountCents == p.AmountCents && model.NormalizeCurrency(line.Currency) == p.Currency {
						outcome = model.ReconciliationMatched
						detail = ""
					} else {
						outcome = model.ReconciliationMismatched
						detail = "amount or currency mismatch"
					}
				}
			}
		}
		rec := &model.PaymentReconciliationRecord{
			ID: newID(), Provider: req.Provider, BatchID: req.BatchID, LineID: line.LineID,
			ProviderChargeID: line.ProviderChargeID, PaymentID: paymentID,
			AmountCents: line.AmountCents, Currency: model.NormalizeCurrency(line.Currency),
			ExpectedAmountCents: expected, Outcome: outcome, Detail: detail, CreatedAt: now,
		}
		m.recon[key] = rec
		result.Records = append(result.Records, *cloneRecon(rec))
		switch outcome {
		case model.ReconciliationMatched:
			result.Matched++
		case model.ReconciliationMismatched:
			result.Mismatched++
		default:
			result.Unmatched++
		}
	}
	return result, nil
}

func (m *MockPaymentDomainRepo) PaymentOpsReport(_ context.Context, _ repository.PaymentOpsReportRequest) (*model.PaymentOpsReport, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	report := &model.PaymentOpsReport{UnresolvedProcessingAttempts: m.unresolved}
	for _, e := range m.webhooks {
		switch e.Status {
		case model.WebhookStatusFailed:
			report.FailedWebhooks++
		case model.WebhookStatusReceived:
			report.ReceivedWebhooks++
		}
	}
	for _, r := range m.recon {
		switch r.Outcome {
		case model.ReconciliationUnmatched:
			report.UnmatchedSettlements++
		case model.ReconciliationMismatched:
			report.MismatchedSettlements++
		}
	}
	for _, p := range m.payments {
		switch p.Status {
		case model.PaymentDomainStatusFailed:
			report.FailedPayments++
		case model.PaymentDomainStatusPending:
			report.PendingPayments++
		}
	}
	for _, d := range m.disputes {
		if d.Status == model.PaymentDisputeStatusOpen {
			report.OpenDisputes++
		}
	}
	return report, nil
}
