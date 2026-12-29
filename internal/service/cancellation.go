package service

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"
	"unicode/utf8"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/websocket"
)

// CancellationInput is the validated cancellation detail accepted by the cancel
// endpoints. ReasonCode is required on every request, including repeats.
type CancellationInput struct {
	ReasonCode string
	Note       string
}

const maxCancellationNoteRunes = 500

// CancellationOptionResult is one server-evaluated reason option in the
// read-only cancellation preview. Money is integer minor units in Currency;
// deadlines are informational server-clock boundaries and never replace the
// commit-time re-evaluation.
type CancellationOptionResult struct {
	ReasonCode         string
	Label              string
	FaultParty         string
	Chargeable         bool
	FeeCents           int64
	Currency           string
	WaiverReason       string
	FreeCancelUntil    *time.Time
	WaitThresholdUntil *time.Time
	PolicyCode         string
}

// CancellationOptionsResult is the rider/driver read-only cancellation
// preview. Non-cancellable states answer Cancellable=false with an empty
// Options slice.
type CancellationOptionsResult struct {
	RideID      string
	Status      string
	Actor       string
	AsOf        time.Time
	Currency    string
	Cancellable bool
	Options     []CancellationOptionResult
}

// SetCancellationClock injects a deterministic clock for cancellation
// preview/commit tests. Nil restores time.Now.
func (s *RideService) SetCancellationClock(now func() time.Time) {
	if s != nil {
		s.cancellationNow = now
	}
}

func (s *RideService) cancellationTime() time.Time {
	if s != nil && s.cancellationNow != nil {
		return s.cancellationNow().UTC()
	}
	return time.Now().UTC()
}

func cancellationValidationError(err error) error {
	switch {
	case errors.Is(err, model.ErrCancellationReasonUnknown):
		return &ValidationError{Message: "Invalid cancellation reason", cause: err}
	case errors.Is(err, model.ErrCancellationReasonInactive),
		errors.Is(err, model.ErrCancellationReasonNotEffective):
		return &ValidationError{Message: "Cancellation reason is not active", cause: err}
	case errors.Is(err, model.ErrCancellationReasonNotAllowed):
		return &ValidationError{Message: "Cancellation reason does not apply to this ride", cause: err}
	default:
		return nil
	}
}

func (s *RideService) validateCancellationReasonForRepeat(ctx context.Context, ride *model.Ride, code string) error {
	if ride == nil {
		return nil
	}
	if s.cancellations == nil {
		return errors.New("cancellation repository is not configured")
	}
	now := s.cancellationTime()
	regionID := ""
	if ride.FareRegionID != nil {
		regionID = strings.TrimSpace(*ride.FareRegionID)
	}
	reason, err := s.cancellations.FindCancellationReason(ctx, code, regionID, now)
	if err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return cancellationValidationError(fmt.Errorf("%w: %w", model.ErrCancellationReasonUnknown, err))
		}
		return err
	}
	if verr := model.ValidateCancellationReasonForCancel(reason, "", ride.Status, now, false); verr != nil {
		return cancellationValidationError(verr)
	}
	return nil
}

// CancelRideWithReason is the explicit-reason cancellation path. It preserves
// the existing ownership/idempotency/race contract while validating the reason
// catalog, evaluating and snapshotting the region fee policy, and (when wired)
// atomically recording the cancellation + payment obligation/ledger + outbox.
func (s *RideService) CancelRideWithReason(rideID, actor, callerID string, input CancellationInput) (*model.Ride, error) {
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, err
	}

	decision := authz.CanModifyRide(serviceActor(actor, callerID), *ride, authz.RideActionCancel)
	if !decision.Allowed {
		switch decision.Reason {
		case authz.ReasonInvalidState:
			return nil, fmt.Errorf("%w: status=%s", ErrCannotCancel, ride.Status)
		default:
			if actor == "driver" {
				return nil, ErrNotRideDriver
			}
			return nil, ErrNotRideRider
		}
	}

	reasonCode := model.NormalizeCancellationReasonCode(input.ReasonCode)
	note := strings.TrimSpace(input.Note)
	if reasonCode == "" {
		return nil, &ValidationError{Message: "Cancellation reason is required"}
	}
	if utf8.RuneCountInString(note) > maxCancellationNoteRunes {
		return nil, &ValidationError{Message: "Cancellation note must be 500 characters or fewer"}
	}

	if s.cancellations == nil {
		return nil, errors.New("cancellation repository is not configured")
	}

	if ride.Status == "cancelled" {
		if verr := s.validateCancellationReasonForRepeat(context.Background(), ride, reasonCode); verr != nil {
			return nil, verr
		}
		// Idempotent repeat: no second event, fee, ledger or outbox row, but
		// defensively close a phantom parked offer and notify only that new
		// offered-driver recipient (plan §2.2).
		s.notifyCancelledFromIdempotentRepeat(ride, actor)
		return ride, nil
	}

	now := s.cancellationTime()
	event := rideUpdatedOutboxEvent(rideID, ride.Status, "cancelled", actor, reasonCode, now)
	result, err := s.cancellations.CancelRideAtomic(context.Background(), repository.CancelRideRequest{
		RideID:       rideID,
		Actor:        actor,
		ReasonCode:   reasonCode,
		Note:         note,
		ExpectedFrom: model.ValidCancellationStatuses(),
		Now:          now,
		OutboxEvents: []model.OutboxEvent{event},
	})
	if err != nil {
		if verr := cancellationValidationError(err); verr != nil {
			return nil, verr
		}
		if errors.Is(err, repository.ErrConflict) {
			fresh, ferr := s.rideRepo.FindByID(rideID)
			if ferr != nil {
				return nil, ferr
			}
			if fresh.Status == "cancelled" {
				s.notifyCancelledFromIdempotentRepeat(fresh, actor)
				return fresh, nil
			}
			return nil, fmt.Errorf("%w: status=%s", ErrCannotCancel, fresh.Status)
		}
		return nil, err
	}
	if result.AlreadyCancelled {
		s.notifyCancelledFromIdempotentRepeat(result.Ride, actor)
		return result.Ride, nil
	}

	eventReason := reasonCode
	if result.Reason != nil && result.Reason.Code != "" {
		eventReason = result.Reason.Code
	}
	if eerr := s.rideRepo.CreateEvent(&model.RideEvent{
		RideID:     rideID,
		FromStatus: ride.Status,
		ToStatus:   "cancelled",
		Actor:      actor,
		Reason:     eventReason,
	}); eerr != nil {
		log.Printf("ride %s: failed to record cancelled event: %v", rideID, eerr)
	}

	fresh := result.Ride
	offeredDriverID := ""
	if s.offerWithdrawer != nil {
		offeredDriverID = s.offerWithdrawer.WithdrawOffer(rideID, websocket.OfferClosedReasonCancelled)
	}
	s.broadcastCancelled(fresh, actor, offeredDriverID)
	if fresh.CancellationFeeCents > 0 && s.payments != nil {
		if perr := s.payments.ProcessCancellationFeePayment(context.Background(), fresh, now); perr != nil {
			return nil, fmt.Errorf("cancellation committed but cancellation fee payment outcome could not be persisted: %w", perr)
		}
	}
	return fresh, nil
}

// GetCancellationOptions builds the read-only role-aware cancellation preview
// for the owner rider or assigned driver. It evaluates every effective,
// applicable catalog reason with the same model selection/evaluation code the
// cancellation transaction uses; there are no writes and no client fee math.
func (s *RideService) GetCancellationOptions(ctx context.Context, rideID, actor, callerID string) (*CancellationOptionsResult, error) {
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, err
	}
	decision := authz.CanPreviewCancellation(serviceActor(actor, callerID), *ride, actor)
	if !decision.Allowed {
		if actor == "driver" {
			return nil, ErrNotRideDriver
		}
		return nil, ErrNotRideRider
	}
	if s.cancellations == nil {
		return nil, errors.New("cancellation repository is not configured")
	}
	now := s.cancellationTime()
	regionID := ""
	if ride.FareRegionID != nil {
		regionID = strings.TrimSpace(*ride.FareRegionID)
	}
	currency, err := s.cancellationRideCurrency(ride, regionID)
	if err != nil {
		return nil, err
	}
	result := &CancellationOptionsResult{
		RideID:      ride.ID,
		Status:      ride.Status,
		Actor:       actor,
		AsOf:        now,
		Currency:    currency,
		Cancellable: model.IsCancellableStatus(ride.Status),
		Options:     []CancellationOptionResult{},
	}
	if !result.Cancellable {
		return result, nil
	}
	reasons, err := s.cancellations.ListCancellationReasons(ctx, regionID, now)
	if err != nil {
		return nil, err
	}
	var policies []model.CancellationFeePolicy
	if regionID != "" {
		policies, err = s.cancellations.ListCancellationFeePolicies(ctx, regionID, now)
		if err != nil {
			return nil, err
		}
	}
	for i := range reasons {
		reason := reasons[i]
		if verr := model.ValidateCancellationReasonForCancel(&reason, actor, ride.Status, now, true); verr != nil {
			continue
		}
		var policy *model.CancellationFeePolicy
		if regionID != "" {
			policy = model.SelectCancellationFeePolicy(policies, &reason, actor, now)
		}
		bookedFareMinor, bfErr := model.CancellationBookedFareMinor(ride, policy)
		if bfErr != nil {
			return nil, fmt.Errorf("cancellation preview: %w", bfErr)
		}
		assessment, aerr := model.EvaluateCancellationFee(policy, model.CancellationFeeEvaluationInput{
			RegionID:        regionID,
			Currency:        currency,
			Actor:           actor,
			FaultParty:      reason.FaultParty,
			ReasonCode:      reason.Code,
			RideStatus:      ride.Status,
			BookedFareMinor: bookedFareMinor,
			RequestedAt:     ride.RequestedAt,
			DriverArrivedAt: ride.DriverArrivedAt,
			Now:             now,
		})
		if aerr != nil {
			return nil, fmt.Errorf("cancellation preview: evaluate fee policy for %q: %w", reason.Code, aerr)
		}
		deadlines := model.ComputeCancellationDeadlines(policy, ride.Status, ride.RequestedAt, ride.DriverArrivedAt)
		optionCurrency := assessment.Currency
		if optionCurrency == "" {
			optionCurrency = currency
		}
		policyCode := ""
		if assessment.Policy != nil {
			policyCode = assessment.Policy.Code
		} else if policy != nil {
			policyCode = policy.Code
		}
		chargeable := !assessment.Free && assessment.FeeCents > 0
		result.Options = append(result.Options, CancellationOptionResult{
			ReasonCode:         reason.Code,
			Label:              reason.Label,
			FaultParty:         model.ResolveCancellationFaultParty(reason.FaultParty, actor),
			Chargeable:         chargeable,
			FeeCents:           assessment.FeeCents,
			Currency:           optionCurrency,
			WaiverReason:       assessment.WaiverReason,
			FreeCancelUntil:    deadlines.FreeCancelUntil,
			WaitThresholdUntil: deadlines.WaitThresholdUntil,
			PolicyCode:         policyCode,
		})
	}
	return result, nil
}

func (s *RideService) cancellationRideCurrency(ride *model.Ride, regionID string) (string, error) {
	if ride == nil {
		return "", nil
	}
	raw := ""
	if ride.FareCurrency != nil {
		raw = strings.TrimSpace(*ride.FareCurrency)
	}
	if raw != "" {
		canonical, err := model.CanonicalCurrency(raw)
		if err != nil {
			return "", fmt.Errorf("cancellation preview: ride %s fare currency: %w", ride.ID, err)
		}
		return canonical, nil
	}
	if regionID != "" && s.fareService != nil && s.fareService.fareRepo != nil {
		region, err := s.fareService.fareRepo.GetFareRegion(regionID)
		switch {
		case err == nil:
			canonical, cerr := model.CanonicalCurrency(region.Currency)
			if cerr != nil {
				return "", fmt.Errorf("cancellation preview: region %q currency: %w", regionID, cerr)
			}
			return canonical, nil
		case errors.Is(err, repository.ErrNotFound):
			return "", nil
		default:
			return "", fmt.Errorf("cancellation preview: load fare region %q: %w", regionID, err)
		}
	}
	return "", nil
}

// CancellationService exposes policy-neutral admin/catalog management hooks for
// the cancellation reason catalog and versioned fee policies. HTTP transport,
// admin authz and audit routing belong to api_plans/01_[admin]_admin_ops_apis.md;
// callers must only invoke these behind that policy-guarded admin layer.
type CancellationService struct {
	repo     repository.CancellationRepository
	fareRepo repository.FareRepository
	now      func() time.Time
}

func NewCancellationService(repo repository.CancellationRepository, fareRepo repository.FareRepository) *CancellationService {
	return &CancellationService{
		repo:     repo,
		fareRepo: fareRepo,
		now:      func() time.Time { return time.Now().UTC() },
	}
}

func (s *CancellationService) nowUTC() time.Time {
	if s != nil && s.now != nil {
		return s.now().UTC()
	}
	return time.Now().UTC()
}

func (s *CancellationService) ListReasons(ctx context.Context, regionID string, at time.Time) ([]model.CancellationReason, error) {
	if s == nil || s.repo == nil {
		return nil, errors.New("cancellation repository is not configured")
	}
	if at.IsZero() {
		at = s.nowUTC()
	}
	return s.repo.ListCancellationReasons(ctx, regionID, at)
}

func (s *CancellationService) ListFeePolicies(ctx context.Context, regionID string, at time.Time) ([]model.CancellationFeePolicy, error) {
	if s == nil || s.repo == nil {
		return nil, errors.New("cancellation repository is not configured")
	}
	if at.IsZero() {
		at = s.nowUTC()
	}
	return s.repo.ListCancellationFeePolicies(ctx, regionID, at)
}

// CreateCancellationReason authors a new catalog row (global when region_id is
// empty, otherwise a region override).
func (s *CancellationService) CreateCancellationReason(ctx context.Context, reason *model.CancellationReason) (*model.CancellationReason, error) {
	if s == nil || s.repo == nil {
		return nil, errors.New("cancellation repository is not configured")
	}
	if reason == nil {
		return nil, &ValidationError{Message: "Cancellation reason is required"}
	}
	reason.Code = model.NormalizeCancellationReasonCode(reason.Code)
	reason.RegionID = strings.TrimSpace(reason.RegionID)
	reason.Label = strings.TrimSpace(reason.Label)
	reason.Actor = strings.TrimSpace(reason.Actor)
	reason.FaultParty = strings.TrimSpace(reason.FaultParty)
	if len(reason.AppliesToStatuses) == 0 {
		reason.AppliesToStatuses = append(reason.AppliesToStatuses[:0:0], model.ValidCancellationStatuses()...)
	}
	if reason.EffectiveFrom.IsZero() {
		reason.EffectiveFrom = s.nowUTC()
	}
	if verr := model.ValidateCancellationReasonConfig(reason); verr != nil {
		return nil, verr
	}
	return s.repo.CreateCancellationReason(ctx, reason)
}

// VersionCancellationReason appends a new effective-dated catalog version,
// closing the prior active row at EffectiveFrom in the same transaction.
func (s *CancellationService) VersionCancellationReason(ctx context.Context, reason *model.CancellationReason) (*model.CancellationReason, error) {
	if s == nil || s.repo == nil {
		return nil, errors.New("cancellation repository is not configured")
	}
	if reason == nil {
		return nil, &ValidationError{Message: "Cancellation reason is required"}
	}
	reason.Code = model.NormalizeCancellationReasonCode(reason.Code)
	reason.RegionID = strings.TrimSpace(reason.RegionID)
	reason.Label = strings.TrimSpace(reason.Label)
	reason.Actor = strings.TrimSpace(reason.Actor)
	reason.FaultParty = strings.TrimSpace(reason.FaultParty)
	if len(reason.AppliesToStatuses) == 0 {
		reason.AppliesToStatuses = append(reason.AppliesToStatuses[:0:0], model.ValidCancellationStatuses()...)
	}
	if reason.EffectiveFrom.IsZero() {
		reason.EffectiveFrom = s.nowUTC()
	}
	if verr := model.ValidateCancellationReasonConfig(reason); verr != nil {
		return nil, verr
	}
	return s.repo.CreateCancellationReasonVersion(ctx, reason, reason.EffectiveFrom)
}

func (s *CancellationService) ArchiveCancellationReason(ctx context.Context, id string, at time.Time) (*model.CancellationReason, error) {
	if s == nil || s.repo == nil {
		return nil, errors.New("cancellation repository is not configured")
	}
	if strings.TrimSpace(id) == "" {
		return nil, &ValidationError{Message: "Cancellation reason id is required"}
	}
	if at.IsZero() {
		at = s.nowUTC()
	}
	return s.repo.ArchiveCancellationReason(ctx, id, at)
}

// CreateCancellationFeePolicy creates a new effective-dated policy version,
// closing any prior active version for the same (region, code, reason,
// liable_party) at EffectiveFrom. The policy currency must match the region's
// configured currency (fail-closed, no FX guess).
func (s *CancellationService) CreateCancellationFeePolicy(ctx context.Context, policy *model.CancellationFeePolicy) (*model.CancellationFeePolicy, error) {
	if s == nil || s.repo == nil {
		return nil, errors.New("cancellation repository is not configured")
	}
	if policy == nil {
		return nil, &ValidationError{Message: "Cancellation fee policy is required"}
	}
	policy.RegionID = strings.TrimSpace(policy.RegionID)
	policy.Code = strings.ToLower(strings.TrimSpace(policy.Code))
	if policy.Code == "" {
		policy.Code = "standard"
	}
	policy.Name = strings.TrimSpace(policy.Name)
	policy.Currency, _ = model.CanonicalCurrency(policy.Currency)
	policy.ReasonCode = model.NormalizeCancellationReasonCode(policy.ReasonCode)
	policy.LiableParty = strings.TrimSpace(policy.LiableParty)
	if policy.LiableParty == "" {
		policy.LiableParty = model.CancellationActorRider
	}
	if len(policy.ChargeOnStatuses) == 0 {
		policy.ChargeOnStatuses = append(policy.ChargeOnStatuses[:0:0], "accepted", "driver_arrived")
	}
	if policy.EffectiveFrom.IsZero() {
		policy.EffectiveFrom = s.nowUTC()
	}
	if verr := model.ValidateCancellationFeePolicy(policy); verr != nil {
		return nil, &ValidationError{Message: cancellationPolicyPublicMessage(verr), cause: verr}
	}
	if s.fareRepo != nil {
		region, err := s.fareRepo.GetFareRegion(policy.RegionID)
		if err != nil {
			if errors.Is(err, repository.ErrNotFound) {
				return nil, &ValidationError{Message: "Region has no pricing configuration", cause: err}
			}
			return nil, fmt.Errorf("load fare region for cancellation policy: %w", err)
		}
		if model.NormalizeCurrency(policy.Currency) != model.NormalizeCurrency(region.Currency) {
			return nil, &ValidationError{
				Message: "Cancellation fee policy currency must match the region currency",
				cause:   fmt.Errorf("%w: policy %s != region %s currency %s", model.ErrCancellationPolicyCurrencyMismatch, policy.Currency, policy.RegionID, region.Currency),
			}
		}
	}
	return s.repo.CreateCancellationFeePolicy(ctx, policy, policy.EffectiveFrom)
}

func (s *CancellationService) ArchiveCancellationFeePolicy(ctx context.Context, id string, at time.Time) (*model.CancellationFeePolicy, error) {
	if s == nil || s.repo == nil {
		return nil, errors.New("cancellation repository is not configured")
	}
	if strings.TrimSpace(id) == "" {
		return nil, &ValidationError{Message: "Cancellation fee policy id is required"}
	}
	if at.IsZero() {
		at = s.nowUTC()
	}
	return s.repo.ArchiveCancellationFeePolicy(ctx, id, at)
}

func cancellationPolicyPublicMessage(err error) string {
	if err == nil {
		return "Invalid cancellation fee policy"
	}
	msg := err.Error()
	if idx := strings.Index(msg, ": "); idx >= 0 {
		msg = msg[idx+2:]
	}
	if msg == "" {
		return "Invalid cancellation fee policy"
	}
	return strings.ToUpper(msg[:1]) + msg[1:]
}
