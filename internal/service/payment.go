package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strconv"
	"strings"
	"time"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// ChargeRequest is the provider-facing payment request. All amounts crossing
// this boundary are integer minor units and IdempotencyKey is the stable
// attempt key persisted before the call (reused if a stale attempt is
// reclaimed, so recovery never starts a second charge contract).
type ChargeRequest struct {
	AttemptID       string
	RideID          string
	RiderID         string
	PaymentMethodID string
	AmountCents     int64
	Currency        string
	IdempotencyKey  string
}

// ChargeResult is the provider outcome. ProviderChargeID is the provider's
// charge reference on success; FailureCode is mapped to the fixed public code
// set by providerFailureCode (unknown/arbitrary text becomes payment_failed).
type ChargeResult struct {
	ProviderChargeID string
	FailureCode      string
	FailureDetail    string
}

// PaymentProcessor is the external-charge seam. The context carries the
// PAYMENT_CHARGE_TIMEOUT deadline; production leaves the processor nil (honest
// pending) and tests inject a deterministic fake.
type PaymentProcessor interface {
	Charge(ctx context.Context, req ChargeRequest) (ChargeResult, error)
}

// PaymentFailureError lets a processor supply a short public-safe failure
// code (e.g. "card_declined"). Anything not marked with this type is stored as
// the generic "payment_failed" code while the raw error stays server-side in
// the attempt's failure_detail / server log.
type PaymentFailureError struct {
	Reason string
}

func (e *PaymentFailureError) Error() string { return e.Reason }

// PaymentService owns the payment domain operations that RideService delegates
// to: durable attempt claiming, provider invocation outside any DB
// transaction, CAS finalization, payment-method changes and retry rules.
type PaymentService struct {
	rideRepo      repository.RideRepository
	attempts      repository.PaymentAttemptRepository
	methods       repository.PaymentMethodRepository
	domain        repository.PaymentDomainRepository
	processor     PaymentProcessor
	provider      PaymentProviderAdapter
	chargeTimeout time.Duration
	outbox        *OutboxService
}

func NewPaymentService(rideRepo repository.RideRepository) *PaymentService {
	return &PaymentService{
		rideRepo:      rideRepo,
		chargeTimeout: config.DefaultPaymentChargeTimeout,
	}
}

func (s *PaymentService) SetAttemptRepository(repo repository.PaymentAttemptRepository) {
	s.attempts = repo
}

func (s *PaymentService) SetPaymentMethodRepository(repo repository.PaymentMethodRepository) {
	s.methods = repo
}

func (s *PaymentService) SetPaymentProcessor(p PaymentProcessor) {
	s.processor = p
}

// SetPaymentDomainRepository wires the first-class payment domain store used
// for obligations, ledger reads and admin operations. Nil keeps the legacy
// attempt-only path usable for isolated unit harnesses.
func (s *PaymentService) SetPaymentDomainRepository(repo repository.PaymentDomainRepository) {
	s.domain = repo
}

// SetPaymentProviderAdapter wires the full provider adapter seam (authorize/
// capture/refund/void/status/webhook verification). Production may leave it
// nil; the legacy Charge-only PaymentProcessor seam remains supported.
func (s *PaymentService) SetPaymentProviderAdapter(adapter PaymentProviderAdapter) {
	s.provider = adapter
}

func (s *PaymentService) SetChargeTimeout(timeout time.Duration) {
	s.chargeTimeout = timeout
}

// SetOutbox installs the optional outbox producer used for post-commit
// payment.updated/audit events. Nil is the documented no-outbox harness mode.
func (s *PaymentService) SetOutbox(outbox *OutboxService) {
	if s != nil {
		s.outbox = outbox
	}
}

func (s *PaymentService) enqueuePaymentOutbox(eventType, aggregateID string, payload map[string]any, dedupKey string) {
	if s == nil || s.outbox == nil {
		return
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		log.Printf("[outbox] payment %s: encode %s failed: %v", aggregateID, eventType, err)
		return
	}
	event := &model.OutboxEvent{
		AggregateType: "payment",
		AggregateID:   aggregateID,
		EventType:     eventType,
		Payload:       raw,
	}
	if dedupKey != "" {
		key := dedupKey
		event.DedupKey = &key
	}
	if err := s.outbox.Enqueue(context.Background(), event); err != nil {
		log.Printf("[outbox] payment %s: enqueue %s failed: %v", aggregateID, eventType, err)
	}
}

func (s *PaymentService) effectiveTimeout() time.Duration {
	if s.chargeTimeout <= 0 {
		return config.DefaultPaymentChargeTimeout
	}
	return s.chargeTimeout
}

// UpdatePaymentMethod links a new rider-owned payment method inside the
// repository's ride-row-locked transaction and returns the updated ride. A nil
// paymentMethodID unlinks the ride's method (there is no default method).
func (s *PaymentService) UpdatePaymentMethod(rideID, riderID string, paymentMethodID *string) (*model.Ride, error) {
	return s.UpdatePaymentMethodWithVersion(rideID, riderID, paymentMethodID, nil)
}

// UpdatePaymentMethodWithVersion is UpdatePaymentMethod with an optional
// client-supplied expected ride version (migration 044). When omitted, the
// version the service loaded before the locked transaction is used so a
// concurrent transition/edit is still caught as a 409 conflict.
func (s *PaymentService) UpdatePaymentMethodWithVersion(rideID, riderID string, paymentMethodID *string, expectedVersion *int64) (*model.Ride, error) {
	actor := authz.NewRiderActor(riderID)
	ride, findErr := s.rideRepo.FindByID(rideID)
	if findErr != nil {
		if errors.Is(findErr, repository.ErrNotFound) {
			return nil, ErrNotRideRider
		}
		return nil, findErr
	}
	if decision := authz.CanModifyRide(actor, *ride, authz.RideActionUpdatePaymentMethod); !decision.Allowed {
		if decision.Reason == authz.ReasonInvalidState {
			return nil, ErrPaymentMethodLocked
		}
		return nil, ErrNotRideRider
	}
	req := repository.UpdateRidePaymentMethodRequest{
		RideID:          rideID,
		RiderID:         riderID,
		PaymentMethodID: paymentMethodID,
	}
	if expectedVersion != nil {
		v := *expectedVersion
		req.ExpectedVersion = &v
	} else if ride.Version > 0 {
		v := ride.Version
		req.ExpectedVersion = &v
	}
	updated, err := s.rideRepo.UpdateRidePaymentMethodForRider(context.Background(), req)
	if err != nil {
		switch {
		case errors.Is(err, repository.ErrPaymentMethodNotFound),
			errors.Is(err, repository.ErrPaymentAttemptInProgress):
			return nil, err
		case errors.Is(err, repository.ErrStaleVersion):
			return nil, fmt.Errorf("%w: %w", ErrPaymentMethodLocked, err)
		case errors.Is(err, repository.ErrPaymentMethodLocked):
			return nil, fmt.Errorf("%w: %w", ErrPaymentMethodLocked, err)
		case errors.Is(err, repository.ErrNotFound):
			return nil, ErrNotRideRider
		default:
			return nil, err
		}
	}
	if s.outbox != nil {
		s.enqueuePaymentOutbox("payment.method_updated", rideID, map[string]any{
			"ride_id":           rideID,
			"payment_method_id": paymentMethodID,
			"status":            updated.PaymentStatus,
		}, "payment-method:"+rideID+":"+strconv.FormatInt(updated.Version, 10))
	}
	return updated, nil
}

// RetryPayment attempts the external charge again for a completed ride that is
// not already paid. A processor decline is persisted as failed and returned as
// a ride outcome; a missing processor, an in-progress active attempt or a
// persistence failure errors.
func (s *PaymentService) RetryPayment(rideID, riderID string) (*model.Ride, error) {
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, err
	}
	decision := authz.CanModifyRide(authz.NewRiderActor(riderID), *ride, authz.RideActionRetryPayment)
	if !decision.Allowed {
		if decision.Reason != authz.ReasonInvalidState {
			return nil, ErrNotRideRider
		}
		switch {
		case ride.Status != "completed":
			return nil, fmt.Errorf("%w: ride is not completed", ErrPaymentRetryNotAllowed)
		case ride.PaymentStatus == model.PaymentStatusPaid:
			return nil, fmt.Errorf("%w: payment is already paid", ErrPaymentRetryNotAllowed)
		default:
			return nil, fmt.Errorf("%w: payment method is required", ErrPaymentRetryNotAllowed)
		}
	}
	if s.processor == nil && s.provider == nil {
		return nil, ErrPaymentProcessorUnavailable
	}
	if err := s.ensureRideObligation(context.Background(), ride); err != nil {
		return nil, err
	}
	if err := s.chargeAttempt(context.Background(), ride, time.Now()); err != nil {
		return nil, err
	}
	return ride, nil
}

// ProcessCompletionPayment is the completion hook: it records the ride's
// payment obligation (even when no processor/method exists, so the domain
// stays honestly pending rather than disappearing) and then attempts the
// optional charge after the final fare is known. A processor decline records
// failed without undoing completion or the driver credit; a concurrent active
// attempt is logged and left alone rather than failing the already-committed
// completion; persistence errors propagate so a failed write never answers
// success.
func (s *PaymentService) ProcessCompletionPayment(ctx context.Context, ride *model.Ride, now time.Time) error {
	if err := s.ensureRideObligation(ctx, ride); err != nil {
		return err
	}
	if err := s.chargeAttempt(ctx, ride, now); err != nil {
		if errors.Is(err, repository.ErrPaymentAttemptInProgress) {
			log.Printf("ride %s: completion payment skipped: another payment attempt is in progress", ride.ID)
			return nil
		}
		return err
	}
	return nil
}

func (s *PaymentService) ensureRideObligation(ctx context.Context, ride *model.Ride) error {
	if s.domain == nil || ride == nil {
		return nil
	}
	amountCents, cerr := model.MajorToCents(ride.TotalFare)
	if cerr != nil || amountCents <= 0 {
		return nil
	}
	currency := config.DefaultFareCurrency
	if ride.FareCurrency != nil && strings.TrimSpace(*ride.FareCurrency) != "" {
		currency = strings.TrimSpace(*ride.FareCurrency)
	}
	if _, err := s.domain.EnsureRideObligation(ctx, repository.EnsurePaymentRequest{
		RideID:          ride.ID,
		RiderID:         ride.RiderID,
		DriverID:        ride.DriverID,
		PaymentMethodID: ride.PaymentMethodID,
		Kind:            model.PaymentKindRideFare,
		AmountCents:     amountCents,
		Currency:        currency,
	}); err != nil {
		return fmt.Errorf("record ride payment obligation: %w", err)
	}
	return nil
}

// chargeAttempt claims (or recovers) the ride's active attempt, calls the
// provider OUTSIDE any transaction under a bounded context, then CAS-finalizes
// both the attempt and the ride's payment outcome. A nil processor or missing
// method is honest pending: nothing is charged and no fake paid is written.
func (s *PaymentService) chargeAttempt(ctx context.Context, ride *model.Ride, now time.Time) error {
	if s.processor == nil && s.provider == nil {
		return nil
	}
	if ride.PaymentMethodID == nil || *ride.PaymentMethodID == "" {
		return nil
	}
	if s.attempts == nil {
		return errors.New("payment attempt repository is not configured")
	}
	amountCents, cerr := model.MajorToCents(ride.TotalFare)
	if cerr != nil || amountCents <= 0 {
		return nil
	}
	currency := config.DefaultFareCurrency
	if ride.FareCurrency != nil && strings.TrimSpace(*ride.FareCurrency) != "" {
		currency = strings.TrimSpace(*ride.FareCurrency)
	}
	timeout := s.effectiveTimeout()
	staleBefore := time.Time{}
	if timeout > 0 {
		// An attempt still processing beyond two charge timeouts is recoverable:
		// reclaim the SAME row/key rather than creating a new charge contract.
		staleBefore = time.Now().Add(-2 * timeout)
	}
	attempt, err := s.attempts.ClaimAttempt(ctx, repository.ClaimAttemptRequest{
		RideID:          ride.ID,
		RiderID:         ride.RiderID,
		PaymentMethodID: ride.PaymentMethodID,
		AmountCents:     amountCents,
		Currency:        currency,
		StaleBefore:     staleBefore,
	})
	if err != nil {
		return fmt.Errorf("claim payment attempt: %w", err)
	}

	methodID := ""
	if attempt.PaymentMethodID != nil {
		methodID = *attempt.PaymentMethodID
	}
	chargeCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req := ChargeRequest{
		AttemptID:       attempt.ID,
		RideID:          ride.ID,
		RiderID:         ride.RiderID,
		PaymentMethodID: methodID,
		AmountCents:     attempt.AmountCents,
		Currency:        attempt.Currency,
		IdempotencyKey:  attempt.ProviderIdempotencyKey,
	}
	var result ChargeResult
	var chargeErr error
	if s.processor != nil {
		result, chargeErr = s.processor.Charge(chargeCtx, req)
	} else {
		providerResult, perr := s.provider.Capture(chargeCtx, PaymentProviderRequest{
			AttemptID:       req.AttemptID,
			RideID:          req.RideID,
			RiderID:         req.RiderID,
			PaymentMethodID: req.PaymentMethodID,
			AmountCents:     req.AmountCents,
			Currency:        req.Currency,
			IdempotencyKey:  req.IdempotencyKey,
		})
		result = ChargeResult{
			ProviderChargeID: providerResult.ProviderReference,
			FailureCode:      providerResult.FailureCode,
			FailureDetail:    providerResult.FailureDetail,
		}
		chargeErr = perr
	}

	finalize := repository.FinalizeAttemptRequest{
		AttemptID:        attempt.ID,
		ProviderChargeID: result.ProviderChargeID,
		FinishedAt:       now,
	}
	if chargeErr != nil || result.FailureCode != "" {
		code, detail := providerFailureCode(chargeErr, result)
		finalize.Status = model.PaymentAttemptStatusFailed
		finalize.FailureCode = code
		finalize.FailureDetail = detail
		log.Printf("ride %s: payment attempt %s failed (code=%s): %s", ride.ID, attempt.ID, code, detail)
	} else {
		finalize.Status = model.PaymentAttemptStatusPaid
	}
	finalized, ferr := s.attempts.FinalizeAttempt(ctx, finalize)
	if ferr != nil {
		return fmt.Errorf("finalize payment attempt: %w", ferr)
	}
	applyAttemptOutcome(ride, finalized)
	if s.outbox != nil {
		s.enqueuePaymentOutbox("payment.updated", ride.ID, map[string]any{
			"ride_id":            ride.ID,
			"attempt_id":         finalized.ID,
			"payment_status":     finalized.Status,
			"failure_code":       finalized.FailureCode,
			"provider_charge_id": finalized.ProviderChargeID,
		}, "payment-attempt:"+finalized.ID+":"+finalized.Status)
	}
	return nil
}

// providerFailureCode maps any provider error/result to the fixed public
// failure-code set. Raw provider text is kept ONLY in detail (the attempt's
// server-side failure_detail and the server log), never in the public code.
func providerFailureCode(err error, result ChargeResult) (code, detail string) {
	rawCode := strings.TrimSpace(result.FailureCode)
	detail = strings.TrimSpace(result.FailureDetail)
	appendDetail := func(s string) {
		s = strings.TrimSpace(s)
		if s == "" {
			return
		}
		if detail == "" {
			detail = s
			return
		}
		if !strings.Contains(detail, s) {
			detail += "; " + s
		}
	}

	if rawCode != "" && !model.IsPublicPaymentFailureCode(strings.ToLower(rawCode)) {
		appendDetail(rawCode)
	}
	if err != nil {
		appendDetail(err.Error())
		var pe *PaymentFailureError
		if errors.As(err, &pe) {
			if reason := strings.TrimSpace(pe.Reason); reason != "" {
				if !model.IsPublicPaymentFailureCode(strings.ToLower(reason)) {
					appendDetail(reason)
				}
				rawCode = reason
			}
		}
	}
	return model.NormalizePaymentFailureCode(rawCode), detail
}

func applyAttemptOutcome(ride *model.Ride, attempt *model.PaymentAttempt) {
	if attempt == nil {
		return
	}
	finished := time.Now()
	if attempt.FinishedAt != nil {
		finished = *attempt.FinishedAt
	}
	switch attempt.Status {
	case model.PaymentAttemptStatusPaid:
		ride.PaymentStatus = model.PaymentStatusPaid
		ride.PaymentPaidAt = &finished
		ride.PaymentFailedAt = nil
		ride.PaymentFailureReason = ""
	case model.PaymentAttemptStatusFailed:
		ride.PaymentStatus = model.PaymentStatusFailed
		ride.PaymentPaidAt = nil
		ride.PaymentFailedAt = &finished
		ride.PaymentFailureReason = attempt.FailureCode
	}
}
