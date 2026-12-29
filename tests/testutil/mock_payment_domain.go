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
	defer m.mu.Unlock()
	for _, p := range m.payments {
		if p.RideID == req.RideID && p.Kind == req.Kind {
			return clonePayment(p), nil
		}
	}
	now := time.Now().UTC()
	p := &model.Payment{
		ID:              newID(),
		RideID:          req.RideID,
		RiderID:         req.RiderID,
		DriverID:        cloneStringPtr(req.DriverID),
		Kind:            req.Kind,
		AmountCents:     req.AmountCents,
		Currency:        model.NormalizeCurrency(req.Currency),
		Status:          model.PaymentDomainStatusPending,
		PaymentMethodID: cloneStringPtr(req.PaymentMethodID),
		CreatedAt:       now,
		UpdatedAt:       now,
	}
	m.payments[p.ID] = p
	return clonePayment(p), nil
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
