package model

import (
	"errors"
	"testing"
	"time"

	"github.com/lib/pq"
)

func TestDefaultCancellationReasonsCatalog(t *testing.T) {
	wantCodes := []string{
		CancellationReasonRiderChangedPlan,
		CancellationReasonDriverUnavailable,
		CancellationReasonDriverNoShow,
		CancellationReasonRiderNoShow,
		CancellationReasonSafety,
		CancellationReasonPayment,
		CancellationReasonOther,
	}
	if got := len(DefaultCancellationReasons()); got != len(wantCodes) {
		t.Fatalf("default reason count = %d, want %d", got, len(wantCodes))
	}
	for _, code := range wantCodes {
		reason, ok := DefaultCancellationReason(code)
		if !ok {
			t.Fatalf("default reason %q missing", code)
		}
		if reason.Label == "" || len(reason.AppliesToStatuses) == 0 || !reason.Active {
			t.Errorf("reason %q = %+v, want label/statuses/active", code, reason)
		}
		if err := ValidateCancellationReasonConfig(reason); err != nil {
			t.Errorf("ValidateCancellationReasonConfig(%q): %v", code, err)
		}
	}
	if _, ok := DefaultCancellationReason("not_a_reason"); ok {
		t.Fatal("unknown code unexpectedly resolved in default catalog")
	}
}

func TestValidateCancellationReasonForCancelEveryReasonActorState(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	actors := []string{"rider", "driver", "system"}
	statuses := []string{"pending", "accepted", "driver_arrived", "in_progress", "completed", "cancelled"}
	for _, reason := range DefaultCancellationReasons() {
		for _, actor := range actors {
			for _, status := range statuses {
				err := ValidateCancellationReasonForCancel(&reason, actor, status, now, true)
				actorOK := reason.Actor == CancellationActorAny || reason.Actor == actor
				statusOK := false
				for _, allowed := range reason.AppliesToStatuses {
					if allowed == status {
						statusOK = true
						break
					}
				}
				wantOK := actorOK && statusOK
				if wantOK && err != nil {
					t.Errorf("reason=%s actor=%s status=%s: unexpected error %v", reason.Code, actor, status, err)
				}
				if !wantOK && !errors.Is(err, ErrCancellationReasonNotAllowed) {
					t.Errorf("reason=%s actor=%s status=%s: err=%v, want ErrCancellationReasonNotAllowed", reason.Code, actor, status, err)
				}
			}
		}
	}
}

func TestValidateCancellationReasonStateGating(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	base := &CancellationReason{
		Code: "rider_changed_plan", Label: "Rider changed plans",
		Actor: CancellationActorRider, FaultParty: CancellationActorRider,
		AppliesToStatuses: pq.StringArray{"pending", "accepted"}, Active: true,
		EffectiveFrom: now.Add(-time.Hour),
	}

	inactive := *base
	inactive.Active = false
	if err := ValidateCancellationReasonForCancel(&inactive, "rider", "pending", now, true); !errors.Is(err, ErrCancellationReasonInactive) {
		t.Errorf("inactive error = %v, want ErrCancellationReasonInactive", err)
	}

	future := *base
	future.EffectiveFrom = now.Add(time.Hour)
	if err := ValidateCancellationReasonForCancel(&future, "rider", "pending", now, true); !errors.Is(err, ErrCancellationReasonNotEffective) {
		t.Errorf("future error = %v, want ErrCancellationReasonNotEffective", err)
	}

	expired := *base
	ended := now.Add(-time.Minute)
	expired.EffectiveTo = &ended
	if err := ValidateCancellationReasonForCancel(&expired, "rider", "pending", now, true); !errors.Is(err, ErrCancellationReasonNotEffective) {
		t.Errorf("expired error = %v, want ErrCancellationReasonNotEffective", err)
	}
	// Idempotent repeat (enforceApplicability=false) only checks catalog state.
	if err := ValidateCancellationReasonForCancel(&inactive, "rider", "cancelled", now, false); !errors.Is(err, ErrCancellationReasonInactive) {
		t.Errorf("repeat inactive error = %v, want ErrCancellationReasonInactive", err)
	}
	if err := ValidateCancellationReasonForCancel(base, "driver", "cancelled", now, false); err != nil {
		t.Errorf("repeat applicability error = %v, want nil", err)
	}
	if err := ValidateCancellationReasonForCancel(nil, "rider", "pending", now, true); !errors.Is(err, ErrCancellationReasonUnknown) {
		t.Errorf("nil reason error = %v, want ErrCancellationReasonUnknown", err)
	}
}

func TestValidateCancellationReasonConfigRejectsBadShapes(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	valid := CancellationReason{
		Code: "rider_changed_plan", Label: "Rider changed plans",
		Actor: CancellationActorRider, FaultParty: CancellationActorRider,
		AppliesToStatuses: pq.StringArray{"pending"}, Active: true,
		EffectiveFrom: now,
	}
	cases := []struct {
		name string
		mut  func(*CancellationReason)
	}{
		{"empty code", func(r *CancellationReason) { r.Code = " " }},
		{"bad code charset", func(r *CancellationReason) { r.Code = "Rider-Changed" }},
		{"empty label", func(r *CancellationReason) { r.Label = " " }},
		{"bad actor", func(r *CancellationReason) { r.Actor = "admin" }},
		{"bad fault party", func(r *CancellationReason) { r.FaultParty = "nobody" }},
		{"empty statuses", func(r *CancellationReason) { r.AppliesToStatuses = nil }},
		{"bad status", func(r *CancellationReason) { r.AppliesToStatuses = pq.StringArray{"in_progress"} }},
		{"zero effective from", func(r *CancellationReason) { r.EffectiveFrom = time.Time{} }},
		{"effective to before from", func(r *CancellationReason) {
			end := r.EffectiveFrom.Add(-time.Second)
			r.EffectiveTo = &end
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := valid
			r.AppliesToStatuses = append(pq.StringArray(nil), valid.AppliesToStatuses...)
			r.Code = NormalizeCancellationReasonCode(r.Code)
			tc.mut(&r)
			if err := ValidateCancellationReasonConfig(&r); !errors.Is(err, ErrInvalidCancellationReason) {
				t.Errorf("error = %v, want ErrInvalidCancellationReason", err)
			}
		})
	}
	if err := ValidateCancellationReasonConfig(&valid); err != nil {
		t.Fatalf("valid reason rejected: %v", err)
	}
}

func baseCancellationPolicy() CancellationFeePolicy {
	return CancellationFeePolicy{
		ID: "pol-1", RegionID: "cr-sj", Code: "standard", Name: "Standard",
		Currency: "USD", ReasonCode: "", LiableParty: CancellationActorRider,
		FeeType: CancellationFeeTypeFixedMinor, FixedMinor: 300,
		ChargeOnStatuses: pq.StringArray{"pending", "accepted", "driver_arrived"},
		EffectiveFrom:    time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
	}
}

func TestValidateCancellationFeePolicy(t *testing.T) {
	valid := baseCancellationPolicy()
	if err := ValidateCancellationFeePolicy(&valid); err != nil {
		t.Fatalf("valid policy rejected: %v", err)
	}
	cases := []struct {
		name string
		mut  func(*CancellationFeePolicy)
	}{
		{"empty code", func(p *CancellationFeePolicy) { p.Code = "" }},
		{"empty region", func(p *CancellationFeePolicy) { p.RegionID = "" }},
		{"bad currency", func(p *CancellationFeePolicy) { p.Currency = "ZZZ" }},
		{"bad liable party", func(p *CancellationFeePolicy) { p.LiableParty = "canceller" }},
		{"bad fee type", func(p *CancellationFeePolicy) { p.FeeType = "percent" }},
		{"fixed sets bps", func(p *CancellationFeePolicy) { p.RateBps = 100 }},
		{"bps sets fixed", func(p *CancellationFeePolicy) {
			p.FeeType = CancellationFeeTypePercentageBps
			p.FixedMinor = 100
		}},
		{"negative fixed", func(p *CancellationFeePolicy) { p.FixedMinor = -1 }},
		{"negative max", func(p *CancellationFeePolicy) { p.MaxFeeMinor = -1 }},
		{"negative min fare", func(p *CancellationFeePolicy) { p.MinFareMinor = -1 }},
		{"negative window", func(p *CancellationFeePolicy) { p.FreeWindowS = -1 }},
		{"negative arrived wait", func(p *CancellationFeePolicy) { p.DriverArrivedWaitS = -1 }},
		{"empty statuses", func(p *CancellationFeePolicy) { p.ChargeOnStatuses = nil }},
		{"bad status", func(p *CancellationFeePolicy) { p.ChargeOnStatuses = pq.StringArray{"completed"} }},
		{"zero effective from", func(p *CancellationFeePolicy) { p.EffectiveFrom = time.Time{} }},
		{"effective to before from", func(p *CancellationFeePolicy) {
			end := p.EffectiveFrom.Add(-time.Second)
			p.EffectiveTo = &end
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := baseCancellationPolicy()
			p.ChargeOnStatuses = append(pq.StringArray(nil), valid.ChargeOnStatuses...)
			tc.mut(&p)
			if err := ValidateCancellationFeePolicy(&p); !errors.Is(err, ErrInvalidCancellationPolicy) {
				t.Errorf("error = %v, want ErrInvalidCancellationPolicy", err)
			}
		})
	}
}

func TestSelectCancellationFeePolicyVersionedEffectiveDate(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	oldFrom := now.Add(-48 * time.Hour)
	oldTo := now.Add(-24 * time.Hour)
	curFrom := now.Add(-24 * time.Hour)
	futureFrom := now.Add(24 * time.Hour)

	defaultPolicy := CancellationFeePolicy{
		ID: "pol-default", RegionID: "cr-sj", Code: "standard", Currency: "USD",
		LiableParty: CancellationActorAny, FeeType: CancellationFeeTypeFixedMinor, FixedMinor: 100,
		ChargeOnStatuses: pq.StringArray{"accepted"}, EffectiveFrom: oldFrom, EffectiveTo: &oldTo,
	}
	curDefault := defaultPolicy
	curDefault.ID = "pol-default-cur"
	curDefault.FixedMinor = 200
	curDefault.EffectiveFrom = curFrom
	curDefault.EffectiveTo = nil
	curDefault.EffectiveTo = nil
	future := defaultPolicy
	future.ID = "pol-future"
	future.FixedMinor = 900
	future.EffectiveFrom = futureFrom
	future.EffectiveTo = nil
	exactReason := curDefault
	exactReason.ID = "pol-reason"
	exactReason.Code = "rider_no_show"
	exactReason.ReasonCode = CancellationReasonRiderChangedPlan
	exactReason.FixedMinor = 250
	exactLiable := curDefault
	exactLiable.ID = "pol-liable"
	exactLiable.LiableParty = CancellationActorRider
	exactLiable.FixedMinor = 300

	reason, _ := DefaultCancellationReason(CancellationReasonRiderChangedPlan)
	policies := []CancellationFeePolicy{defaultPolicy, curDefault, future, exactReason, exactLiable}
	got := SelectCancellationFeePolicy(policies, reason, "rider", now)
	if got == nil || got.ID != "pol-reason" {
		t.Fatalf("selected = %+v, want exact-reason policy pol-reason", got)
	}
	// Exact reason + liable is more specific than reason-only / liable-only.
	mostSpecific := exactLiable
	mostSpecific.ID = "pol-both"
	mostSpecific.ReasonCode = CancellationReasonRiderChangedPlan
	policies = append(policies, mostSpecific)
	got = SelectCancellationFeePolicy(policies, reason, "rider", now)
	if got == nil || got.ID != "pol-both" || got.FixedMinor != 300 {
		t.Fatalf("selected = %+v, want pol-both", got)
	}
	// At a historical instant only the old version is effective.
	gotOld := SelectCancellationFeePolicy(policies, reason, "rider", oldFrom.Add(time.Hour))
	if gotOld == nil || gotOld.ID != defaultPolicy.ID || gotOld.FixedMinor != 100 {
		t.Fatalf("historical selected = %+v, want old default policy 100", gotOld)
	}
	// Future policy is never selected early.
	gotFuture := SelectCancellationFeePolicy([]CancellationFeePolicy{future}, reason, "rider", now)
	if gotFuture != nil {
		t.Fatalf("future policy selected early: %+v", gotFuture)
	}
	// Driver-fault reason is not matched by a rider-liable policy.
	noShow, _ := DefaultCancellationReason(CancellationReasonDriverNoShow)
	gotDriverFault := SelectCancellationFeePolicy(policies, noShow, "rider", now)
	if gotDriverFault != nil && gotDriverFault.ID == "pol-both" {
		t.Fatalf("rider-specific policy matched driver-fault reason: %+v", gotDriverFault)
	}
}

func TestEvaluateCancellationFeeBoundariesAndWaivers(t *testing.T) {
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	reason := func(code string) *CancellationReason {
		r, ok := DefaultCancellationReason(code)
		if !ok {
			t.Fatalf("missing default reason %s", code)
		}
		return r
	}
	fixed := func(amount int64) *CancellationFeePolicy {
		p := baseCancellationPolicy()
		p.ID = "pol-fixed"
		p.FixedMinor = amount
		return &p
	}
	percentage := func(bps int) *CancellationFeePolicy {
		p := baseCancellationPolicy()
		p.ID = "pol-pct"
		p.FeeType = CancellationFeeTypePercentageBps
		p.FixedMinor = 0
		p.RateBps = bps
		return &p
	}
	requested := now.Add(-10 * time.Minute)
	arrived := now.Add(-5 * time.Minute)
	baseInput := func() CancellationFeeEvaluationInput {
		return CancellationFeeEvaluationInput{
			RegionID: "cr-sj", Currency: "USD", Actor: "rider",
			FaultParty: CancellationActorRider, ReasonCode: CancellationReasonRiderChangedPlan,
			RideStatus: "accepted", BookedFareMinor: 1000,
			RequestedAt: &requested, DriverArrivedAt: &arrived, Now: now,
		}
	}

	t.Run("nil policy is free", func(t *testing.T) {
		got, err := EvaluateCancellationFee(nil, baseInput())
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if !got.Free || got.FeeCents != 0 || got.Currency != "USD" || got.WaiverReason != CancellationWaiverNoPolicy {
			t.Errorf("got = %+v, want free no_policy USD", got)
		}
	})

	t.Run("fixed fee charged", func(t *testing.T) {
		got, err := EvaluateCancellationFee(fixed(350), baseInput())
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if got.Free || got.FeeCents != 350 || got.Currency != "USD" {
			t.Errorf("got = %+v, want 350 USD", got)
		}
	})

	t.Run("status not chargeable is free", func(t *testing.T) {
		p := fixed(350)
		p.ChargeOnStatuses = pq.StringArray{"driver_arrived"}
		got, err := EvaluateCancellationFee(p, baseInput())
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if !got.Free || got.FeeCents != 0 || got.WaiverReason != CancellationWaiverStatusNotEligible {
			t.Errorf("got = %+v, want free status_not_chargeable", got)
		}
	})

	t.Run("liable party mismatch is free", func(t *testing.T) {
		in := baseInput()
		driverNoShow := reason(CancellationReasonDriverNoShow)
		in.FaultParty = driverNoShow.FaultParty
		got, err := EvaluateCancellationFee(fixed(350), in)
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if !got.Free || got.WaiverReason != CancellationWaiverNotLiable {
			t.Errorf("got = %+v, want free not_liable", got)
		}
	})

	t.Run("canceller sentinel resolves to actor", func(t *testing.T) {
		in := baseInput()
		in.ReasonCode = CancellationReasonOther
		in.FaultParty = CancellationFaultPartyCanceller
		got, err := EvaluateCancellationFee(fixed(350), in)
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if got.Free || got.FeeCents != 350 {
			t.Errorf("rider other cancel got = %+v, want 350", got)
		}
		in.Actor = "driver"
		got, err = EvaluateCancellationFee(fixed(350), in)
		if err != nil {
			t.Fatalf("eval driver: %v", err)
		}
		if !got.Free || got.WaiverReason != CancellationWaiverNotLiable {
			t.Errorf("driver other cancel got = %+v, want free not_liable", got)
		}
	})

	t.Run("free cancellation window boundary", func(t *testing.T) {
		p := fixed(350)
		p.FreeWindowS = 600 // exactly the elapsed time from requested
		got, err := EvaluateCancellationFee(p, baseInput())
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if !got.Free || got.WaiverReason != CancellationWaiverFreeWindow {
			t.Errorf("at boundary got = %+v, want free_window", got)
		}
		p.FreeWindowS = 599
		got, err = EvaluateCancellationFee(p, baseInput())
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if got.Free || got.FeeCents != 350 {
			t.Errorf("past window got = %+v, want 350", got)
		}
	})

	t.Run("driver arrived wait triggers fee", func(t *testing.T) {
		in := baseInput()
		in.RideStatus = "driver_arrived"
		p := fixed(350)
		p.DriverArrivedWaitS = 300 // arrived 5m ago, wait threshold 5m
		got, err := EvaluateCancellationFee(p, in)
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if got.Free || got.FeeCents != 350 {
			t.Errorf("at wait boundary got = %+v, want 350", got)
		}
		p.DriverArrivedWaitS = 301
		got, err = EvaluateCancellationFee(p, in)
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if !got.Free || got.WaiverReason != CancellationWaiverArrivedWait {
			t.Errorf("before wait threshold got = %+v, want free driver_arrived_wait", got)
		}
		p.DriverArrivedWaitS = 0
		got, err = EvaluateCancellationFee(p, in)
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if got.Free || got.FeeCents != 350 {
			t.Errorf("wait=0 got = %+v, want immediate 350", got)
		}
		in.DriverArrivedAt = nil
		p.DriverArrivedWaitS = 60
		got, err = EvaluateCancellationFee(p, in)
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if !got.Free || got.WaiverReason != CancellationWaiverArrivedWait {
			t.Errorf("missing arrived_at got = %+v, want free driver_arrived_wait", got)
		}
	})

	t.Run("min fare threshold", func(t *testing.T) {
		p := fixed(350)
		p.MinFareMinor = 1000
		in := baseInput()
		in.BookedFareMinor = 999
		got, err := EvaluateCancellationFee(p, in)
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if !got.Free || got.WaiverReason != CancellationWaiverBelowMinFare {
			t.Errorf("below min fare got = %+v, want free below_min_fare", got)
		}
		in.BookedFareMinor = 1000
		got, err = EvaluateCancellationFee(p, in)
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if got.Free || got.FeeCents != 350 {
			t.Errorf("at min fare got = %+v, want 350", got)
		}
	})

	t.Run("percentage half-up and cap", func(t *testing.T) {
		p := percentage(500) // 5%
		in := baseInput()
		in.BookedFareMinor = 1234 // 61.7 -> 62
		got, err := EvaluateCancellationFee(p, in)
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if got.Free || got.FeeCents != 62 {
			t.Errorf("5%% of 1234 got = %+v, want 62", got)
		}
		p.MaxFeeMinor = 50
		got, err = EvaluateCancellationFee(p, in)
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if got.FeeCents != 50 {
			t.Errorf("capped fee = %d, want 50", got.FeeCents)
		}
		fixedCap := fixed(900)
		fixedCap.MaxFeeMinor = 400
		got, err = EvaluateCancellationFee(fixedCap, in)
		if err != nil {
			t.Fatalf("eval fixed cap: %v", err)
		}
		if got.FeeCents != 400 {
			t.Errorf("capped fixed fee = %d, want 400", got.FeeCents)
		}
	})

	t.Run("zero fee policy is free and waives ledger", func(t *testing.T) {
		got, err := EvaluateCancellationFee(fixed(0), baseInput())
		if err != nil {
			t.Fatalf("eval: %v", err)
		}
		if !got.Free || got.FeeCents != 0 || got.WaiverReason != CancellationWaiverZeroFee {
			t.Errorf("fixed zero got = %+v, want free zero_fee", got)
		}
		got, err = EvaluateCancellationFee(percentage(0), baseInput())
		if err != nil {
			t.Fatalf("eval bps zero: %v", err)
		}
		if !got.Free || got.FeeCents != 0 || got.WaiverReason != CancellationWaiverZeroFee {
			t.Errorf("bps zero got = %+v, want free zero_fee", got)
		}
	})

	t.Run("currency and region mismatches fail closed", func(t *testing.T) {
		p := fixed(350)
		in := baseInput()
		in.Currency = "JPY"
		if _, err := EvaluateCancellationFee(p, in); !errors.Is(err, ErrCancellationPolicyCurrencyMismatch) {
			t.Errorf("currency mismatch err = %v, want ErrCancellationPolicyCurrencyMismatch", err)
		}
		in = baseInput()
		in.RegionID = "other-region"
		if _, err := EvaluateCancellationFee(p, in); !errors.Is(err, ErrCancellationPolicyRegionMismatch) {
			t.Errorf("region mismatch err = %v, want ErrCancellationPolicyRegionMismatch", err)
		}
		in = baseInput()
		future := now.Add(time.Hour)
		p.EffectiveFrom = future
		if _, err := EvaluateCancellationFee(p, in); !errors.Is(err, ErrCancellationPolicyNotEffective) {
			t.Errorf("ineffective err = %v, want ErrCancellationPolicyNotEffective", err)
		}
	})
}

func TestCancellationPreviewHelpersDeadlinesAndBookedFare(t *testing.T) {
	requested := time.Date(2026, 12, 28, 15, 0, 0, 0, time.UTC)
	arrived := requested.Add(4 * time.Minute)
	p := baseCancellationPolicy()
	p.FixedMinor = 350
	p.FreeWindowS = 120
	p.DriverArrivedWaitS = 180

	deadlines := ComputeCancellationDeadlines(&p, "driver_arrived", &requested, &arrived)
	if deadlines.FreeCancelUntil == nil || !deadlines.FreeCancelUntil.Equal(requested.Add(120*time.Second)) {
		t.Fatalf("free cancel until = %v, want %v", deadlines.FreeCancelUntil, requested.Add(120*time.Second))
	}
	if deadlines.WaitThresholdUntil == nil || !deadlines.WaitThresholdUntil.Equal(arrived.Add(180*time.Second)) {
		t.Fatalf("wait threshold = %v, want %v", deadlines.WaitThresholdUntil, arrived.Add(180*time.Second))
	}
	accepted := ComputeCancellationDeadlines(&p, "accepted", &requested, nil)
	if accepted.WaitThresholdUntil != nil {
		t.Fatalf("accepted wait threshold = %v, want nil", accepted.WaitThresholdUntil)
	}
	if got := ComputeCancellationDeadlines(nil, "accepted", &requested, &arrived); got.FreeCancelUntil != nil || got.WaitThresholdUntil != nil {
		t.Fatalf("nil policy deadlines = %+v, want zero", got)
	}

	stored := int64(1250)
	ride := &Ride{ID: "ride-1", FareTotalMinor: &stored}
	if got, err := CancellationBookedFareMinor(ride, &p); err != nil || got != 1250 {
		t.Fatalf("booked fare = %d err=%v, want 1250", got, err)
	}
	fixedOnly := baseCancellationPolicy()
	if got, err := CancellationBookedFareMinor(&Ride{ID: "legacy"}, &fixedOnly); err != nil || got != 0 {
		t.Fatalf("fixed policy legacy booked fare = %d err=%v, want 0 nil", got, err)
	}
	percentagePolicy := baseCancellationPolicy()
	percentagePolicy.FeeType = CancellationFeeTypePercentageBps
	percentagePolicy.FixedMinor = 0
	percentagePolicy.RateBps = 500
	if _, err := CancellationBookedFareMinor(&Ride{ID: "legacy"}, &percentagePolicy); !errors.Is(err, ErrFareBreakdownMismatch) {
		t.Fatalf("percentage legacy error = %v, want ErrFareBreakdownMismatch", err)
	}
}
