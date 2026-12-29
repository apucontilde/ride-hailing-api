package model

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/lib/pq"
)

// Cancellation reason catalog + cancellation fee policy
// (api_plans/01_[cancel]_api_cancellation_fees.md).
//
// The reason catalog is a persisted, effective-dated, optionally region-scoped
// list of operator-defined codes. The fee policy is a persisted, versioned,
// region-scoped integer-minor-unit rule evaluated atomically at cancellation
// time and snapshotted onto the ride. There is no float accounting in either
// rule set.

const (
	CancellationActorRider  = "rider"
	CancellationActorDriver = "driver"
	CancellationActorSystem = "system"
	CancellationActorAny    = "any"

	// FaultPartyCanceller is resolved to the cancelling actor (rider/driver/
	// system) during evaluation. It lets an "other" reason charge only when the
	// cancelling party is the liable party.
	CancellationFaultPartyCanceller = "canceller"
	CancellationFaultPartyNone      = "none"

	CancellationFeeTypeFixedMinor    = "fixed_minor"
	CancellationFeeTypePercentageBps = "percentage_bps"

	// CancellationReasonOther is the canonical catch-all catalog reason. The
	// catalog always contains it; clients must still send it explicitly.
	CancellationReasonRiderChangedPlan  = "rider_changed_plan"
	CancellationReasonDriverUnavailable = "driver_unavailable"
	CancellationReasonDriverNoShow      = "driver_no_show"
	CancellationReasonRiderNoShow       = "rider_no_show"
	CancellationReasonSafety            = "safety"
	CancellationReasonPayment           = "payment"
	CancellationReasonOther             = "other"

	// Waiver reasons recorded on the ride / receipt when the policy charges 0.
	CancellationWaiverNoPolicy          = "no_policy"
	CancellationWaiverStatusNotEligible = "status_not_chargeable"
	CancellationWaiverNotLiable         = "not_liable"
	CancellationWaiverFreeWindow        = "free_window"
	CancellationWaiverArrivedWait       = "driver_arrived_wait"
	CancellationWaiverBelowMinFare      = "below_min_fare"
	CancellationWaiverZeroFee           = "zero_fee"
)

// Sentinels for client-visible reason validation (mapped to 422) and
// fail-closed policy configuration errors (mapped to 5xx).
var (
	ErrCancellationReasonUnknown      = errors.New("unknown cancellation reason")
	ErrCancellationReasonInactive     = errors.New("cancellation reason is not active")
	ErrCancellationReasonNotEffective = errors.New("cancellation reason is not effective at this time")
	ErrCancellationReasonNotAllowed   = errors.New("cancellation reason does not apply to this actor or ride state")
	ErrInvalidCancellationReason      = errors.New("invalid cancellation reason configuration")

	ErrInvalidCancellationPolicy          = errors.New("invalid cancellation fee policy")
	ErrCancellationPolicyRegionMismatch   = errors.New("cancellation fee policy region mismatch")
	ErrCancellationPolicyCurrencyMismatch = errors.New("cancellation fee policy currency mismatch")
	ErrCancellationPolicyNotEffective     = errors.New("cancellation fee policy is not effective at this time")
)

// CancellationReason is one versioned catalog row. RegionID is empty for the
// global default; a non-empty RegionID overrides that region's code (including
// disabling it via Active=false). EffectiveFrom/EffectiveTo bound the window
// [from, to); Active is the operational kill switch.
type CancellationReason struct {
	ID                string         `db:"id" json:"id"`
	Code              string         `db:"code" json:"code"`
	RegionID          string         `db:"region_id" json:"region_id"`
	Label             string         `db:"label" json:"label"`
	Actor             string         `db:"actor" json:"actor"`
	FaultParty        string         `db:"fault_party" json:"fault_party"`
	AppliesToStatuses pq.StringArray `db:"applies_to_statuses" json:"applies_to_statuses"`
	Active            bool           `db:"active" json:"active"`
	EffectiveFrom     time.Time      `db:"effective_from" json:"effective_from"`
	EffectiveTo       *time.Time     `db:"effective_to" json:"effective_to"`
	CreatedAt         time.Time      `db:"created_at" json:"created_at"`
	UpdatedAt         time.Time      `db:"updated_at" json:"updated_at"`
}

// CancellationFeePolicy is one effective-dated version of a region's
// cancellation fee rule. ReasonCode empty = any reason; LiableParty restricts
// which fault party the policy charges (any = no restriction). All money is
// integer minor units in Currency, which must equal the region's currency.
type CancellationFeePolicy struct {
	ID                 string         `db:"id" json:"id"`
	RegionID           string         `db:"region_id" json:"region_id"`
	Code               string         `db:"code" json:"code"`
	Name               string         `db:"name" json:"name"`
	Currency           string         `db:"currency" json:"currency"`
	ReasonCode         string         `db:"reason_code" json:"reason_code"`
	LiableParty        string         `db:"liable_party" json:"liable_party"`
	FeeType            string         `db:"fee_type" json:"fee_type"`
	FixedMinor         int64          `db:"fixed_minor" json:"fixed_minor"`
	RateBps            int            `db:"rate_bps" json:"rate_bps"`
	MaxFeeMinor        int64          `db:"max_fee_minor" json:"max_fee_minor"`
	MinFareMinor       int64          `db:"min_fare_minor" json:"min_fare_minor"`
	FreeWindowS        int            `db:"free_window_s" json:"free_window_s"`
	DriverArrivedWaitS int            `db:"driver_arrived_wait_s" json:"driver_arrived_wait_s"`
	ChargeOnStatuses   pq.StringArray `db:"charge_on_statuses" json:"charge_on_statuses"`
	EffectiveFrom      time.Time      `db:"effective_from" json:"effective_from"`
	EffectiveTo        *time.Time     `db:"effective_to" json:"effective_to"`
	CreatedAt          time.Time      `db:"created_at" json:"created_at"`
	UpdatedAt          time.Time      `db:"updated_at" json:"updated_at"`
}

// CancellationFeeEvaluationInput is the server-owned cancellation assessment
// context. BookedFareMinor is integer minor units derived from the booked ride
// fare (never from a client float).
type CancellationFeeEvaluationInput struct {
	RegionID        string
	Currency        string
	Actor           string
	FaultParty      string
	ReasonCode      string
	RideStatus      string
	BookedFareMinor int64
	RequestedAt     *time.Time
	DriverArrivedAt *time.Time
	Now             time.Time
}

// CancellationFeeAssessment is the result of evaluating the selected policy.
// FeeCents is authoritative; Free is true iff no fee obligation should be
// created. Policy is the snapshotted policy when one applied.
type CancellationFeeAssessment struct {
	FeeCents     int64
	Currency     string
	Free         bool
	WaiverReason string
	Policy       *CancellationFeePolicy
}

// CancellationDeadlines are the informational server-clock boundaries attached
// to a cancellation preview. They never replace the commit-time fee
// re-evaluation: clients display them as copy/countdown hints only.
type CancellationDeadlines struct {
	FreeCancelUntil    *time.Time
	WaitThresholdUntil *time.Time
}

// CancellationBookedFareMinor resolves the integer-minor booked fare used by
// cancellation fee evaluation. Percentage and min-fare policies require the
// stored fare breakdown; there is no legacy-float or currency fallback.
func CancellationBookedFareMinor(ride *Ride, policy *CancellationFeePolicy) (int64, error) {
	if ride == nil || policy == nil {
		return 0, nil
	}
	if ride.FareTotalMinor != nil && *ride.FareTotalMinor >= 0 {
		return *ride.FareTotalMinor, nil
	}
	if policy.FeeType == CancellationFeeTypePercentageBps || policy.MinFareMinor > 0 {
		id := ""
		if ride != nil {
			id = ride.ID
		}
		return 0, fmt.Errorf("ride %s has no stored fare breakdown for policy evaluation: %w",
			id, ErrFareBreakdownMismatch)
	}
	return 0, nil
}

// ComputeCancellationDeadlines derives the policy's free-cancel and
// arrived-wait thresholds from the ride timestamps. Missing timestamps yield a
// nil boundary rather than a fabricated deadline.
func ComputeCancellationDeadlines(policy *CancellationFeePolicy, rideStatus string, requestedAt, driverArrivedAt *time.Time) CancellationDeadlines {
	if policy == nil {
		return CancellationDeadlines{}
	}
	var out CancellationDeadlines
	if policy.FreeWindowS > 0 && requestedAt != nil && !requestedAt.IsZero() {
		deadline := requestedAt.UTC().Add(time.Duration(policy.FreeWindowS) * time.Second)
		out.FreeCancelUntil = &deadline
	}
	if policy.DriverArrivedWaitS > 0 && rideStatus == "driver_arrived" &&
		driverArrivedAt != nil && !driverArrivedAt.IsZero() {
		threshold := driverArrivedAt.UTC().Add(time.Duration(policy.DriverArrivedWaitS) * time.Second)
		out.WaitThresholdUntil = &threshold
	}
	return out
}

// ValidCancellationStatuses are the ride states from which a cancellation may
// occur. Fee-policy ChargeOnStatuses and reason AppliesToStatuses are subsets.
func ValidCancellationStatuses() []string {
	return []string{"pending", "accepted", "driver_arrived"}
}

// IsCancellableStatus reports whether status is a cancellable ride state.
func IsCancellableStatus(status string) bool {
	switch status {
	case "pending", "accepted", "driver_arrived":
		return true
	default:
		return false
	}
}

// NormalizeCancellationReasonCode lower-cases/trims a submitted code. Empty is
// returned empty so callers reject a missing reason as validation.
func NormalizeCancellationReasonCode(code string) string {
	return strings.ToLower(strings.TrimSpace(code))
}

// DefaultCancellationReasons is the canonical seed catalog. The migration seeds
// the same rows globally; test doubles use it as their in-memory default.
func DefaultCancellationReasons() []CancellationReason {
	effectiveFrom := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	reasons := []CancellationReason{
		{
			Code: CancellationReasonRiderChangedPlan, Label: "Rider changed plans",
			Actor: CancellationActorRider, FaultParty: CancellationActorRider,
			AppliesToStatuses: pq.StringArray{"pending", "accepted", "driver_arrived"},
			Active:            true,
		},
		{
			Code: CancellationReasonDriverUnavailable, Label: "Driver unavailable",
			Actor: CancellationActorDriver, FaultParty: CancellationActorDriver,
			AppliesToStatuses: pq.StringArray{"accepted", "driver_arrived"},
			Active:            true,
		},
		{
			Code: CancellationReasonDriverNoShow, Label: "Driver no-show",
			Actor: CancellationActorRider, FaultParty: CancellationActorDriver,
			AppliesToStatuses: pq.StringArray{"accepted", "driver_arrived"},
			Active:            true,
		},
		{
			Code: CancellationReasonRiderNoShow, Label: "Rider no-show",
			Actor: CancellationActorDriver, FaultParty: CancellationActorRider,
			AppliesToStatuses: pq.StringArray{"accepted", "driver_arrived"},
			Active:            true,
		},
		{
			Code: CancellationReasonSafety, Label: "Safety concern",
			Actor: CancellationActorAny, FaultParty: CancellationFaultPartyNone,
			AppliesToStatuses: pq.StringArray{"pending", "accepted", "driver_arrived"},
			Active:            true,
		},
		{
			Code: CancellationReasonPayment, Label: "Payment issue",
			Actor: CancellationActorRider, FaultParty: CancellationFaultPartyNone,
			AppliesToStatuses: pq.StringArray{"pending", "accepted", "driver_arrived"},
			Active:            true,
		},
		{
			Code: CancellationReasonOther, Label: "Other",
			Actor: CancellationActorAny, FaultParty: CancellationFaultPartyCanceller,
			AppliesToStatuses: pq.StringArray{"pending", "accepted", "driver_arrived"},
			Active:            true,
		},
	}
	for i := range reasons {
		reasons[i].EffectiveFrom = effectiveFrom
	}
	return reasons
}

// DefaultCancellationReason looks up code in the canonical seed catalog.
func DefaultCancellationReason(code string) (*CancellationReason, bool) {
	code = NormalizeCancellationReasonCode(code)
	for i := range defaultCancellationReasonsCache {
		if defaultCancellationReasonsCache[i].Code == code {
			cp := defaultCancellationReasonsCache[i]
			cp.AppliesToStatuses = append(pq.StringArray(nil), cp.AppliesToStatuses...)
			return &cp, true
		}
	}
	return nil, false
}

var defaultCancellationReasonsCache = DefaultCancellationReasons()

// ValidateCancellationReasonConfig checks the database-independent invariants
// of a reason catalog row.
func ValidateCancellationReasonConfig(r *CancellationReason) error {
	if r == nil {
		return fmt.Errorf("%w: reason is nil", ErrInvalidCancellationReason)
	}
	r.Code = NormalizeCancellationReasonCode(r.Code)
	if r.Code == "" || len(r.Code) > 64 {
		return fmt.Errorf("%w: code must be 1..64 characters", ErrInvalidCancellationReason)
	}
	if !isCancellationSnakeCode(r.Code) {
		return fmt.Errorf("%w: code must be snake_case", ErrInvalidCancellationReason)
	}
	if strings.TrimSpace(r.Label) == "" || len(r.Label) > 160 {
		return fmt.Errorf("%w: label must be 1..160 characters", ErrInvalidCancellationReason)
	}
	switch r.Actor {
	case CancellationActorRider, CancellationActorDriver, CancellationActorSystem, CancellationActorAny:
	default:
		return fmt.Errorf("%w: unsupported actor %q", ErrInvalidCancellationReason, r.Actor)
	}
	switch r.FaultParty {
	case CancellationActorRider, CancellationActorDriver, CancellationActorSystem,
		CancellationFaultPartyNone, CancellationFaultPartyCanceller, CancellationActorAny:
	default:
		return fmt.Errorf("%w: unsupported fault_party %q", ErrInvalidCancellationReason, r.FaultParty)
	}
	if len(r.AppliesToStatuses) == 0 {
		return fmt.Errorf("%w: applies_to_statuses must not be empty", ErrInvalidCancellationReason)
	}
	for _, st := range r.AppliesToStatuses {
		if !IsCancellableStatus(st) {
			return fmt.Errorf("%w: unsupported applies_to_statuses value %q", ErrInvalidCancellationReason, st)
		}
	}
	if r.EffectiveFrom.IsZero() {
		return fmt.Errorf("%w: effective_from is required", ErrInvalidCancellationReason)
	}
	if r.EffectiveTo != nil && !r.EffectiveTo.After(r.EffectiveFrom) {
		return fmt.Errorf("%w: effective_to must be after effective_from", ErrInvalidCancellationReason)
	}
	return nil
}

func isCancellationSnakeCode(code string) bool {
	for _, ch := range code {
		if (ch < 'a' || ch > 'z') && (ch < '0' || ch > '9') && ch != '_' {
			return false
		}
	}
	return true
}

// CancellationReasonEffectiveAt reports whether [effective_from, effective_to)
// covers at.
func CancellationReasonEffectiveAt(r CancellationReason, at time.Time) bool {
	if r.EffectiveFrom.After(at) {
		return false
	}
	if r.EffectiveTo != nil && !r.EffectiveTo.After(at) {
		return false
	}
	return true
}

// ValidateCancellationReasonForCancel enforces the catalog's actor/status
// policy for a new cancellation. A nil reason is unknown. When
// enforceApplicability is false (idempotent repeat on an already-cancelled
// ride) only existence/active/effective are checked.
func ValidateCancellationReasonForCancel(r *CancellationReason, actor, rideStatus string, at time.Time, enforceApplicability bool) error {
	if r == nil {
		return ErrCancellationReasonUnknown
	}
	if !r.Active {
		return ErrCancellationReasonInactive
	}
	if !CancellationReasonEffectiveAt(*r, at) {
		return ErrCancellationReasonNotEffective
	}
	if !enforceApplicability {
		return nil
	}
	if r.Actor != CancellationActorAny && r.Actor != actor {
		return fmt.Errorf("%w: actor %s not allowed for reason %s", ErrCancellationReasonNotAllowed, actor, r.Code)
	}
	allowed := false
	for _, st := range r.AppliesToStatuses {
		if st == rideStatus {
			allowed = true
			break
		}
	}
	if !allowed {
		return fmt.Errorf("%w: ride status %s not allowed for reason %s", ErrCancellationReasonNotAllowed, rideStatus, r.Code)
	}
	return nil
}

// ValidateCancellationFeePolicy checks all database-independent invariants of
// a fee policy row. It is called before evaluation as well as by admin hooks
// and repository writers so a malformed row fails closed.
func ValidateCancellationFeePolicy(p *CancellationFeePolicy) error {
	if p == nil {
		return fmt.Errorf("%w: policy is nil", ErrInvalidCancellationPolicy)
	}
	p.Code = strings.ToLower(strings.TrimSpace(p.Code))
	if p.Code == "" || len(p.Code) > 64 {
		return fmt.Errorf("%w: code must be 1..64 characters", ErrInvalidCancellationPolicy)
	}
	if strings.TrimSpace(p.RegionID) == "" {
		return fmt.Errorf("%w: region_id is required", ErrInvalidCancellationPolicy)
	}
	currency, err := CanonicalCurrency(p.Currency)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrInvalidCancellationPolicy, err)
	}
	p.Currency = currency
	p.ReasonCode = NormalizeCancellationReasonCode(p.ReasonCode)
	if p.ReasonCode != "" && !isCancellationSnakeCode(p.ReasonCode) {
		return fmt.Errorf("%w: reason_code must be snake_case", ErrInvalidCancellationPolicy)
	}
	switch p.LiableParty {
	case CancellationActorRider, CancellationActorDriver, CancellationActorSystem,
		CancellationFaultPartyNone, CancellationActorAny:
	default:
		return fmt.Errorf("%w: unsupported liable_party %q", ErrInvalidCancellationPolicy, p.LiableParty)
	}
	switch p.FeeType {
	case CancellationFeeTypeFixedMinor:
		if p.FixedMinor < 0 {
			return fmt.Errorf("%w: fixed_minor must be non-negative", ErrInvalidCancellationPolicy)
		}
		if p.RateBps != 0 {
			return fmt.Errorf("%w: fixed_minor must not set rate_bps", ErrInvalidCancellationPolicy)
		}
	case CancellationFeeTypePercentageBps:
		if p.RateBps < 0 || p.RateBps > 10000 {
			return fmt.Errorf("%w: rate_bps must be between 0 and 10000", ErrInvalidCancellationPolicy)
		}
		if p.FixedMinor != 0 {
			return fmt.Errorf("%w: percentage_bps must not set fixed_minor", ErrInvalidCancellationPolicy)
		}
	default:
		return fmt.Errorf("%w: unsupported fee_type %q", ErrInvalidCancellationPolicy, p.FeeType)
	}
	if p.MaxFeeMinor < 0 || p.MinFareMinor < 0 {
		return fmt.Errorf("%w: money bounds must be non-negative", ErrInvalidCancellationPolicy)
	}
	if p.FreeWindowS < 0 || p.DriverArrivedWaitS < 0 {
		return fmt.Errorf("%w: time windows must be non-negative", ErrInvalidCancellationPolicy)
	}
	if len(p.ChargeOnStatuses) == 0 {
		return fmt.Errorf("%w: charge_on_statuses must not be empty", ErrInvalidCancellationPolicy)
	}
	for _, st := range p.ChargeOnStatuses {
		if !IsCancellableStatus(st) {
			return fmt.Errorf("%w: unsupported charge_on_statuses value %q", ErrInvalidCancellationPolicy, st)
		}
	}
	if p.EffectiveFrom.IsZero() {
		return fmt.Errorf("%w: effective_from is required", ErrInvalidCancellationPolicy)
	}
	if p.EffectiveTo != nil && !p.EffectiveTo.After(p.EffectiveFrom) {
		return fmt.Errorf("%w: effective_to must be after effective_from", ErrInvalidCancellationPolicy)
	}
	return nil
}

// CancellationPolicyEffectiveAt reports whether [effective_from, effective_to)
// covers at.
func CancellationPolicyEffectiveAt(p CancellationFeePolicy, at time.Time) bool {
	if p.EffectiveFrom.After(at) {
		return false
	}
	if p.EffectiveTo != nil && !p.EffectiveTo.After(at) {
		return false
	}
	return true
}

// ResolveCancellationFaultParty turns the "canceller" sentinel into the actor
// that performed the cancellation.
func ResolveCancellationFaultParty(faultParty, actor string) string {
	if faultParty == CancellationFaultPartyCanceller {
		return actor
	}
	return faultParty
}

// SelectCancellationFeePolicy picks the most specific effective policy for a
// cancellation. Candidates are expected to be the region's active rows, but the
// function defensively filters by effective window too. Ranking:
// exact reason_code > default reason, exact liable_party > any, latest
// effective_from, then code/id for determinism.
func SelectCancellationFeePolicy(policies []CancellationFeePolicy, reason *CancellationReason, actor string, at time.Time) *CancellationFeePolicy {
	reasonCode := ""
	faultParty := ""
	if reason != nil {
		reasonCode = NormalizeCancellationReasonCode(reason.Code)
		faultParty = ResolveCancellationFaultParty(reason.FaultParty, actor)
	}
	var best *CancellationFeePolicy
	bestReason := -1
	bestLiable := -1
	for i := range policies {
		p := policies[i]
		if !CancellationPolicyEffectiveAt(p, at) {
			continue
		}
		if p.ReasonCode != "" && p.ReasonCode != reasonCode {
			continue
		}
		liableScore := 0
		if p.LiableParty != CancellationActorAny {
			if p.LiableParty != faultParty {
				continue
			}
			liableScore = 1
		}
		reasonScore := 0
		if p.ReasonCode != "" {
			reasonScore = 1
		}
		better := false
		switch {
		case best == nil:
			better = true
		case reasonScore != bestReason:
			better = reasonScore > bestReason
		case liableScore != bestLiable:
			better = liableScore > bestLiable
		case p.EffectiveFrom.After(best.EffectiveFrom):
			better = true
		case p.EffectiveFrom.Equal(best.EffectiveFrom):
			if p.Code < best.Code || (p.Code == best.Code && p.ID < best.ID) {
				better = true
			}
		}
		if better {
			cp := p
			cp.ChargeOnStatuses = append(pq.StringArray(nil), p.ChargeOnStatuses...)
			best = &cp
			bestReason = reasonScore
			bestLiable = liableScore
		}
	}
	return best
}

// EvaluateCancellationFee evaluates the selected policy (nil = free) against a
// cancellation context. The calculation is pure, integer-only, half-up rounded
// once for percentage policies, capped after rounding, and never charges a fee
// when the free-cancellation window, status, liability, min-fare, acted wait
// time or zero-fee rule waives it. Configuration/currency/region mismatches
// fail closed with an error rather than guessing a different currency.
func EvaluateCancellationFee(policy *CancellationFeePolicy, in CancellationFeeEvaluationInput) (CancellationFeeAssessment, error) {
	now := in.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	rideCurrency := ""
	if strings.TrimSpace(in.Currency) != "" {
		canonical, err := CanonicalCurrency(in.Currency)
		if err != nil {
			return CancellationFeeAssessment{}, fmt.Errorf("%w: ride currency %q: %v", ErrInvalidCancellationPolicy, in.Currency, err)
		}
		rideCurrency = canonical
	}
	if policy == nil {
		return CancellationFeeAssessment{
			FeeCents:     0,
			Currency:     rideCurrency,
			Free:         true,
			WaiverReason: CancellationWaiverNoPolicy,
		}, nil
	}
	if err := ValidateCancellationFeePolicy(policy); err != nil {
		return CancellationFeeAssessment{}, err
	}
	if in.RegionID != "" && strings.TrimSpace(in.RegionID) != strings.TrimSpace(policy.RegionID) {
		return CancellationFeeAssessment{}, fmt.Errorf("%w: ride region %q != policy region %q",
			ErrCancellationPolicyRegionMismatch, in.RegionID, policy.RegionID)
	}
	policyCurrency, err := CanonicalCurrency(policy.Currency)
	if err != nil {
		return CancellationFeeAssessment{}, fmt.Errorf("%w: policy currency %q: %v", ErrInvalidCancellationPolicy, policy.Currency, err)
	}
	if rideCurrency != "" && rideCurrency != policyCurrency {
		return CancellationFeeAssessment{}, fmt.Errorf("%w: ride currency %s != policy currency %s",
			ErrCancellationPolicyCurrencyMismatch, rideCurrency, policyCurrency)
	}
	if !CancellationPolicyEffectiveAt(*policy, now) {
		return CancellationFeeAssessment{}, ErrCancellationPolicyNotEffective
	}
	assessment := CancellationFeeAssessment{
		Currency: policyCurrency,
		Policy:   policy,
	}
	waive := func(reason string) (CancellationFeeAssessment, error) {
		assessment.FeeCents = 0
		assessment.Free = true
		assessment.WaiverReason = reason
		return assessment, nil
	}

	statusEligible := false
	for _, st := range policy.ChargeOnStatuses {
		if st == in.RideStatus {
			statusEligible = true
			break
		}
	}
	if !statusEligible {
		return waive(CancellationWaiverStatusNotEligible)
	}

	faultParty := ResolveCancellationFaultParty(in.FaultParty, in.Actor)
	if policy.LiableParty != CancellationActorAny && policy.LiableParty != faultParty {
		return waive(CancellationWaiverNotLiable)
	}

	if policy.FreeWindowS > 0 && in.RequestedAt != nil && !in.RequestedAt.IsZero() {
		elapsed := now.Sub(*in.RequestedAt)
		if elapsed >= 0 && elapsed <= time.Duration(policy.FreeWindowS)*time.Second {
			return waive(CancellationWaiverFreeWindow)
		}
	}

	if in.RideStatus == "driver_arrived" && policy.DriverArrivedWaitS > 0 {
		if in.DriverArrivedAt == nil || in.DriverArrivedAt.IsZero() {
			return waive(CancellationWaiverArrivedWait)
		}
		elapsed := now.Sub(*in.DriverArrivedAt)
		if elapsed < time.Duration(policy.DriverArrivedWaitS)*time.Second {
			return waive(CancellationWaiverArrivedWait)
		}
	}

	if in.BookedFareMinor < 0 {
		return CancellationFeeAssessment{}, fmt.Errorf("%w: negative booked fare", ErrInvalidMoneyAmount)
	}
	if policy.MinFareMinor > 0 && in.BookedFareMinor < policy.MinFareMinor {
		return waive(CancellationWaiverBelowMinFare)
	}

	var fee int64
	switch policy.FeeType {
	case CancellationFeeTypeFixedMinor:
		fee = policy.FixedMinor
	case CancellationFeeTypePercentageBps:
		fee, err = ApplyBpsHalfUp(in.BookedFareMinor, policy.RateBps)
		if err != nil {
			return CancellationFeeAssessment{}, err
		}
	default:
		return CancellationFeeAssessment{}, fmt.Errorf("%w: unsupported fee_type %q", ErrInvalidCancellationPolicy, policy.FeeType)
	}
	if policy.MaxFeeMinor > 0 && fee > policy.MaxFeeMinor {
		fee = policy.MaxFeeMinor
	}
	if fee < 0 {
		fee = 0
	}
	if fee == 0 {
		return waive(CancellationWaiverZeroFee)
	}
	assessment.FeeCents = fee
	assessment.Free = false
	return assessment, nil
}
