package authz

import "ride-hailing-api/internal/model"

// Payment is the policy-relevant view of a payment obligation. It is a small
// local projection so the policy layer stays independent of persistence and of
// payment-provider payloads; callers adapt their payment row to this shape.
type Payment struct {
	ID string
	// RideID is the ride this payment obligation belongs to, when applicable.
	RideID string
	// RiderID is the rider who owns the payment obligation.
	RiderID string
	// DriverID is the assigned driver of the ride, if any. It is used only to
	// distinguish "visible but forbidden" from "not visible" for driver-facing
	// denials.
	DriverID string
	// Status is the payment lifecycle status (for example pending/paid/failed).
	Status string
}

// RideAction identifies a mutation a caller may attempt on a ride.
type RideAction string

const (
	RideActionCancel               RideAction = "cancel"
	RideActionUpdateDestination    RideAction = "update_destination"
	RideActionUpdatePaymentMethod  RideAction = "update_payment_method"
	RideActionRetryPayment         RideAction = "retry_payment"
	RideActionRetryCancellationFee RideAction = "retry_cancellation_fee"
	RideActionTip                  RideAction = "tip"
	RideActionRate                 RideAction = "rate"
	RideActionAccept               RideAction = "accept"
	RideActionDecline              RideAction = "decline"
	RideActionAdvanceStatus        RideAction = "advance_status"
	RideActionPassStop             RideAction = "pass_stop"
	RideActionPreviewCancellation  RideAction = "preview_cancellation"
	RideActionConfirmCashReceived  RideAction = "confirm_cash_received"
	RideActionReportCashPayment    RideAction = "report_cash_payment"
)

// Privileged scope helpers. Read scopes are honored only for admin/support
// actors; write scopes are honored only for admins. This makes support
// read-only by construction even if a write scope were accidentally attached,
// and ensures rider/driver roles never gain cross-tenant access from a stray
// scope claim.
func hasScopedRead(actor Actor, scope Scope) bool {
	return actor.HasScope(scope) && (actor.HasRole(RoleAdmin) || actor.HasRole(RoleSupport))
}

func hasScopedWrite(actor Actor, scope Scope) bool {
	return actor.HasScope(scope) && actor.HasRole(RoleAdmin)
}

func hasRideRead(actor Actor) bool {
	return hasScopedRead(actor, ScopeRidesRead) || hasScopedWrite(actor, ScopeRidesWrite)
}

func hasReceiptRead(actor Actor) bool {
	return hasScopedRead(actor, ScopeReceiptsRead)
}

func hasPaymentRead(actor Actor) bool {
	return hasScopedRead(actor, ScopePaymentsRead) || hasScopedWrite(actor, ScopePaymentsWrite)
}

func hasPaymentWrite(actor Actor) bool {
	return hasScopedWrite(actor, ScopePaymentsWrite)
}

func hasPaymentMethodRead(actor Actor) bool {
	return hasScopedRead(actor, ScopePaymentMethodsRead) || hasScopedWrite(actor, ScopePaymentMethodsWrite)
}

func hasPaymentMethodWrite(actor Actor) bool {
	return hasScopedWrite(actor, ScopePaymentMethodsWrite)
}

// isOwnerRider requires both the rider role and a non-empty matching user id.
// Empty owner ids never match (including against an empty actor, which is
// rejected as unauthenticated before any policy check).
func isOwnerRider(actor Actor, riderID string) bool {
	return actor.UserID != "" && riderID != "" &&
		actor.HasRole(RoleRider) && actor.UserID == riderID
}

// isAssignedDriver requires both the driver role and a non-empty assigned
// driver id matching the actor.
func isAssignedDriver(actor Actor, driverID string) bool {
	return actor.UserID != "" && driverID != "" &&
		actor.HasRole(RoleDriver) && actor.UserID == driverID
}

func rideDriverID(ride model.Ride) string {
	if ride.DriverID == nil {
		return ""
	}
	return *ride.DriverID
}

func hasUsersRead(actor Actor) bool {
	return hasScopedRead(actor, ScopeUsersRead) || hasScopedWrite(actor, ScopeUsersWrite)
}

func hasUsersWrite(actor Actor) bool {
	return hasScopedWrite(actor, ScopeUsersWrite)
}

func hasFeaturesRead(actor Actor) bool {
	return hasScopedRead(actor, ScopeFeaturesRead)
}

func hasPromotionsRead(actor Actor) bool {
	return hasScopedRead(actor, ScopePromotionsRead) || hasScopedWrite(actor, ScopePromotionsWrite)
}

func hasPromotionsWrite(actor Actor) bool {
	return hasScopedWrite(actor, ScopePromotionsWrite)
}

func hasCancellationsRead(actor Actor) bool {
	return hasScopedRead(actor, ScopeCancellationsRead) || hasScopedWrite(actor, ScopeCancellationsWrite)
}

func hasCancellationsWrite(actor Actor) bool {
	return hasScopedWrite(actor, ScopeCancellationsWrite)
}

// canSeeRide reports whether the caller has any read relationship to the ride,
// used only to choose between ReasonHidden and ReasonForbidden. It is NOT an
// authorization grant.
func canSeeRide(actor Actor, ride model.Ride) bool {
	if isOwnerRider(actor, ride.RiderID) {
		return true
	}
	if isAssignedDriver(actor, rideDriverID(ride)) {
		return true
	}
	return hasRideRead(actor) || hasReceiptRead(actor) || hasPaymentRead(actor)
}

// CanReadRide reports whether actor may read the ride: its owner rider, its
// assigned driver, or an admin/support actor with an explicit ride read scope.
// Everyone else (including a foreign rider or unassigned/foreign driver) gets
// ReasonHidden so handlers answer 404 without confirming the ride exists.
func CanReadRide(actor Actor, ride model.Ride) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if isOwnerRider(actor, ride.RiderID) ||
		isAssignedDriver(actor, rideDriverID(ride)) ||
		hasRideRead(actor) {
		return Allow()
	}
	if canSeeRide(actor, ride) {
		return Deny(ReasonForbidden)
	}
	return Deny(ReasonHidden)
}

// CanReadReceipt reports whether actor may read the ride's receipt breakdown.
// The owner rider, the assigned driver (the driver app renders the same fare
// breakdown read-only), and explicitly scoped receipt readers may read it.
// Other riders/drivers stay hidden; an actor who can see the ride through a
// different scope but lacks receipt scope is forbidden rather than hidden.
func CanReadReceipt(actor Actor, ride model.Ride) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if isOwnerRider(actor, ride.RiderID) ||
		isAssignedDriver(actor, rideDriverID(ride)) ||
		hasReceiptRead(actor) {
		return Allow()
	}
	if canSeeRide(actor, ride) {
		return Deny(ReasonForbidden)
	}
	return Deny(ReasonHidden)
}

// CanReadPayment reports whether actor may read the full payment record
// (attempts, provider references, method snapshot, failure detail). Only the
// owning rider and explicitly scoped payment readers may do so. An assigned
// driver is explicitly forbidden from this full view: drivers may only receive
// the driver-safe status projection, whose visibility oracles are
// DriverPaymentStatus / DriverPaymentMethodType / CanViewDriverPaymentStatus
// (valid pending/paid/failed status and cash/card/wallet method type are
// exposed read-only, including pending Cash for confirmation, while method
// ids, provider data and failure detail stay hidden).
func CanReadPayment(actor Actor, payment Payment) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if isOwnerRider(actor, payment.RiderID) || hasPaymentRead(actor) {
		return Allow()
	}
	if isAssignedDriver(actor, payment.DriverID) {
		return Deny(ReasonForbidden)
	}
	if hasRideRead(actor) || hasReceiptRead(actor) {
		// A scoped actor can see the ride/payment exists but lacks the payment
		// read grant for this request.
		return Deny(ReasonForbidden)
	}
	return Deny(ReasonHidden)
}

// CanManagePayment reports whether actor may mutate a payment (for example
// retry/update method as the owning rider, or refund/adjust as an admin with
// payments:write). Support is read-only and drivers never manage payments.
func CanManagePayment(actor Actor, payment Payment) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if isOwnerRider(actor, payment.RiderID) || hasPaymentWrite(actor) {
		return Allow()
	}
	if isAssignedDriver(actor, payment.DriverID) {
		return Deny(ReasonForbidden)
	}
	if hasPaymentRead(actor) || hasRideRead(actor) || hasReceiptRead(actor) {
		return Deny(ReasonForbidden)
	}
	return Deny(ReasonHidden)
}

// CanReadPaymentMethod reports whether actor may read payment-method metadata.
// Payment methods are strictly rider-owned; drivers never see them, and admin/
// support need an explicit payment-method read scope (not granted by default).
func CanReadPaymentMethod(actor Actor, method model.PaymentMethod) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if isOwnerRider(actor, method.RiderID) || hasPaymentMethodRead(actor) {
		return Allow()
	}
	return Deny(ReasonHidden)
}

// CanManagePaymentMethod reports whether actor may modify or delete a payment
// method. Only the owning rider or an admin with the explicit payment-method
// write scope may do so. A read-only scoped admin/support sees the method but
// gets ReasonForbidden; everyone else gets ReasonHidden.
func CanManagePaymentMethod(actor Actor, method model.PaymentMethod) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if isOwnerRider(actor, method.RiderID) || hasPaymentMethodWrite(actor) {
		return Allow()
	}
	if hasPaymentMethodRead(actor) {
		return Deny(ReasonForbidden)
	}
	return Deny(ReasonHidden)
}

// IsSettledPaymentStatus reports whether a ride/payment status is a settled,
// terminal outcome. Pending and empty statuses are not settled.
func IsSettledPaymentStatus(status string) bool {
	return status == model.PaymentStatusPaid || status == model.PaymentStatusFailed
}

// DriverPaymentStatus returns the only payment status a driver may see: any
// valid ride payment lifecycle status (pending/paid/failed), read-only for
// Cash and card/wallet alike. Pending Cash is explicitly visible so the
// assigned driver can drive the receipt-confirmation UI, and pending card/
// wallet stays visible read-only (the driver app shows Payment pending with no
// action). Empty/legacy/unknown statuses return ("", false) and must be omitted
// from the wire rather than serialized as "". It deliberately cannot return
// method id, failure detail, provider data, or any other payment metadata.
func DriverPaymentStatus(ride model.Ride) (string, bool) {
	if !model.IsValidPaymentStatus(ride.PaymentStatus) {
		return "", false
	}
	return ride.PaymentStatus, true
}

// DriverPaymentMethodType returns the driver-safe ride payment-method snapshot
// (cash/card/wallet), read-only for the assigned driver. It deliberately
// cannot return a saved method id, brand, last4, provider data, or failure
// detail. Empty/legacy/unknown method types return ("", false) and must be
// omitted from the wire rather than serialized as "".
func DriverPaymentMethodType(ride model.Ride) (string, bool) {
	if !model.IsValidPaymentMethodType(ride.PaymentMethodType) {
		return "", false
	}
	return ride.PaymentMethodType, true
}

// CanViewDriverPaymentStatus reports whether actor may receive the driver-safe
// payment status projection for ride. An assigned driver may receive it when
// DriverPaymentStatus allows it (any valid pending/paid/failed status for
// Cash and card/wallet, including pending Cash for confirmation and read-only
// pending card/wallet); empty/legacy/unknown statuses stay forbidden. Scoped
// payment readers (support/admin) may receive it too.
// DriverPaymentStatus/DriverPaymentMethodType are the policy oracles: the
// handler ride projection (driverSafeRide/driverSafeRides) strips method
// id/provider/brand/last4/failure-detail metadata and keeps only valid
// payment_status/payment_method_type values plus the companion timestamps and
// public failure code for a visible failed status (omitting invalid enum
// fields from the wire).
func CanViewDriverPaymentStatus(actor Actor, ride model.Ride) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasPaymentRead(actor) {
		return Allow()
	}
	if isAssignedDriver(actor, rideDriverID(ride)) {
		if _, ok := DriverPaymentStatus(ride); ok {
			return Allow()
		}
		return Deny(ReasonForbidden)
	}
	if isOwnerRider(actor, ride.RiderID) || canSeeRide(actor, ride) {
		return Deny(ReasonForbidden)
	}
	return Deny(ReasonHidden)
}

// CanModifyRide reports whether actor may perform action on ride, combining
// ownership/assignment with the ride's lifecycle preconditions.
//
// Ownership rules:
//   - Rider owners may cancel, change the destination, rate, tip, change the
//     payment method, and retry payment on their own ride.
//   - The assigned driver may cancel, advance status, and rate the ride.
//   - Admin actors with rides:write may cancel, change destination, or advance
//     status on any ride; payment-affecting ride actions (tip/payment method/
//     retry) require payments:write.
//   - Support is read-only and is always denied mutations.
//   - Accept/decline are driver dispatch-offer actions on a pending unassigned
//     ride; the dispatch service must still verify the offer belongs to that
//     driver because the offer table is not part of the ride row.
//
// A foreign/unrelated caller gets ReasonHidden (404); a visible but
// unauthorized caller gets ReasonForbidden (403); an allowed actor whose ride
// status forbids the action gets ReasonInvalidState (409/state-conflict).
func CanModifyRide(actor Actor, ride model.Ride, action RideAction) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}

	owner := isOwnerRider(actor, ride.RiderID)
	assigned := isAssignedDriver(actor, rideDriverID(ride))

	switch action {
	case RideActionAccept, RideActionDecline:
		if actor.HasRole(RoleDriver) {
			if ride.Status != "pending" || ride.DriverID != nil {
				return Deny(ReasonInvalidState)
			}
			return Allow()
		}
		if canSeeRide(actor, ride) {
			return Deny(ReasonForbidden)
		}
		return Deny(ReasonHidden)
	}

	if !canSeeRide(actor, ride) {
		return Deny(ReasonHidden)
	}

	switch action {
	case RideActionCancel:
		if !owner && !assigned && !hasScopedWrite(actor, ScopeRidesWrite) {
			return Deny(ReasonForbidden)
		}
		// Repeat cancels of an already-cancelled ride are an idempotent 200
		// for an authorized participant (settled cancel contract); the service
		// still re-reads and returns the committed row without writing.
		if ride.Status != "cancelled" && !isCancellableStatus(ride.Status) {
			return Deny(ReasonInvalidState)
		}
		return Allow()

	case RideActionUpdateDestination:
		if !owner && !hasScopedWrite(actor, ScopeRidesWrite) {
			return Deny(ReasonForbidden)
		}
		if !isDestinationChangeable(ride.Status) {
			return Deny(ReasonInvalidState)
		}
		return Allow()

	case RideActionAdvanceStatus:
		if !assigned && !hasScopedWrite(actor, ScopeRidesWrite) {
			return Deny(ReasonForbidden)
		}
		if !isAdvanceableStatus(ride.Status) {
			return Deny(ReasonInvalidState)
		}
		return Allow()

	case RideActionPassStop:
		// Explicit stop-pass progression is assigned-driver-only (no admin or
		// rider override) and only while the trip is in_progress. Foreign or
		// unassigned callers already received ReasonHidden above.
		if !assigned {
			return Deny(ReasonForbidden)
		}
		if ride.Status != "in_progress" {
			return Deny(ReasonInvalidState)
		}
		return Allow()

	case RideActionConfirmCashReceived:
		// Driver payment-received confirmation is assigned-driver-only with a
		// hidden-404 pattern: foreign/unassigned callers (and every non-driver
		// role, including the rider owner) are hidden rather than forbidden.
		// Non-cash/non-completed state outcomes are the service's 409 contract.
		if !assigned {
			return Deny(ReasonHidden)
		}
		return Allow()

	case RideActionReportCashPayment:
		// Rider-reported Cash payment is owner-rider-only with a hidden-404
		// pattern: foreign riders, drivers (even assigned) and other roles are
		// hidden rather than forbidden. Non-cash/non-completed state outcomes
		// are the service's 409 contract.
		if !owner {
			return Deny(ReasonHidden)
		}
		return Allow()

	case RideActionRate:
		if !owner && !assigned {
			return Deny(ReasonForbidden)
		}
		if ride.Status != "completed" {
			return Deny(ReasonInvalidState)
		}
		return Allow()

	case RideActionTip:
		if !owner && !hasPaymentWrite(actor) {
			return Deny(ReasonForbidden)
		}
		if ride.Status != "completed" {
			return Deny(ReasonInvalidState)
		}
		return Allow()

	case RideActionUpdatePaymentMethod:
		if !owner && !hasPaymentWrite(actor) {
			return Deny(ReasonForbidden)
		}
		if !isPaymentMethodEditable(ride) {
			return Deny(ReasonInvalidState)
		}
		return Allow()

	case RideActionRetryPayment:
		if !owner && !hasPaymentWrite(actor) {
			return Deny(ReasonForbidden)
		}
		if !isPaymentRetryable(ride) {
			return Deny(ReasonInvalidState)
		}
		return Allow()

	case RideActionRetryCancellationFee:
		if !owner && !hasPaymentWrite(actor) {
			return Deny(ReasonForbidden)
		}
		if ride.Status != "cancelled" || ride.CancellationFeeCents <= 0 {
			return Deny(ReasonInvalidState)
		}
		return Allow()

	default:
		return Deny(ReasonForbidden)
	}
}

// CanPreviewCancellation is the read-only cancellation-options authorization.
// The rider route permits only the owner rider and the driver route only the
// assigned driver; wrong-role and foreign callers are hidden as 404 (there is
// no side effect and no reason to reveal ride existence). Cancellation state
// eligibility is NOT checked here: non-cancellable states still return a 200
// preview with cancellable=false / empty options.
func CanPreviewCancellation(actor Actor, ride model.Ride, callerActor string) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	switch callerActor {
	case "rider":
		if isOwnerRider(actor, ride.RiderID) {
			return Allow()
		}
	case "driver":
		if isAssignedDriver(actor, rideDriverID(ride)) {
			return Allow()
		}
	}
	return Deny(ReasonHidden)
}

// CanAccessSelf reports whether actor is acting on their own user-scoped
// profile/preferences/device resources. Identity always comes from the
// verified Actor; a mismatch is hidden so callers cannot probe other users.
func CanAccessSelf(actor Actor, targetUserID string) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if targetUserID == "" || actor.UserID != targetUserID {
		return Deny(ReasonHidden)
	}
	return Allow()
}

// CanAccessRiderSelf reports whether actor may use a rider-only self-service
// endpoint (for example own payment methods, preferences, favorites, tips).
// It is a role gate only: object access is still decided by the rider-scoped
// query/policy for the specific object.
func CanAccessRiderSelf(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if !actor.HasRole(RoleRider) {
		return Deny(ReasonForbidden)
	}
	return Allow()
}

// CanReadAdminPayments reports whether actor may read payment operations/admin
// reports: admins with payments:read or payments:write, and read-only support
// with payments:read. This is an endpoint-level role gate, so authenticated
// callers without the grant get ReasonForbidden (403), not hidden 404.
func CanReadAdminPayments(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasPaymentRead(actor) {
		return Allow()
	}
	return Deny(ReasonForbidden)
}

// CanManageAdminPayments reports whether actor may perform privileged payment
// operations (refund/dispute/reconciliation): only an admin carrying
// payments:write. Support is read-only by construction and gets 403.
func CanManageAdminPayments(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasPaymentWrite(actor) {
		return Allow()
	}
	return Deny(ReasonForbidden)
}

// Admin operations endpoint-level policy gates. These are role-and-scope gates
// for /api/v1/admin/* endpoints: authenticated callers without the required
// explicit admin/support scope get ReasonForbidden (403), never hidden 404.
// Riders/drivers cannot pass because hasScopedRead/Write require admin/support
// roles even if a stray scope were attached. Support is always read-only.

// CanReadAdminRides reports whether actor may list/inspect any ride through the
// admin ride API (rides:read or rides:write for admin/support).
func CanReadAdminRides(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasRideRead(actor) {
		return Allow()
	}
	return Deny(ReasonForbidden)
}

// CanManageAdminRides reports whether actor may perform audited admin ride
// interventions (cancel / status advance): admin with rides:write only.
func CanManageAdminRides(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasScopedWrite(actor, ScopeRidesWrite) {
		return Allow()
	}
	return Deny(ReasonForbidden)
}

// CanReadAdminUsers reports whether actor may inspect masked user/account
// projections through the admin users API.
func CanReadAdminUsers(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasUsersRead(actor) {
		return Allow()
	}
	return Deny(ReasonForbidden)
}

// CanManageAdminUsers reports whether actor may change user status or
// verification flags: admin with users:write only.
func CanManageAdminUsers(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasUsersWrite(actor) {
		return Allow()
	}
	return Deny(ReasonForbidden)
}

// CanReadAdminFeatures reports whether actor may inspect global feature-flag
// defaults.
func CanReadAdminFeatures(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasFeaturesRead(actor) {
		return Allow()
	}
	return Deny(ReasonForbidden)
}

// CanReadAdminPromotions reports whether actor may inspect promotion catalog
// rows including inactive/archived promotions.
func CanReadAdminPromotions(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasPromotionsRead(actor) {
		return Allow()
	}
	return Deny(ReasonForbidden)
}

// CanManageAdminPromotions reports whether actor may create/update/archive
// promotions: admin with promotions:write only.
func CanManageAdminPromotions(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasPromotionsWrite(actor) {
		return Allow()
	}
	return Deny(ReasonForbidden)
}

// CanReadCancellationCatalog reports whether actor may inspect the cancellation
// reason catalog and fee policies.
func CanReadCancellationCatalog(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasCancellationsRead(actor) {
		return Allow()
	}
	return Deny(ReasonForbidden)
}

// CanManageCancellationCatalog reports whether actor may author/version/archive
// cancellation reasons or fee policies: admin with cancellations:write only.
func CanManageCancellationCatalog(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasCancellationsWrite(actor) {
		return Allow()
	}
	return Deny(ReasonForbidden)
}

// CanReadAuditLogs reports whether actor may query the append-only audit log
// stream (GET /api/v1/admin/audit-logs). Reads are restricted to admin/support
// actors carrying the explicit audit:read scope; riders, drivers and scoped
// actors without audit:read are refused with ReasonForbidden (authenticated)
// or ReasonUnauthenticated (missing identity), never hidden-404 because the
// endpoint is role-gated rather than an object-existence endpoint.
func CanReadAuditLogs(actor Actor) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if hasScopedRead(actor, ScopeAuditRead) {
		return Allow()
	}
	return Deny(ReasonForbidden)
}

// CanReadDriverLocation reports whether actor may read targetDriverID's
// location: the driver themself, a rider whose active ride is assigned to that
// driver, or an admin/support actor with a ride read scope. Everyone else gets
// ReasonHidden so the endpoint cannot be used to track arbitrary drivers.
func CanReadDriverLocation(actor Actor, targetDriverID string, riderActiveRide *model.Ride) Decision {
	if actor.UserID == "" {
		return Deny(ReasonUnauthenticated)
	}
	if targetDriverID == "" {
		return Deny(ReasonHidden)
	}
	if actor.HasRole(RoleDriver) && actor.UserID == targetDriverID {
		return Allow()
	}
	if hasRideRead(actor) {
		return Allow()
	}
	if riderActiveRide != nil && isOwnerRider(actor, riderActiveRide.RiderID) &&
		rideDriverID(*riderActiveRide) == targetDriverID {
		return Allow()
	}
	return Deny(ReasonHidden)
}

func isCancellableStatus(status string) bool {
	switch status {
	case "pending", "accepted", "driver_arrived":
		return true
	default:
		return false
	}
}

func isDestinationChangeable(status string) bool {
	switch status {
	case "pending", "accepted", "driver_arrived", "in_progress":
		return true
	default:
		return false
	}
}

func isAdvanceableStatus(status string) bool {
	switch status {
	case "accepted", "driver_arrived", "in_progress":
		return true
	default:
		return false
	}
}

// isPaymentMethodEditable delegates to the single shared ride-payment
// predicate: only an open (pre-completion) ride can change its method. There is
// no payment-method switch after completion for any transition (card/wallet/
// Cash); completed/cancelled/other terminal statuses stay locked.
func isPaymentMethodEditable(ride model.Ride) bool {
	return model.RidePaymentMethodChangeAllowed(ride.Status)
}

// isPaymentRetryable mirrors the service precondition: completed, not already
// paid, and linked to a payment method. Legacy rides with no payment fields are
// rejected because there is no method to charge. Cash rides are deliberately
// let through to the service so card attempts on Cash answer the fixed public
// 409 message (even when a method id was attached) instead of a generic state
// conflict.
func isPaymentRetryable(ride model.Ride) bool {
	if ride.Status != "completed" {
		return false
	}
	if ride.PaymentStatus == model.PaymentStatusPaid {
		return false
	}
	if ride.PaymentMethodType == model.PaymentMethodTypeCash {
		return true
	}
	if ride.PaymentMethodID == nil || *ride.PaymentMethodID == "" {
		return false
	}
	return true
}
