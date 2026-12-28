package service

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

type fakeOutboxRepo struct {
	mu sync.Mutex

	enqueued   []*model.OutboxEvent
	enqueueErr error
	enqueueTx  []*model.OutboxEvent

	claimEvents []model.OutboxEvent
	claimErr    error
	claimReqs   []repository.OutboxClaimRequest

	successCalls []outboxSuccessCall
	successErr   error

	failureCalls  []repository.OutboxFailureRequest
	failureResult []*model.OutboxEvent
	failureErr    error
}

type outboxSuccessCall struct {
	id        string
	claimerID string
	now       time.Time
}

func (f *fakeOutboxRepo) Enqueue(_ context.Context, event *model.OutboxEvent) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.enqueueErr != nil {
		return f.enqueueErr
	}
	f.enqueued = append(f.enqueued, event)
	return nil
}

func (f *fakeOutboxRepo) EnqueueTx(_ context.Context, _ *sqlx.Tx, event *model.OutboxEvent) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.enqueueErr != nil {
		return f.enqueueErr
	}
	f.enqueueTx = append(f.enqueueTx, event)
	return nil
}

func (f *fakeOutboxRepo) Claim(_ context.Context, req repository.OutboxClaimRequest) ([]model.OutboxEvent, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.claimReqs = append(f.claimReqs, req)
	if f.claimErr != nil {
		return nil, f.claimErr
	}
	return append([]model.OutboxEvent(nil), f.claimEvents...), nil
}

func (f *fakeOutboxRepo) FinalizeSuccess(_ context.Context, id, claimerID string, now time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.successCalls = append(f.successCalls, outboxSuccessCall{id: id, claimerID: claimerID, now: now})
	return f.successErr
}

func (f *fakeOutboxRepo) FinalizeFailure(_ context.Context, req repository.OutboxFailureRequest) (*model.OutboxEvent, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	idx := len(f.failureCalls)
	f.failureCalls = append(f.failureCalls, req)
	if f.failureErr != nil {
		return nil, f.failureErr
	}
	if idx < len(f.failureResult) {
		return f.failureResult[idx], nil
	}
	return &model.OutboxEvent{ID: req.ID, Status: model.OutboxStatusPending, Attempts: 1}, nil
}

func (f *fakeOutboxRepo) GetByID(context.Context, string) (*model.OutboxEvent, error) {
	return nil, repository.ErrNotFound
}

func (f *fakeOutboxRepo) GetByDedupKey(context.Context, string) (*model.OutboxEvent, error) {
	return nil, repository.ErrNotFound
}

type observedOutcome struct {
	event   model.OutboxEvent
	outcome OutboxOutcome
	err     error
}

func newTestOutboxService(repo repository.OutboxRepository, dispatcher OutboxDispatcher, now time.Time) (*OutboxService, *[]observedOutcome) {
	svc := NewOutboxService(repo, dispatcher)
	svc.SetClaimerID("worker-test")
	svc.SetClock(func() time.Time { return now })
	observed := []observedOutcome{}
	svc.SetObserver(OutboxObserverFunc(func(_ context.Context, event model.OutboxEvent, outcome OutboxOutcome, err error) {
		observed = append(observed, observedOutcome{event: event, outcome: outcome, err: err})
	}))
	return svc, &observed
}

func TestOutboxServiceRunOnceDeliversAndFinalizes(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	repo := &fakeOutboxRepo{claimEvents: []model.OutboxEvent{{
		ID: "evt-1", AggregateType: "ride", AggregateID: "ride-1",
		EventType: "ride.updated", Status: model.OutboxStatusProcessing, Attempts: 1,
		MaxAttempts: 5,
	}}}
	var dispatched []model.OutboxEvent
	dispatcher := OutboxDispatcherFunc(func(_ context.Context, event model.OutboxEvent) error {
		dispatched = append(dispatched, event)
		return nil
	})
	svc, observed := newTestOutboxService(repo, dispatcher, now)
	svc.SetBatchSize(7)
	svc.SetLease(45 * time.Second)

	result, err := svc.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("RunOnce: %v", err)
	}
	if result.Claimed != 1 || result.Processed != 1 || result.Retried != 0 || result.DeadLettered != 0 {
		t.Fatalf("result = %+v", result)
	}
	if len(dispatched) != 1 || dispatched[0].ID != "evt-1" {
		t.Fatalf("dispatched = %+v", dispatched)
	}
	if len(repo.claimReqs) != 1 {
		t.Fatalf("claim calls = %d", len(repo.claimReqs))
	}
	req := repo.claimReqs[0]
	if req.ClaimerID != "worker-test" || req.Limit != 7 || req.Lease != 45*time.Second || !req.Now.Equal(now) {
		t.Errorf("claim request = %+v", req)
	}
	if len(repo.successCalls) != 1 || repo.successCalls[0].id != "evt-1" ||
		repo.successCalls[0].claimerID != "worker-test" || !repo.successCalls[0].now.Equal(now) {
		t.Errorf("finalize success calls = %+v", repo.successCalls)
	}
	if len(*observed) != 1 || (*observed)[0].outcome != OutboxOutcomeDelivered || (*observed)[0].err != nil {
		t.Errorf("observed = %+v", *observed)
	}
}

func TestOutboxServiceRunOnceRetriesDeadLettersAndContinues(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	repo := &fakeOutboxRepo{
		claimEvents: []model.OutboxEvent{
			{ID: "evt-ok", EventType: "ok"},
			{ID: "evt-retry", EventType: "retry"},
			{ID: "evt-dead", EventType: "dead"},
		},
		failureResult: []*model.OutboxEvent{
			{ID: "evt-retry", Status: model.OutboxStatusPending, Attempts: 2,
				LastError: "temporary", AvailableAt: now.Add(2 * time.Second)},
			{ID: "evt-dead", Status: model.OutboxStatusDead, Attempts: 3, LastError: "boom"},
		},
	}
	dispatcher := OutboxDispatcherFunc(func(_ context.Context, event model.OutboxEvent) error {
		if event.ID == "evt-ok" {
			return nil
		}
		if event.ID == "evt-dead" {
			return errors.New("boom")
		}
		return errors.New("temporary")
	})
	svc, observed := newTestOutboxService(repo, dispatcher, now)
	svc.SetBackoff(2*time.Second, 10*time.Second)

	result, err := svc.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("RunOnce: %v", err)
	}
	if result.Claimed != 3 || result.Processed != 1 || result.Retried != 1 || result.DeadLettered != 1 {
		t.Fatalf("result = %+v", result)
	}
	if len(repo.failureCalls) != 2 {
		t.Fatalf("failure calls = %d", len(repo.failureCalls))
	}
	for i, req := range repo.failureCalls {
		if req.ClaimerID != "worker-test" || !req.Now.Equal(now) ||
			req.BackoffBase != 2*time.Second || req.BackoffMax != 10*time.Second {
			t.Errorf("failure[%d] = %+v", i, req)
		}
	}
	if repo.failureCalls[0].ID != "evt-retry" || repo.failureCalls[0].LastError != "temporary" {
		t.Errorf("failure[0] = %+v", repo.failureCalls[0])
	}
	if repo.failureCalls[1].ID != "evt-dead" || repo.failureCalls[1].LastError != "boom" {
		t.Errorf("failure[1] = %+v", repo.failureCalls[1])
	}
	if len(*observed) != 3 {
		t.Fatalf("observed = %+v", *observed)
	}
	gotOutcomes := map[string]OutboxOutcome{}
	for _, o := range *observed {
		gotOutcomes[o.event.ID] = o.outcome
	}
	if gotOutcomes["evt-ok"] != OutboxOutcomeDelivered ||
		gotOutcomes["evt-retry"] != OutboxOutcomeRetried ||
		gotOutcomes["evt-dead"] != OutboxOutcomeDeadLettered {
		t.Errorf("outcomes = %+v", gotOutcomes)
	}
}

func TestOutboxServiceRunOnceRecoversDispatcherPanic(t *testing.T) {
	now := time.Now().UTC()
	repo := &fakeOutboxRepo{claimEvents: []model.OutboxEvent{{ID: "evt-panic"}}}
	dispatcher := OutboxDispatcherFunc(func(context.Context, model.OutboxEvent) error {
		panic("handler exploded")
	})
	svc, observed := newTestOutboxService(repo, dispatcher, now)

	result, err := svc.RunOnce(context.Background())
	if err != nil {
		t.Fatalf("RunOnce: %v", err)
	}
	if result.Retried != 1 {
		t.Fatalf("result = %+v", result)
	}
	if len(repo.failureCalls) != 1 || !strings.Contains(repo.failureCalls[0].LastError, "handler exploded") {
		t.Fatalf("failure calls = %+v", repo.failureCalls)
	}
	if len(*observed) != 1 || (*observed)[0].outcome != OutboxOutcomeRetried {
		t.Errorf("observed = %+v", *observed)
	}
}

func TestOutboxServiceRunOnceLeaseLost(t *testing.T) {
	now := time.Now().UTC()
	repo := &fakeOutboxRepo{
		claimEvents: []model.OutboxEvent{{ID: "evt-1"}, {ID: "evt-2"}},
		successErr:  repository.ErrOutboxLeaseLost,
		failureErr:  repository.ErrOutboxLeaseLost,
	}
	dispatcher := OutboxDispatcherFunc(func(_ context.Context, event model.OutboxEvent) error {
		if event.ID == "evt-2" {
			return errors.New("fail")
		}
		return nil
	})
	svc, observed := newTestOutboxService(repo, dispatcher, now)

	result, err := svc.RunOnce(context.Background())
	if err == nil || !errors.Is(err, repository.ErrOutboxLeaseLost) {
		t.Fatalf("RunOnce err = %v, want ErrOutboxLeaseLost", err)
	}
	if result.LeaseLost != 2 || result.Processed != 0 || result.Retried != 0 {
		t.Fatalf("result = %+v", result)
	}
	if len(*observed) != 2 {
		t.Fatalf("observed = %+v", *observed)
	}
	for _, o := range *observed {
		if o.outcome != OutboxOutcomeLeaseLost {
			t.Errorf("outcome = %+v", o)
		}
	}
}

func TestOutboxServiceRunOnceFinalizeError(t *testing.T) {
	now := time.Now().UTC()
	repo := &fakeOutboxRepo{
		claimEvents: []model.OutboxEvent{{ID: "evt-1"}},
		successErr:  errors.New("db down"),
	}
	dispatcher := OutboxDispatcherFunc(func(context.Context, model.OutboxEvent) error { return nil })
	svc, observed := newTestOutboxService(repo, dispatcher, now)
	result, err := svc.RunOnce(context.Background())
	if err == nil || !strings.Contains(err.Error(), "db down") {
		t.Fatalf("RunOnce err = %v", err)
	}
	if result.FinalizeFailed != 1 {
		t.Fatalf("result = %+v", result)
	}
	if len(*observed) != 1 || (*observed)[0].outcome != OutboxOutcomeFinalizeFailed {
		t.Errorf("observed = %+v", *observed)
	}
}

func TestOutboxServiceClaimErrorAndDispatcherMissing(t *testing.T) {
	ctx := context.Background()
	claimErr := errors.New("claim failed")
	repo := &fakeOutboxRepo{claimErr: claimErr}
	svc := NewOutboxService(repo, OutboxDispatcherFunc(func(context.Context, model.OutboxEvent) error { return nil }))
	if _, err := svc.RunOnce(ctx); !errors.Is(err, claimErr) {
		t.Fatalf("RunOnce err = %v, want claim error", err)
	}

	svcNoDispatcher := NewOutboxService(repo, nil)
	if _, err := svcNoDispatcher.RunOnce(ctx); err == nil {
		t.Fatal("RunOnce without dispatcher = nil error, want error")
	}
}

func TestOutboxServiceEnqueueAndNilSafety(t *testing.T) {
	ctx := context.Background()
	event := &model.OutboxEvent{EventType: "ride.updated"}
	repo := &fakeOutboxRepo{}
	svc := NewOutboxService(repo, nil)
	if err := svc.Enqueue(ctx, event); err != nil {
		t.Fatalf("Enqueue: %v", err)
	}
	if len(repo.enqueued) != 1 {
		t.Fatalf("enqueued = %d", len(repo.enqueued))
	}
	if err := svc.EnqueueTx(ctx, nil, event); err == nil {
		t.Fatal("EnqueueTx with nil tx = nil error")
	}
	tx := &sqlx.Tx{}
	if err := svc.EnqueueTx(ctx, tx, event); err != nil {
		t.Fatalf("EnqueueTx: %v", err)
	}
	if len(repo.enqueueTx) != 1 {
		t.Fatalf("enqueueTx = %d", len(repo.enqueueTx))
	}
	if err := svc.Enqueue(ctx, nil); err != nil {
		t.Fatalf("Enqueue nil event passed to fake: %v", err)
	}

	var nilSvc *OutboxService
	if err := nilSvc.Enqueue(ctx, event); err != nil {
		t.Fatalf("nil Enqueue: %v", err)
	}
	if err := nilSvc.EnqueueTx(ctx, nil, event); err != nil {
		t.Fatalf("nil EnqueueTx: %v", err)
	}
	if result, err := nilSvc.RunOnce(ctx); err != nil || result != (OutboxBatchResult{}) {
		t.Fatalf("nil RunOnce = %+v, %v", result, err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if err := nilSvc.Run(cancelled, time.Hour); err != nil {
		t.Fatalf("nil Run: %v", err)
	}
	if err := NewOutboxService(nil, nil).Run(cancelled, time.Hour); err != nil {
		t.Fatalf("unconfigured Run: %v", err)
	}
	if result, err := NewOutboxService(nil, nil).RunOnce(ctx); err != nil || result != (OutboxBatchResult{}) {
		t.Fatalf("unconfigured RunOnce = %+v, %v", result, err)
	}
}

func TestOutboxServiceRunStopsOnCancel(t *testing.T) {
	now := time.Now().UTC()
	repo := &fakeOutboxRepo{}
	svc, _ := newTestOutboxService(repo, OutboxDispatcherFunc(func(context.Context, model.OutboxEvent) error {
		return nil
	}), now)
	svc.SetPollInterval(time.Millisecond)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- svc.Run(ctx, time.Millisecond) }()
	time.Sleep(5 * time.Millisecond)
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Run returned %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("Run did not stop after context cancel")
	}
}
