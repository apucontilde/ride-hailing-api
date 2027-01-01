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

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/authz"
	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

// PaymentFailureError lets a provider adapter supply a short public-safe
// failure code (e.g. "card_declined"). Anything not marked with this type is
// stored as the generic "payment_failed" code while the raw error stays
// server-side in the attempt's failure_detail / server log.
type PaymentFailureError struct {
	Reason string
}

func (e *PaymentFailureError) Error() string { return e.Reason }

// PaymentService owns the payment domain operations that RideService delegates
// to: durable attempt claiming, provider invocation outside any DB
// transaction, CAS finalization, payment-method changes and retry rules. The
// payment-domain repository and PaymentProviderAdapter are the sole charge
// path; a nil adapter leaves obligations honestly pending.
type PaymentService struct {
	rideRepo             repository.RideRepository
	attempts             repository.PaymentAttemptRepository
	methods              repository.PaymentMethodRepository
	domain               repository.PaymentDomainRepository
	provider             PaymentProviderAdapter
	chargeTimeout        time.Duration
	outbox               *OutboxService
	audit                *AuditService
	payoutCommissionRate float64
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

// SetPaymentDomainRepository wires the first-class payment domain store used
// for obligations, ledger reads and admin operations. It is required for every
// payment operation; there is no attempt-only fallback.
func (s *PaymentService) SetPaymentDomainRepository(repo repository.PaymentDomainRepository) {
	s.domain = repo
}

// SetPaymentProviderAdapter wires the full provider adapter seam (authorize/
// capture/refund/void/status/webhook verification). Production may leave it
// nil, which keeps obligations honestly pending without charging.
func (s *PaymentService) SetPaymentProviderAdapter(adapter PaymentProviderAdapter) {
	s.provider = adapter
}

func (s *PaymentService) SetChargeTimeout(timeout time.Duration) {
	s.chargeTimeout = timeout
}

// SetPayoutCommissionRate installs the completion-credit commission rate so
// cash receipt confirmation derives the same expected net earning (including
// zero-net full-commission/rounding-to-zero rides) from the locked ride fare.
func (s *PaymentService) SetPayoutCommissionRate(rate float64) {
	if s != nil {
		s.payoutCommissionRate = rate
	}
}

// SetOutbox installs the optional outbox producer used for post-commit
// payment.updated/audit events. Nil is the documented no-outbox harness mode.
func (s *PaymentService) SetOutbox(outbox *OutboxService) {
	if s != nil {
		s.outbox = outbox
	}
}

// SetAuditService installs the append-only audit service used for the
// transactional payment.cash_received confirmation audit row (migration 051).
// Nil stays a no-op for db-less harnesses.
func (s *PaymentService) SetAuditService(audit *AuditService) {
	if s != nil {
		s.audit = audit
	}
}

// ConfirmCashReceived records the assigned driver's confirmation that a
// completed Cash ride was paid directly. The repository owns the single
// transaction (ride -> payment -> earning); this method supplies the
// transactional outbox/audit hooks so the event and audit row commit or roll
// back atomically with the payment transition.
func (s *PaymentService) ConfirmCashReceived(ctx context.Context, rideID, driverID string, expectedVersion *int64) (*model.Ride, error) {
	if s == nil || s.domain == nil {
		return nil, errors.New("payment domain repository is not configured")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	hooks := repository.CashConfirmationHooks{
		EnqueueOutbox: func(ctx context.Context, tx *sqlx.Tx, info repository.CashConfirmationInfo) error {
			if s.outbox == nil {
				return nil
			}
			payload, err := json.Marshal(map[string]any{
				"ride_id":      info.RideID,
				"payment_id":   info.PaymentID,
				"driver_id":    info.DriverID,
				"amount_cents": info.AmountCents,
				"currency":     info.Currency,
				"method_type":  model.PaymentMethodTypeCash,
			})
			if err != nil {
				return err
			}
			aggregateType, aggregateID := "payment", info.PaymentID
			if aggregateID == "" {
				aggregateType, aggregateID = "ride", info.RideID
			}
			dedup := "payment.cash_received:" + info.RideID
			event := &model.OutboxEvent{
				AggregateType: aggregateType,
				AggregateID:   aggregateID,
				EventType:     "payment.cash_received",
				Payload:       payload,
				DedupKey:      &dedup,
			}
			if tx == nil {
				return s.outbox.Enqueue(ctx, event)
			}
			return s.outbox.EnqueueTx(ctx, tx, event)
		},
		RecordAudit: func(ctx context.Context, tx *sqlx.Tx, info repository.CashConfirmationInfo) error {
			if s.audit == nil {
				return nil
			}
			resourceType, resourceID := "payment", info.PaymentID
			if resourceID == "" {
				resourceType, resourceID = "ride", info.RideID
			}
			entry := AuditEntry{
				ActorID:      info.DriverID,
				ActorRole:    "driver",
				Action:       CashReceiptAuditAction,
				ResourceType: resourceType,
				ResourceID:   resourceID,
				Outcome:      "success",
				Metadata: map[string]any{
					"ride_id":      info.RideID,
					"payment_id":   info.PaymentID,
					"driver_id":    info.DriverID,
					"amount_cents": info.AmountCents,
					"currency":     info.Currency,
					"method_type":  model.PaymentMethodTypeCash,
				},
			}
			if tx == nil {
				return s.audit.Record(ctx, entry)
			}
			return s.audit.RecordTx(ctx, tx, entry)
		},
	}
	result, err := s.domain.ConfirmCashReceived(ctx, repository.ConfirmCashReceivedRequest{
		RideID:          rideID,
		DriverID:        driverID,
		ExpectedVersion: expectedVersion,
		Now:             time.Now().UTC(),
		Hooks:           hooks,
		CommissionRate:  s.payoutCommissionRate,
	})
	if err != nil {
		return nil, err
	}
	return result.Ride, nil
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

// ErrCashPaymentAttemptNotAllowed is the fixed 409 conflict for card payment
// attempts on a Cash ride (payments are paid directly to the driver).
var ErrCashPaymentAttemptNotAllowed = errors.New("cash payment attempts are not allowed for cash rides")

// MsgCashPaymentAttemptNotAllowed is the exact public 409 CONFLICT message for
// payment attempts on Cash rides.
const MsgCashPaymentAttemptNotAllowed = "Cash rides are paid directly to the driver; card payment attempts are not allowed."

// CashReceiptAuditAction is the audit action recorded inside the confirmation
// transaction (migration 051).
const CashReceiptAuditAction = "payment.cash_received"

// CashReportAuditAction is the audit action recorded inside the rider cash
// payment report transaction (migration 055).
const CashReportAuditAction = "payment.cash_reported"

// ReportCashPayment records the owning rider's advisory report that a completed
// Cash ride was paid directly. It never transitions payment_status or mutates
// ledger/earning rows; firstReport is true only on the transition that set
// cash_payment_reported_at and bumped the ride version. The repository owns the
// single transaction; this method supplies the transactional audit hook.
func (s *PaymentService) ReportCashPayment(ctx context.Context, rideID, riderID string, expectedVersion *int64) (*model.Ride, bool, error) {
	if s == nil || s.domain == nil {
		return nil, false, errors.New("payment domain repository is not configured")
	}
	if ctx == nil {
		ctx = context.Background()
	}
	hooks := repository.ReportCashPaymentHooks{
		RecordAudit: func(ctx context.Context, tx *sqlx.Tx, info repository.ReportCashPaymentInfo) error {
			if s.audit == nil {
				return nil
			}
			entry := AuditEntry{
				ActorID:      info.RiderID,
				ActorRole:    "rider",
				Action:       CashReportAuditAction,
				ResourceType: "ride",
				ResourceID:   info.RideID,
				Outcome:      "success",
				Metadata: map[string]any{
					"ride_id":          info.RideID,
					"rider_id":         info.RiderID,
					"driver_id":        info.DriverID,
					"method_type":      model.PaymentMethodTypeCash,
					"payment_reported": true,
				},
			}
			if tx == nil {
				return s.audit.Record(ctx, entry)
			}
			return s.audit.RecordTx(ctx, tx, entry)
		},
	}
	result, err := s.domain.ReportCashPayment(ctx, repository.ReportCashPaymentRequest{
		RideID:          rideID,
		RiderID:         riderID,
		ExpectedVersion: expectedVersion,
		Now:             time.Now().UTC(),
		Hooks:           hooks,
	})
	if err != nil {
		return nil, false, err
	}
	return result.Ride, result.FirstReport, nil
}

// UpdatePaymentMethod replaces the ride's payment selection inside the
// repository's ride-row-locked transaction and returns the updated ride. The
// selection is explicit Cash (paymentMethodType == "cash", paymentMethodID
// nil) or a saved rider-owned method id (snapshotting its card/wallet type);
// there is no unlink/default-fallback. Completed rides are locked.
func (s *PaymentService) UpdatePaymentMethod(rideID, riderID string, paymentMethodID *string, paymentMethodType string) (*model.Ride, error) {
	return s.UpdatePaymentMethodWithVersion(rideID, riderID, paymentMethodID, paymentMethodType, nil)
}

// UpdatePaymentMethodWithVersion is UpdatePaymentMethod with an optional
// client-supplied expected ride version (migration 044). When omitted, the
// version the service loaded before the locked transaction is used so a
// concurrent transition/edit is still caught as a 409 conflict.
func (s *PaymentService) UpdatePaymentMethodWithVersion(rideID, riderID string, paymentMethodID *string, paymentMethodType string, expectedVersion *int64) (*model.Ride, error) {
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
		RideID:            rideID,
		RiderID:           riderID,
		PaymentMethodID:   paymentMethodID,
		PaymentMethodType: paymentMethodType,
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
		payload := map[string]any{
			"ride_id":             rideID,
			"payment_method_id":   updated.PaymentMethodID,
			"payment_method_type": updated.PaymentMethodType,
			"status":              updated.PaymentStatus,
		}
		s.enqueuePaymentOutbox("payment.method_updated", rideID, payload,
			"payment-method:"+rideID+":"+strconv.FormatInt(updated.Version, 10))
	}
	return updated, nil
}

// RetryPayment attempts the external charge again for a completed ride that is
// not already paid. A provider-adapter decline is persisted as failed and
// returned as a ride outcome; a missing provider adapter, an in-progress active
// attempt or a persistence failure errors.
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
		case ride.PaymentMethodType == model.PaymentMethodTypeCash:
			return nil, ErrCashPaymentAttemptNotAllowed
		case ride.Status != "completed":
			return nil, fmt.Errorf("%w: ride is not completed", ErrPaymentRetryNotAllowed)
		case ride.PaymentStatus == model.PaymentStatusPaid:
			return nil, fmt.Errorf("%w: payment is already paid", ErrPaymentRetryNotAllowed)
		default:
			return nil, fmt.Errorf("%w: payment method is required", ErrPaymentRetryNotAllowed)
		}
	}
	// Cash rides are paid directly to the driver: card payment attempts are
	// rejected even when a saved method id is attached.
	if ride.PaymentMethodType == model.PaymentMethodTypeCash {
		return nil, ErrCashPaymentAttemptNotAllowed
	}
	if s.provider == nil {
		return nil, ErrPaymentProviderUnavailable
	}
	payment, err := s.ensureRideObligation(context.Background(), ride)
	if err != nil {
		return nil, err
	}
	if err := s.chargeAttempt(context.Background(), ride, payment, time.Now()); err != nil {
		return nil, err
	}
	return ride, nil
}

// ProcessCompletionPayment is the completion hook: it records the ride's
// payment obligation (even when no provider adapter/method exists, so the
// domain stays honestly pending rather than disappearing) and then attempts
// the optional charge after the final fare is known. A provider decline records
// failed without undoing completion or the driver credit; a concurrent active
// attempt is logged and left alone rather than failing the already-committed
// completion; persistence errors propagate so a failed write never answers
// success.
func (s *PaymentService) ProcessCompletionPayment(ctx context.Context, ride *model.Ride, now time.Time) error {
	if s.domain == nil && s.provider == nil {
		// No payment domain and no provider adapter: no obligation/charge path
		// exists to run, so completion stays honestly pending (never an
		// attempt-only charge). A configured provider without a domain still
		// fails closed below.
		return nil
	}
	payment, err := s.ensureRideObligation(ctx, ride)
	if err != nil {
		return err
	}
	// Cash: record the pending obligation from the final fare and never call
	// chargeAttempt/provider, even when an adapter is configured. The assigned
	// driver's receipt confirmation moves it to paid.
	if ride.PaymentMethodType == model.PaymentMethodTypeCash ||
		(payment != nil && payment.MethodType == model.PaymentMethodTypeCash) {
		return nil
	}
	if err := s.chargeAttempt(ctx, ride, payment, now); err != nil {
		if errors.Is(err, repository.ErrPaymentAttemptInProgress) {
			log.Printf("ride %s: completion payment skipped: another payment attempt is in progress", ride.ID)
			return nil
		}
		return err
	}
	return nil
}

// ProcessCancellationFeePayment attempts to capture the cancellation_fee
// obligation created by the cancellation transaction. It runs after the cancel
// commit (never inside it): nil provider or missing method leaves the
// obligation honestly pending, a provider decline records failed without
// undoing the cancellation, and a persistence error is returned so the caller
// surfaces it honestly. A concurrent active attempt is left alone.
func (s *PaymentService) ProcessCancellationFeePayment(ctx context.Context, ride *model.Ride, now time.Time) error {
	if ride == nil || ride.CancellationFeeCents <= 0 {
		return nil
	}
	if ride.PaymentMethodType == model.PaymentMethodTypeCash {
		return nil
	}
	if s.provider == nil {
		return nil
	}
	if s.domain == nil {
		return errors.New("payment domain repository is not configured")
	}
	if s.attempts == nil {
		return errors.New("payment attempt repository is not configured")
	}
	payment, err := s.domain.FindPaymentByRide(ctx, ride.ID, model.PaymentKindCancellationFee)
	if err != nil {
		return fmt.Errorf("load cancellation fee obligation: %w", err)
	}
	if payment == nil || payment.Status == model.PaymentDomainStatusPaid {
		return nil
	}
	if payment.Status != model.PaymentDomainStatusPending && payment.Status != model.PaymentDomainStatusFailed {
		return fmt.Errorf("cancellation fee obligation is not chargeable from status %q", payment.Status)
	}
	if payment.PaymentMethodID == nil || strings.TrimSpace(*payment.PaymentMethodID) == "" {
		return nil
	}
	if err := s.chargeAttempt(ctx, ride, payment, now); err != nil {
		if errors.Is(err, repository.ErrPaymentAttemptInProgress) {
			log.Printf("ride %s: cancellation fee payment skipped: another payment attempt is in progress", ride.ID)
			return nil
		}
		return err
	}
	return nil
}

// RetryCancellationFee explicitly retries a pending/failed cancellation-fee
// obligation for the owning rider. The obligation and payment method are
// re-read server-side; a missing processor answers ErrPaymentProviderUnavailable
// (503), while a non-chargeable/already-paid/no-method state answers
// ErrCancellationFeeRetryNotAllowed (409).
func (s *PaymentService) RetryCancellationFee(rideID, riderID string) (*model.Ride, error) {
	ride, err := s.rideRepo.FindByID(rideID)
	if err != nil {
		return nil, err
	}
	decision := authz.CanModifyRide(authz.NewRiderActor(riderID), *ride, authz.RideActionRetryCancellationFee)
	if !decision.Allowed {
		if decision.Reason != authz.ReasonInvalidState {
			return nil, ErrNotRideRider
		}
		return nil, fmt.Errorf("%w: cancellation fee is not retryable", ErrCancellationFeeRetryNotAllowed)
	}
	if ride.PaymentMethodType == model.PaymentMethodTypeCash {
		return nil, fmt.Errorf("%w: cash rides do not have cancellation fee obligations", ErrCancellationFeeRetryNotAllowed)
	}
	if s.domain == nil {
		return nil, errors.New("payment domain repository is not configured")
	}
	if s.attempts == nil {
		return nil, errors.New("payment attempt repository is not configured")
	}
	payment, err := s.domain.FindPaymentByRide(context.Background(), rideID, model.PaymentKindCancellationFee)
	if err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return nil, fmt.Errorf("%w: cancellation fee obligation not found", ErrCancellationFeeRetryNotAllowed)
		}
		return nil, err
	}
	if payment == nil || payment.AmountCents <= 0 ||
		(payment.Status != model.PaymentDomainStatusPending && payment.Status != model.PaymentDomainStatusFailed) {
		return nil, fmt.Errorf("%w: cancellation fee is not chargeable", ErrCancellationFeeRetryNotAllowed)
	}
	if payment.PaymentMethodID == nil || strings.TrimSpace(*payment.PaymentMethodID) == "" {
		return nil, fmt.Errorf("%w: payment method is required", ErrCancellationFeeRetryNotAllowed)
	}
	if s.provider == nil {
		return nil, ErrPaymentProviderUnavailable
	}
	if err := s.chargeAttempt(context.Background(), ride, payment, time.Now().UTC()); err != nil {
		return nil, err
	}
	return ride, nil
}

// rideCurrency returns the ride's declared ISO-4217 fare currency, failing
// closed when it is missing or unsupported (no USD default).
func rideCurrency(ride *model.Ride) (string, error) {
	if ride == nil {
		return "", errors.New("ride is required")
	}
	raw := ""
	if ride.FareCurrency != nil {
		raw = strings.TrimSpace(*ride.FareCurrency)
	}
	currency, err := model.CanonicalCurrency(raw)
	if err != nil {
		return "", fmt.Errorf("ride %s has no valid fare currency: %w", ride.ID, err)
	}
	return currency, nil
}

// rideAmountMinor returns the ride's integer-minor charge amount. The stored
// breakdown total is authoritative when present; otherwise the historical
// total_fare is converted once using the ride's declared currency exponent.
func rideAmountMinor(ride *model.Ride, currency string) (int64, error) {
	if ride == nil {
		return 0, nil
	}
	if ride.FareTotalMinor != nil {
		if *ride.FareTotalMinor < 0 {
			return 0, fmt.Errorf("ride %s has negative fare total: %w", ride.ID, model.ErrInvalidMoneyAmount)
		}
		return *ride.FareTotalMinor, nil
	}
	cents, err := model.MajorToMinor(ride.TotalFare, currency)
	if err != nil {
		return 0, err
	}
	return cents, nil
}

func (s *PaymentService) ensureRideObligation(ctx context.Context, ride *model.Ride) (*model.Payment, error) {
	if s.domain == nil {
		return nil, errors.New("payment domain repository is not configured")
	}
	if ride == nil {
		return nil, errors.New("ride is required")
	}
	currency, err := rideCurrency(ride)
	if err != nil {
		return nil, fmt.Errorf("record ride payment obligation: %w", err)
	}
	amountCents, cerr := rideAmountMinor(ride, currency)
	if cerr != nil {
		return nil, fmt.Errorf("record ride payment obligation: %w", cerr)
	}
	if amountCents <= 0 {
		return nil, nil
	}
	payment, err := s.domain.EnsureRideObligation(ctx, repository.EnsurePaymentRequest{
		RideID:          ride.ID,
		RiderID:         ride.RiderID,
		DriverID:        ride.DriverID,
		PaymentMethodID: ride.PaymentMethodID,
		MethodType:      ride.PaymentMethodType,
		Kind:            model.PaymentKindRideFare,
		AmountCents:     amountCents,
		Currency:        currency,
	})
	if err != nil {
		return nil, fmt.Errorf("record ride payment obligation: %w", err)
	}
	return payment, nil
}

// chargeAttempt claims (or recovers) the active attempt for one payment
// obligation (ride_fare or cancellation_fee), calls the provider adapter
// OUTSIDE any transaction under a bounded context, then CAS-finalizes both the
// attempt and its payment obligation. Only a ride_fare outcome mutates the
// ride's payment_status; a cancellation_fee outcome never touches it. A nil
// adapter or missing method is honest pending: nothing is charged and no fake
// paid is written.
func (s *PaymentService) chargeAttempt(ctx context.Context, ride *model.Ride, payment *model.Payment, now time.Time) error {
	if ride == nil {
		return errors.New("ride is required")
	}
	kind := model.PaymentKindRideFare
	if payment != nil && strings.TrimSpace(payment.Kind) != "" {
		kind = strings.TrimSpace(payment.Kind)
	}
	// Cash obligations are never charged through a provider/attempt, even if a
	// saved method id is somehow attached. Enforced here as the last seam for
	// completion, retry and direct callers alike, and before the nil-provider
	// honest-pending return so direct callers cannot bypass it. Cancellation-fee/
	// tip obligations remain card/platform-only.
	if (kind == model.PaymentKindRideFare && ride.PaymentMethodType == model.PaymentMethodTypeCash) ||
		(payment != nil && payment.MethodType == model.PaymentMethodTypeCash) {
		if kind == model.PaymentKindRideFare {
			return ErrCashPaymentAttemptNotAllowed
		}
		return fmt.Errorf("charge payment attempt: cash obligations are not chargeable")
	}
	if s.provider == nil {
		return nil
	}
	if s.domain == nil {
		return errors.New("payment domain repository is not configured")
	}
	if s.attempts == nil {
		return errors.New("payment attempt repository is not configured")
	}
	var (
		methodID    *string
		amountCents int64
		currency    string
	)
	switch kind {
	case model.PaymentKindRideFare:
		methodID = ride.PaymentMethodID
		if methodID == nil || strings.TrimSpace(*methodID) == "" {
			return nil
		}
		canonical, err := rideCurrency(ride)
		if err != nil {
			return fmt.Errorf("charge payment attempt: %w", err)
		}
		currency = canonical
		amount, cerr := rideAmountMinor(ride, currency)
		if cerr != nil {
			return fmt.Errorf("charge payment attempt: %w", cerr)
		}
		if amount <= 0 {
			return nil
		}
		amountCents = amount
	case model.PaymentKindCancellationFee:
		if payment == nil {
			return errors.New("cancellation fee payment obligation is required")
		}
		if payment.Status == model.PaymentDomainStatusPaid {
			return nil
		}
		methodID = payment.PaymentMethodID
		if methodID == nil || strings.TrimSpace(*methodID) == "" {
			return nil
		}
		canonical, err := model.CanonicalCurrency(payment.Currency)
		if err != nil {
			return fmt.Errorf("charge cancellation fee attempt: invalid currency: %w", err)
		}
		currency = canonical
		if payment.AmountCents <= 0 {
			return nil
		}
		amountCents = payment.AmountCents
	default:
		return fmt.Errorf("charge payment attempt: unsupported payment kind %q", kind)
	}
	timeout := s.effectiveTimeout()
	staleBefore := time.Time{}
	if timeout > 0 {
		// An attempt still processing beyond two charge timeouts is recoverable:
		// reclaim the SAME row/key rather than creating a new charge contract.
		staleBefore = time.Now().Add(-2 * timeout)
	}
	riderID := ride.RiderID
	if payment != nil && strings.TrimSpace(payment.RiderID) != "" {
		riderID = payment.RiderID
	}
	attempt, err := s.attempts.ClaimAttempt(ctx, repository.ClaimAttemptRequest{
		RideID:          ride.ID,
		RiderID:         riderID,
		PaymentMethodID: methodID,
		AmountCents:     amountCents,
		Currency:        currency,
		Kind:            kind,
		StaleBefore:     staleBefore,
	})
	if err != nil {
		return fmt.Errorf("claim payment attempt: %w", err)
	}

	method := ""
	if attempt.PaymentMethodID != nil {
		method = *attempt.PaymentMethodID
	}
	paymentID := ""
	if attempt.PaymentID != nil {
		paymentID = *attempt.PaymentID
	} else if payment != nil {
		paymentID = payment.ID
	}
	chargeCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	result, chargeErr := s.provider.Capture(chargeCtx, PaymentProviderRequest{
		PaymentID:       paymentID,
		AttemptID:       attempt.ID,
		RideID:          ride.ID,
		RiderID:         riderID,
		PaymentMethodID: method,
		IdempotencyKey:  attempt.ProviderIdempotencyKey,
		AmountCents:     attempt.AmountCents,
		Currency:        attempt.Currency,
		Reason:          kind,
	})

	finalize := repository.FinalizeAttemptRequest{
		AttemptID:        attempt.ID,
		ProviderChargeID: result.ProviderReference,
		FinishedAt:       now,
	}
	if chargeErr != nil || result.FailureCode != "" {
		code, detail := providerFailureCode(chargeErr, result)
		finalize.Status = model.PaymentAttemptStatusFailed
		finalize.FailureCode = code
		finalize.FailureDetail = detail
		log.Printf("ride %s: %s payment attempt %s failed (code=%s): %s", ride.ID, kind, attempt.ID, code, detail)
	} else {
		finalize.Status = model.PaymentAttemptStatusPaid
	}
	finalized, ferr := s.attempts.FinalizeAttempt(ctx, finalize)
	if ferr != nil {
		return fmt.Errorf("finalize payment attempt: %w", ferr)
	}
	if kind == model.PaymentKindRideFare {
		applyAttemptOutcome(ride, finalized)
	}
	if s.outbox != nil {
		s.enqueuePaymentOutbox("payment.updated", ride.ID, map[string]any{
			"ride_id":            ride.ID,
			"payment_kind":       kind,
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
func providerFailureCode(err error, result PaymentProviderResult) (code, detail string) {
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
