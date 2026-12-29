package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

type stubCancellationRepo struct {
	mu sync.Mutex

	cancelFn func(ctx context.Context, req repository.CancelRideRequest) (*repository.CancelRideResult, error)
	calls    int
	lastReq  repository.CancelRideRequest

	findReasonFn   func(ctx context.Context, code, regionID string, at time.Time) (*model.CancellationReason, error)
	listReasonsFn  func(ctx context.Context, regionID string, at time.Time) ([]model.CancellationReason, error)
	listPoliciesFn func(ctx context.Context, regionID string, at time.Time) ([]model.CancellationFeePolicy, error)

	createdReason  *model.CancellationReason
	createdPolicy  *model.CancellationFeePolicy
	lastCloseAt    time.Time
	archivedReason *model.CancellationReason
	archivedPolicy *model.CancellationFeePolicy
}

func (s *stubCancellationRepo) FindCancellationReason(ctx context.Context, code, regionID string, at time.Time) (*model.CancellationReason, error) {
	if s.findReasonFn != nil {
		return s.findReasonFn(ctx, code, regionID, at)
	}
	if reason, ok := model.DefaultCancellationReason(code); ok {
		return reason, nil
	}
	return nil, repository.ErrNotFound
}

func (s *stubCancellationRepo) ListCancellationReasons(ctx context.Context, regionID string, at time.Time) ([]model.CancellationReason, error) {
	if s.listReasonsFn != nil {
		return s.listReasonsFn(ctx, regionID, at)
	}
	return model.DefaultCancellationReasons(), nil
}

func (s *stubCancellationRepo) ListCancellationFeePolicies(ctx context.Context, regionID string, at time.Time) ([]model.CancellationFeePolicy, error) {
	if s.listPoliciesFn != nil {
		return s.listPoliciesFn(ctx, regionID, at)
	}
	return []model.CancellationFeePolicy{}, nil
}

func (s *stubCancellationRepo) CreateCancellationReason(_ context.Context, reason *model.CancellationReason) (*model.CancellationReason, error) {
	cp := *reason
	s.createdReason = &cp
	return &cp, nil
}

func (s *stubCancellationRepo) CreateCancellationReasonVersion(_ context.Context, reason *model.CancellationReason, closeAt time.Time) (*model.CancellationReason, error) {
	cp := *reason
	s.createdReason = &cp
	s.lastCloseAt = closeAt
	return &cp, nil
}

func (s *stubCancellationRepo) ArchiveCancellationReason(_ context.Context, id string, at time.Time) (*model.CancellationReason, error) {
	cp := model.CancellationReason{ID: id, Active: false, EffectiveTo: &at}
	s.archivedReason = &cp
	return &cp, nil
}

func (s *stubCancellationRepo) CreateCancellationFeePolicy(_ context.Context, policy *model.CancellationFeePolicy, closeAt time.Time) (*model.CancellationFeePolicy, error) {
	cp := *policy
	s.createdPolicy = &cp
	s.lastCloseAt = closeAt
	return &cp, nil
}

func (s *stubCancellationRepo) ArchiveCancellationFeePolicy(_ context.Context, id string, at time.Time) (*model.CancellationFeePolicy, error) {
	cp := model.CancellationFeePolicy{ID: id, EffectiveTo: &at}
	s.archivedPolicy = &cp
	return &cp, nil
}

func (s *stubCancellationRepo) CancelRideAtomic(ctx context.Context, req repository.CancelRideRequest) (*repository.CancelRideResult, error) {
	s.mu.Lock()
	s.calls++
	s.lastReq = req
	fn := s.cancelFn
	s.mu.Unlock()
	if fn == nil {
		return nil, errors.New("cancelFn not configured")
	}
	return fn(ctx, req)
}

type stubCancellationFareRepo struct {
	repository.FareRepository
	regions map[string]*model.FareRegion
	err     error
}

func (s *stubCancellationFareRepo) GetFareRegion(regionID string) (*model.FareRegion, error) {
	if s.err != nil {
		return nil, s.err
	}
	r, ok := s.regions[regionID]
	if !ok {
		return nil, fmt.Errorf("load fare region: %w", repository.ErrNotFound)
	}
	cp := *r
	return &cp, nil
}

func TestCancelRideWithReasonValidatesCatalogProductionPath(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	const driverID = "22222222-2222-2222-2222-222222222222"
	tests := []struct {
		name       string
		status     string
		driverID   *string
		actor      string
		callerID   string
		input      CancellationInput
		wantErrMsg string
		wantReason string
		wantLabel  string
	}{
		{
			name: "rider reason accepted", status: "pending", actor: "rider", callerID: riderID,
			input:      CancellationInput{ReasonCode: "rider_changed_plan", Note: "changed my mind"},
			wantReason: "rider_changed_plan", wantLabel: "Rider changed plans",
		},
		{
			name: "missing reason rejected", status: "pending", actor: "rider", callerID: riderID,
			input: CancellationInput{}, wantErrMsg: "Cancellation reason is required",
		},
		{
			name: "blank reason rejected", status: "pending", actor: "rider", callerID: riderID,
			input: CancellationInput{ReasonCode: "   "}, wantErrMsg: "Cancellation reason is required",
		},
		{
			name: "driver reason with note accepted", status: "accepted", driverID: strPtr(driverID), actor: "driver", callerID: driverID,
			input:      CancellationInput{ReasonCode: "rider_no_show", Note: "waited 10 min"},
			wantReason: "rider_no_show", wantLabel: "Rider no-show",
		},
		{
			name: "unknown code rejected", status: "pending", actor: "rider", callerID: riderID,
			input: CancellationInput{ReasonCode: "made_up"}, wantErrMsg: "Invalid cancellation reason",
		},
		{
			name: "driver reason by rider rejected", status: "pending", actor: "rider", callerID: riderID,
			input: CancellationInput{ReasonCode: "driver_unavailable"}, wantErrMsg: "Cancellation reason does not apply to this ride",
		},
		{
			name: "driver no show on pending rejected", status: "pending", actor: "rider", callerID: riderID,
			input: CancellationInput{ReasonCode: "driver_no_show"}, wantErrMsg: "Cancellation reason does not apply to this ride",
		},
		{
			name: "long note rejected", status: "pending", actor: "rider", callerID: riderID,
			input:      CancellationInput{ReasonCode: "safety", Note: strings.Repeat("x", maxCancellationNoteRunes+1)},
			wantErrMsg: "Cancellation note must be 500 characters or fewer",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ride := &model.Ride{ID: "ride-1", RiderID: riderID, DriverID: tt.driverID, Status: tt.status}
			svc, repo := newCancelService(ride)
			got, err := svc.CancelRideWithReason("ride-1", tt.actor, tt.callerID, tt.input)
			if tt.wantErrMsg != "" {
				var verr *ValidationError
				if !errors.As(err, &verr) {
					t.Fatalf("error = %v, want ValidationError", err)
				}
				if verr.Message != tt.wantErrMsg {
					t.Errorf("message = %q, want %q", verr.Message, tt.wantErrMsg)
				}
				if repo.updateCalls != 0 || repo.eventCount() != 0 {
					t.Errorf("rejected cancel wrote updateCalls=%d events=%d, want 0/0", repo.updateCalls, repo.eventCount())
				}
				return
			}
			if err != nil {
				t.Fatalf("CancelRideWithReason: %v", err)
			}
			if got.Status != "cancelled" || got.CancellationReasonCode != tt.wantReason ||
				got.CancellationReasonLabel != tt.wantLabel || got.CancellationFeeCents != 0 ||
				got.CancellationFeeWaiverReason != model.CancellationWaiverNoPolicy {
				t.Errorf("ride = %+v, want cancelled reason=%s label=%s free", got, tt.wantReason, tt.wantLabel)
			}
			if repo.eventCount() != 1 || repo.events[0].Reason != tt.wantReason {
				t.Errorf("events = %+v, want one event with reason %s", repo.events, tt.wantReason)
			}
		})
	}
}

func TestCancelRideWithReasonMissingRepoFailsClosed(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
	repo := &cancelRideRepo{ride: ride}
	svc := NewRideService(repo, nil, nil, nil)

	_, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "rider_changed_plan"})
	if err == nil || err.Error() != "cancellation repository is not configured" {
		t.Fatalf("error = %v, want cancellation repository is not configured", err)
	}
	if repo.updateCalls != 0 || repo.eventCount() != 0 {
		t.Errorf("misconfigured cancel wrote updateCalls=%d events=%d, want 0/0", repo.updateCalls, repo.eventCount())
	}
}

func TestCancelRideWithReasonIdempotentRepeatDoesNotOverwriteOrDuplicate(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
	svc, repo := newCancelService(ride)

	first, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "rider_changed_plan", Note: "first"})
	if err != nil {
		t.Fatalf("first cancel: %v", err)
	}
	if first.CancellationReasonCode != "rider_changed_plan" || first.CancellationNote != "first" {
		t.Fatalf("first cancel metadata = %+v", first)
	}
	second, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "rider_changed_plan", Note: "second"})
	if err != nil {
		t.Fatalf("repeat cancel: %v", err)
	}
	if second.Status != "cancelled" {
		t.Errorf("repeat status = %q, want cancelled", second.Status)
	}
	if repo.updateCalls != 1 || repo.eventCount() != 1 {
		t.Errorf("repeat wrote updateCalls=%d events=%d, want 1/1", repo.updateCalls, repo.eventCount())
	}
	if _, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{}); err == nil {
		t.Fatal("repeat with missing reason unexpectedly succeeded")
	} else {
		var verr *ValidationError
		if !errors.As(err, &verr) || verr.Message != "Cancellation reason is required" {
			t.Fatalf("repeat missing reason error = %v, want ValidationError Cancellation reason is required", err)
		}
	}
	if repo.updateCalls != 1 || repo.eventCount() != 1 {
		t.Errorf("missing-reason repeat wrote updateCalls=%d events=%d, want 1/1", repo.updateCalls, repo.eventCount())
	}
	if _, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "bogus"}); err == nil {
		t.Fatal("repeat with unknown reason unexpectedly succeeded")
	} else {
		var verr *ValidationError
		if !errors.As(err, &verr) || verr.Message != "Invalid cancellation reason" {
			t.Fatalf("repeat unknown reason error = %v, want ValidationError Invalid cancellation reason", err)
		}
	}
	if repo.updateCalls != 1 || repo.eventCount() != 1 {
		t.Errorf("invalid repeat wrote updateCalls=%d events=%d, want 1/1", repo.updateCalls, repo.eventCount())
	}
}

func TestCancelRideWithReasonAtomicSeamBuildsOutboxAndPersistsResult(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "accepted"}
	svc, repo := newCancelService(ride)
	fake := &stubCancellationRepo{}
	fake.cancelFn = func(_ context.Context, req repository.CancelRideRequest) (*repository.CancelRideResult, error) {
		updated := *repo.ride
		updated.Status = "cancelled"
		updated.CancelledBy = req.Actor
		updated.CancellationReasonCode = req.ReasonCode
		updated.CancellationReasonLabel = "Rider changed plans"
		updated.CancellationNote = req.Note
		updated.CancellationFeeCents = 350
		updated.CancellationCurrency = "USD"
		updated.CancellationFeeWaiverReason = ""
		return &repository.CancelRideResult{
			Ride:     &updated,
			Reason:   &model.CancellationReason{Code: req.ReasonCode, Label: "Rider changed plans"},
			FeeCents: 350,
			Currency: "USD",
			Free:     false,
		}, nil
	}
	svc.SetCancellationRepository(fake)

	got, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{
		ReasonCode: "rider_changed_plan", Note: "note",
	})
	if err != nil {
		t.Fatalf("CancelRideWithReason: %v", err)
	}
	if got.CancellationFeeCents != 350 || got.CancellationReasonCode != "rider_changed_plan" {
		t.Errorf("returned ride = %+v", got)
	}
	if fake.calls != 1 {
		t.Fatalf("atomic calls = %d, want 1", fake.calls)
	}
	if fake.lastReq.Actor != "rider" || fake.lastReq.ReasonCode != "rider_changed_plan" ||
		fake.lastReq.Note != "note" || len(fake.lastReq.ExpectedFrom) != 3 {
		t.Errorf("atomic request = %+v", fake.lastReq)
	}
	if len(fake.lastReq.OutboxEvents) != 1 {
		t.Fatalf("outbox events = %d, want 1", len(fake.lastReq.OutboxEvents))
	}
	ev := fake.lastReq.OutboxEvents[0]
	if ev.EventType != "ride.updated" || ev.DedupKey == nil || *ev.DedupKey != "ride:ride-1:cancelled" {
		t.Errorf("outbox event = %+v", ev)
	}
	var payload map[string]any
	if err := json.Unmarshal(ev.Payload, &payload); err != nil {
		t.Fatalf("decode outbox payload: %v", err)
	}
	if payload["reason"] != "rider_changed_plan" || payload["status"] != "cancelled" {
		t.Errorf("outbox payload = %+v", payload)
	}
	if repo.eventCount() != 1 || repo.events[0].Reason != "rider_changed_plan" {
		t.Errorf("events = %+v, want one with reason code", repo.events)
	}
}

func TestCancelRideWithReasonAtomicMapsOutcomes(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"

	t.Run("already cancelled result writes no event", func(t *testing.T) {
		ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
		svc, repo := newCancelService(ride)
		fake := &stubCancellationRepo{}
		fake.cancelFn = func(_ context.Context, req repository.CancelRideRequest) (*repository.CancelRideResult, error) {
			cancelled := *repo.ride
			cancelled.Status = "cancelled"
			cancelled.CancellationReasonCode = req.ReasonCode
			return &repository.CancelRideResult{Ride: &cancelled, AlreadyCancelled: true}, nil
		}
		svc.SetCancellationRepository(fake)
		got, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "rider_changed_plan"})
		if err != nil || got.Status != "cancelled" {
			t.Fatalf("got=%+v err=%v, want cancelled", got, err)
		}
		if repo.eventCount() != 0 {
			t.Errorf("events = %d, want 0 for already-cancelled replay", repo.eventCount())
		}
	})

	t.Run("conflict re-reads cancelled as idempotent", func(t *testing.T) {
		ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
		svc, repo := newCancelService(ride)
		fake := &stubCancellationRepo{}
		fake.cancelFn = func(_ context.Context, _ repository.CancelRideRequest) (*repository.CancelRideResult, error) {
			repo.mu.Lock()
			repo.ride.Status = "cancelled"
			repo.mu.Unlock()
			return nil, fmt.Errorf("%w: changed", repository.ErrConflict)
		}
		svc.SetCancellationRepository(fake)
		got, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "rider_changed_plan"})
		if err != nil || got.Status != "cancelled" {
			t.Fatalf("got=%+v err=%v, want idempotent cancelled", got, err)
		}
		if repo.eventCount() != 0 {
			t.Errorf("events = %d, want 0", repo.eventCount())
		}
	})

	t.Run("conflict with terminal status becomes cannot cancel", func(t *testing.T) {
		ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
		svc, repo := newCancelService(ride)
		fake := &stubCancellationRepo{}
		fake.cancelFn = func(_ context.Context, _ repository.CancelRideRequest) (*repository.CancelRideResult, error) {
			repo.mu.Lock()
			repo.ride.Status = "in_progress"
			repo.mu.Unlock()
			return nil, fmt.Errorf("%w: changed", repository.ErrConflict)
		}
		svc.SetCancellationRepository(fake)
		_, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "rider_changed_plan"})
		if !errors.Is(err, ErrCannotCancel) {
			t.Fatalf("error = %v, want ErrCannotCancel", err)
		}
	})

	reasonErrCases := []struct {
		name    string
		err     error
		wantMsg string
	}{
		{"unknown", model.ErrCancellationReasonUnknown, "Invalid cancellation reason"},
		{"inactive", model.ErrCancellationReasonInactive, "Cancellation reason is not active"},
		{"not effective", model.ErrCancellationReasonNotEffective, "Cancellation reason is not active"},
		{"not applicable", model.ErrCancellationReasonNotAllowed, "Cancellation reason does not apply to this ride"},
	}
	for _, tc := range reasonErrCases {
		t.Run("reason error "+tc.name, func(t *testing.T) {
			ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
			svc, _ := newCancelService(ride)
			fake := &stubCancellationRepo{}
			fake.cancelFn = func(context.Context, repository.CancelRideRequest) (*repository.CancelRideResult, error) {
				return nil, tc.err
			}
			svc.SetCancellationRepository(fake)
			_, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "rider_changed_plan"})
			var verr *ValidationError
			if !errors.As(err, &verr) || verr.Message != tc.wantMsg {
				t.Fatalf("error = %v, want ValidationError %q", err, tc.wantMsg)
			}
		})
	}

	t.Run("policy configuration failure propagates as internal error", func(t *testing.T) {
		ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
		svc, repo := newCancelService(ride)
		fake := &stubCancellationRepo{}
		fake.cancelFn = func(context.Context, repository.CancelRideRequest) (*repository.CancelRideResult, error) {
			return nil, fmt.Errorf("%w: ride USD != policy EUR", model.ErrCancellationPolicyCurrencyMismatch)
		}
		svc.SetCancellationRepository(fake)
		_, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{ReasonCode: "rider_changed_plan"})
		if err == nil {
			t.Fatal("expected policy error")
		}
		var verr *ValidationError
		if errors.As(err, &verr) {
			t.Fatalf("policy mismatch misclassified as client validation: %v", err)
		}
		if !errors.Is(err, model.ErrCancellationPolicyCurrencyMismatch) {
			t.Fatalf("error = %v, want wrapped ErrCancellationPolicyCurrencyMismatch", err)
		}
		if repo.eventCount() != 0 {
			t.Errorf("events = %d, want 0", repo.eventCount())
		}
	})

	t.Run("missing reason fails before atomic seam", func(t *testing.T) {
		ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
		svc, repo := newCancelService(ride)
		fake := &stubCancellationRepo{}
		svc.SetCancellationRepository(fake)
		_, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{})
		var verr *ValidationError
		if !errors.As(err, &verr) || verr.Message != "Cancellation reason is required" {
			t.Fatalf("error = %v, want ValidationError Cancellation reason is required", err)
		}
		if fake.calls != 0 || repo.updateCalls != 0 || repo.eventCount() != 0 {
			t.Errorf("missing reason called atomic=%d updateCalls=%d events=%d, want 0/0/0",
				fake.calls, repo.updateCalls, repo.eventCount())
		}
	})
}

func TestCancelRideWithReasonConcurrentRequestsAssessOnce(t *testing.T) {
	const riderID = "11111111-1111-1111-1111-111111111111"
	ride := &model.Ride{ID: "ride-1", RiderID: riderID, Status: "pending"}
	svc, repo := newCancelService(ride)

	var stateMu sync.Mutex
	cancelled := false
	assessments := 0
	obligations := 0
	fake := &stubCancellationRepo{}
	fake.cancelFn = func(_ context.Context, req repository.CancelRideRequest) (*repository.CancelRideResult, error) {
		stateMu.Lock()
		defer stateMu.Unlock()
		if cancelled {
			cp := *repo.ride
			cp.Status = "cancelled"
			cp.CancellationReasonCode = "rider_changed_plan"
			return &repository.CancelRideResult{Ride: &cp, AlreadyCancelled: true}, nil
		}
		cancelled = true
		assessments++
		obligations++
		cp := *repo.ride
		cp.Status = "cancelled"
		cp.CancellationReasonCode = req.ReasonCode
		cp.CancellationFeeCents = 350
		cp.CancellationCurrency = "USD"
		return &repository.CancelRideResult{
			Ride:     &cp,
			Reason:   &model.CancellationReason{Code: req.ReasonCode},
			FeeCents: 350,
			Currency: "USD",
		}, nil
	}
	svc.SetCancellationRepository(fake)

	const workers = 8
	var wg sync.WaitGroup
	errs := make(chan error, workers)
	winners := make(chan *model.Ride, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got, err := svc.CancelRideWithReason("ride-1", "rider", riderID, CancellationInput{
				ReasonCode: "rider_changed_plan",
			})
			if err != nil {
				errs <- err
				return
			}
			winners <- got
		}()
	}
	wg.Wait()
	close(errs)
	close(winners)
	for err := range errs {
		t.Fatalf("concurrent cancel error: %v", err)
	}
	count := 0
	for range winners {
		count++
	}
	if count != workers {
		t.Fatalf("successful responses = %d, want %d (idempotent repeat)", count, workers)
	}
	if assessments != 1 || obligations != 1 {
		t.Fatalf("assessments=%d obligations=%d, want 1/1", assessments, obligations)
	}
	if repo.eventCount() != 1 {
		t.Fatalf("events = %d, want exactly 1", repo.eventCount())
	}
}

func TestCancellationServiceAdminHooks(t *testing.T) {
	repo := &stubCancellationRepo{}
	fareRepo := &stubCancellationFareRepo{regions: map[string]*model.FareRegion{
		"cr-sj": {RegionID: "cr-sj", Currency: "USD", Timezone: "America/Costa_Rica"},
	}}
	svc := NewCancellationService(repo, fareRepo)
	ctx := context.Background()
	fixedNow := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	svc.now = func() time.Time { return fixedNow }

	reason, err := svc.CreateCancellationReason(ctx, &model.CancellationReason{
		Code: "  Rider_Changed_Plan ", Label: " Rider changed plans ",
		Actor: "rider", FaultParty: "rider", Active: true,
	})
	if err != nil {
		t.Fatalf("CreateCancellationReason: %v", err)
	}
	if reason.Code != "rider_changed_plan" || reason.EffectiveFrom.IsZero() ||
		len(reason.AppliesToStatuses) != 3 {
		t.Errorf("normalized reason = %+v", reason)
	}
	if _, createErr := svc.CreateCancellationReason(ctx, &model.CancellationReason{
		Code: "bad", Label: "Bad", Actor: "admin", FaultParty: "rider", Active: true,
	}); createErr == nil {
		t.Fatal("invalid actor reason unexpectedly accepted")
	}
	versioned, err := svc.VersionCancellationReason(ctx, &model.CancellationReason{
		Code: "rider_changed_plan", Label: "Rider changed plans v2",
		Actor: "rider", FaultParty: "rider", Active: true,
	})
	if err != nil {
		t.Fatalf("VersionCancellationReason: %v", err)
	}
	if versioned.Label != "Rider changed plans v2" || !repo.lastCloseAt.Equal(fixedNow) {
		t.Errorf("versioned reason = %+v closeAt=%v", versioned, repo.lastCloseAt)
	}

	policy, err := svc.CreateCancellationFeePolicy(ctx, &model.CancellationFeePolicy{
		RegionID: " cr-sj ", Code: "", Name: " Standard ",
		Currency: "usd", FeeType: model.CancellationFeeTypeFixedMinor, FixedMinor: 350,
	})
	if err != nil {
		t.Fatalf("CreateCancellationFeePolicy: %v", err)
	}
	if policy.Code != "standard" || policy.Currency != "USD" || policy.LiableParty != "rider" ||
		len(policy.ChargeOnStatuses) != 2 || !repo.lastCloseAt.Equal(fixedNow) {
		t.Errorf("normalized policy = %+v closeAt=%v", policy, repo.lastCloseAt)
	}

	_, err = svc.CreateCancellationFeePolicy(ctx, &model.CancellationFeePolicy{
		RegionID: "cr-sj", Code: "standard", Currency: "EUR",
		FeeType: model.CancellationFeeTypeFixedMinor, FixedMinor: 350,
	})
	var verr *ValidationError
	if !errors.As(err, &verr) || verr.Message != "Cancellation fee policy currency must match the region currency" {
		t.Errorf("currency mismatch error = %v, want ValidationError region currency", err)
	}
	_, err = svc.CreateCancellationFeePolicy(ctx, &model.CancellationFeePolicy{
		RegionID: "missing", Code: "standard", Currency: "USD",
		FeeType: model.CancellationFeeTypeFixedMinor, FixedMinor: 350,
	})
	if !errors.As(err, &verr) || verr.Message != "Region has no pricing configuration" {
		t.Errorf("missing region error = %v, want ValidationError region config", err)
	}

	if _, err := svc.ArchiveCancellationReason(ctx, "reason-id", fixedNow); err != nil || repo.archivedReason == nil || repo.archivedReason.Active {
		t.Errorf("ArchiveCancellationReason: err=%v archived=%+v", err, repo.archivedReason)
	}
	if _, err := svc.ArchiveCancellationFeePolicy(ctx, "policy-id", fixedNow); err != nil || repo.archivedPolicy == nil {
		t.Errorf("ArchiveCancellationFeePolicy: err=%v archived=%+v", err, repo.archivedPolicy)
	}
	if _, err := svc.ArchiveCancellationReason(ctx, " ", fixedNow); err == nil {
		t.Error("blank reason id archive unexpectedly succeeded")
	}
}
