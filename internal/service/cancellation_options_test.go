package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/lib/pq"

	"ride-hailing-api/internal/model"
)

func previewPolicy() model.CancellationFeePolicy {
	return model.CancellationFeePolicy{
		ID:                 "pol-1",
		RegionID:           "cr-sj",
		Code:               "late",
		Name:               "Late cancellation",
		Currency:           "USD",
		ReasonCode:         model.CancellationReasonRiderChangedPlan,
		LiableParty:        model.CancellationActorRider,
		FeeType:            model.CancellationFeeTypeFixedMinor,
		FixedMinor:         350,
		FreeWindowS:        120,
		DriverArrivedWaitS: 180,
		ChargeOnStatuses:   pq.StringArray{"accepted", "driver_arrived"},
		EffectiveFrom:      time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC),
	}
}

func cancellationPreviewFixture(now time.Time, status string) (*RideService, *model.Ride) {
	const (
		riderID  = "11111111-1111-1111-1111-111111111111"
		driverID = "22222222-2222-2222-2222-222222222222"
	)
	region := "cr-sj"
	currency := "USD"
	fareTotal := int64(1250)
	requested := now.Add(-10 * time.Minute)
	arrived := now.Add(-1 * time.Minute)
	driver := driverID
	ride := &model.Ride{
		ID:              "ride-1",
		RiderID:         riderID,
		DriverID:        &driver,
		Status:          status,
		FareRegionID:    &region,
		FareCurrency:    &currency,
		FareTotalMinor:  &fareTotal,
		RequestedAt:     &requested,
		DriverArrivedAt: &arrived,
	}
	repo := &cancelRideRepo{ride: ride}
	svc := NewRideService(repo, nil, nil, nil)
	stub := &stubCancellationRepo{}
	stub.listReasonsFn = func(context.Context, string, time.Time) ([]model.CancellationReason, error) {
		reasons := model.DefaultCancellationReasons()
		reasons = append(reasons, model.CancellationReason{
			Code: "retired_reason", Label: "Retired", Actor: model.CancellationActorAny,
			FaultParty: model.CancellationFaultPartyNone, Active: false,
			AppliesToStatuses: pq.StringArray{"accepted"}, EffectiveFrom: time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC),
		})
		return reasons, nil
	}
	stub.listPoliciesFn = func(context.Context, string, time.Time) ([]model.CancellationFeePolicy, error) {
		return []model.CancellationFeePolicy{previewPolicy()}, nil
	}
	svc.SetCancellationRepository(stub)
	svc.SetCancellationClock(func() time.Time { return now })
	return svc, ride
}

func TestGetCancellationOptionsPreviewFiltersByActorAndEvaluatesSamePolicy(t *testing.T) {
	now := time.Date(2026, 12, 28, 15, 30, 0, 0, time.UTC)
	svc, ride := cancellationPreviewFixture(now, "accepted")

	got, err := svc.GetCancellationOptions(context.Background(), ride.ID, "rider", ride.RiderID)
	if err != nil {
		t.Fatalf("rider preview: %v", err)
	}
	if !got.Cancellable || got.RideID != ride.ID || got.Status != "accepted" || got.Actor != "rider" ||
		got.Currency != "USD" || !got.AsOf.Equal(now) {
		t.Fatalf("rider preview envelope = %+v", got)
	}
	byCode := map[string]CancellationOptionResult{}
	for _, option := range got.Options {
		byCode[option.ReasonCode] = option
	}
	charged, ok := byCode[model.CancellationReasonRiderChangedPlan]
	if !ok {
		t.Fatalf("rider_changed_plan missing from rider preview: %+v", got.Options)
	}
	if !charged.Chargeable || charged.FeeCents != 350 || charged.Currency != "USD" ||
		charged.WaiverReason != "" || charged.PolicyCode != "late" || charged.FaultParty != "rider" {
		t.Errorf("charged rider option = %+v", charged)
	}
	if charged.FreeCancelUntil == nil || !charged.FreeCancelUntil.Equal(ride.RequestedAt.Add(120*time.Second)) {
		t.Errorf("free_cancel_until = %v, want %v", charged.FreeCancelUntil, ride.RequestedAt.Add(120*time.Second))
	}
	if charged.WaitThresholdUntil != nil {
		t.Errorf("accepted ride wait_threshold_until = %v, want nil", charged.WaitThresholdUntil)
	}
	other, ok := byCode[model.CancellationReasonOther]
	if !ok || other.Chargeable || other.FeeCents != 0 || other.WaiverReason != model.CancellationWaiverNoPolicy ||
		other.FaultParty != "rider" {
		t.Errorf("other option = %+v", other)
	}
	if _, ok := byCode["retired_reason"]; ok {
		t.Errorf("inactive reason leaked into preview: %+v", got.Options)
	}
	if _, ok := byCode[model.CancellationReasonDriverUnavailable]; ok {
		t.Errorf("driver-only reason leaked into rider preview: %+v", got.Options)
	}

	driverPreview, err := svc.GetCancellationOptions(context.Background(), ride.ID, "driver", *ride.DriverID)
	if err != nil {
		t.Fatalf("driver preview: %v", err)
	}
	driverCodes := map[string]CancellationOptionResult{}
	for _, option := range driverPreview.Options {
		driverCodes[option.ReasonCode] = option
	}
	if _, ok := driverCodes[model.CancellationReasonRiderChangedPlan]; ok {
		t.Errorf("rider-only reason leaked into driver preview: %+v", driverPreview.Options)
	}
	if _, ok := driverCodes[model.CancellationReasonDriverUnavailable]; !ok {
		t.Errorf("driver_unavailable missing from driver preview: %+v", driverPreview.Options)
	}
}

func TestGetCancellationOptionsPreviewWaiversDeadlinesAndNonCancellable(t *testing.T) {
	base := time.Date(2026, 12, 28, 15, 30, 0, 0, time.UTC)

	t.Run("free window waiver and deadline", func(t *testing.T) {
		now := base
		svc, ride := cancellationPreviewFixture(base, "accepted")
		requested := base.Add(-60 * time.Second) // inside 120s free window
		ride.RequestedAt = &requested
		got, err := svc.GetCancellationOptions(context.Background(), ride.ID, "rider", ride.RiderID)
		if err != nil {
			t.Fatalf("preview: %v", err)
		}
		var option *CancellationOptionResult
		for i := range got.Options {
			if got.Options[i].ReasonCode == model.CancellationReasonRiderChangedPlan {
				option = &got.Options[i]
			}
		}
		if option == nil {
			t.Fatal("rider_changed_plan option missing")
		}
		if option.Chargeable || option.FeeCents != 0 || option.WaiverReason != model.CancellationWaiverFreeWindow {
			t.Errorf("free-window option = %+v", option)
		}
		if option.FreeCancelUntil == nil || !option.FreeCancelUntil.Equal(ride.RequestedAt.Add(120*time.Second)) {
			t.Errorf("free-window deadline = %v", option.FreeCancelUntil)
		}
		if !got.AsOf.Equal(now) {
			t.Errorf("as_of = %v, want %v", got.AsOf, now)
		}
	})

	t.Run("arrived wait waiver and threshold", func(t *testing.T) {
		svc, ride := cancellationPreviewFixture(base, "driver_arrived")
		arrived := base.Add(-60 * time.Second)
		requested := base.Add(-10 * time.Minute)
		ride.DriverArrivedAt = &arrived
		ride.RequestedAt = &requested
		got, err := svc.GetCancellationOptions(context.Background(), ride.ID, "rider", ride.RiderID)
		if err != nil {
			t.Fatalf("preview: %v", err)
		}
		var option *CancellationOptionResult
		for i := range got.Options {
			if got.Options[i].ReasonCode == model.CancellationReasonRiderChangedPlan {
				option = &got.Options[i]
			}
		}
		if option == nil {
			t.Fatal("rider_changed_plan option missing")
		}
		if option.Chargeable || option.FeeCents != 0 || option.WaiverReason != model.CancellationWaiverArrivedWait {
			t.Errorf("arrived-wait option = %+v", option)
		}
		if option.WaitThresholdUntil == nil || !option.WaitThresholdUntil.Equal(ride.DriverArrivedAt.Add(180*time.Second)) {
			t.Errorf("wait threshold = %v", option.WaitThresholdUntil)
		}
	})

	t.Run("non-cancellable state returns empty options", func(t *testing.T) {
		for _, status := range []string{"in_progress", "completed", "cancelled", "no_driver_available"} {
			svc, ride := cancellationPreviewFixture(base, status)
			got, err := svc.GetCancellationOptions(context.Background(), ride.ID, "rider", ride.RiderID)
			if err != nil {
				t.Fatalf("%s preview: %v", status, err)
			}
			if got.Cancellable || len(got.Options) != 0 || got.Options == nil {
				t.Errorf("%s preview = %+v, want cancellable=false empty array", status, got)
			}
		}
	})

	t.Run("foreign or wrong-role callers are hidden", func(t *testing.T) {
		svc, ride := cancellationPreviewFixture(base, "accepted")
		if _, err := svc.GetCancellationOptions(context.Background(), ride.ID, "rider", "foreign"); !errors.Is(err, ErrNotRideRider) {
			t.Errorf("foreign rider err = %v, want ErrNotRideRider", err)
		}
		if _, err := svc.GetCancellationOptions(context.Background(), ride.ID, "driver", "foreign"); !errors.Is(err, ErrNotRideDriver) {
			t.Errorf("foreign driver err = %v, want ErrNotRideDriver", err)
		}
	})
}
