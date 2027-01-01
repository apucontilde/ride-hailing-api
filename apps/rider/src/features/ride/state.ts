import {
  hasKnownEta,
  type HandlerRideReceiptResponse,
  type ModelRide,
  type ModelRideStop,
  type RideStopProgressMessage,
  type RideUpdatedMessage,
} from '@ride-hailing/api-client';
import { parseEntityVersion } from '../consistency/version';
import type { MapPoint } from '../map/types';
import {
  mergeRidePaymentFields,
  paymentPatchFromRideMessage,
  preserveConfirmedCashPaymentFields,
  type RidePaymentChangeTarget,
  type RidePaymentPatch,
} from '../payments/payments';
import type { PlaceResult } from './places';
import {
  applyRiderPlaceInfoToRide,
  applyRiderRidePlaceInfo,
  applyStopProgressToStops,
  mergeRiderStops,
  parseRiderRideUpdatedPlaces,
  parseStopProgressMessage,
  type RiderRideStop,
} from './stops';

export type RiderStage =
  | 'login'
  | 'home'
  | 'search'
  | 'matching'
  | 'trip'
  | 'receipt'
  | 'profile'
  | 'history'
  | 'payments'
  | 'safety'
  | 'feedback';

export type RiderMenuSection = 'profile' | 'history' | 'payments' | 'safety' | 'feedback';

export function isRiderMenuSection(stage: RiderStage): stage is RiderMenuSection {
  return stage === 'profile'
    || stage === 'history'
    || stage === 'payments'
    || stage === 'safety'
    || stage === 'feedback';
}

export type RideStatus =
  | 'pending'
  | 'accepted'
  | 'driver_arrived'
  | 'in_progress'
  | 'completed'
  | 'cancelled'
  | 'no_driver_available';

const UNKNOWN_ETA_LABEL = 'ETA unavailable';

/** Rider-facing driver-cancellation notice copy (actor + server reason label only). */
export const DRIVER_CANCELLED_ACTOR_LINE = 'Cancelled by driver';
export const DRIVER_CANCELLED_GENERIC_LINE = 'Driver cancelled the ride';
export const DRIVER_CANCELLED_NOTICE_RECOVERY_WINDOW_MS = 24 * 60 * 60 * 1000;

function noticeText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeCancelledBy(value: unknown): string {
  return noticeText(value).toLowerCase();
}

/** A driver-cancelled notice stores only the ride id and server catalog reason label. */
export interface RiderDriverCancelledNotice {
  readonly rideId: string;
  readonly reasonLabel?: string;
}

export function driverCancelledNoticeReasonLabel(ride: {
  readonly cancellation_reason_label?: unknown;
}): string | undefined {
  const label = noticeText(ride.cancellation_reason_label);
  return label.length > 0 ? label : undefined;
}

/** Build the notice from an authoritative cancelled ride snapshot (never note/fee fields). */
export function driverCancelledNoticeFromRide(
  ride: (ModelRide & { readonly cancelled_by?: unknown }) | null | undefined,
): RiderDriverCancelledNotice | undefined {
  if (!ride) return undefined;
  const rideId = noticeText(ride.id);
  if (rideId.length === 0 || ride.status !== 'cancelled') return undefined;
  if (normalizeCancelledBy(ride.cancelled_by) !== 'driver') return undefined;
  const reasonLabel = driverCancelledNoticeReasonLabel(ride);
  return { rideId, ...(reasonLabel !== undefined ? { reasonLabel } : {}) };
}

/**
 * Build the immediate notice from a WS/REST cancelled frame. The actor is
 * enough to paint the card; the reason label is filled in from GET /rides/:id.
 */
export function driverCancelledNoticeFromMessage(
  message: RideUpdatedMessage,
  fallbackRideId?: string,
): RiderDriverCancelledNotice | undefined {
  if (message.status !== 'cancelled') return undefined;
  const raw = message as { readonly cancelled_by?: unknown; readonly cancellation_reason_label?: unknown };
  if (normalizeCancelledBy(raw.cancelled_by) !== 'driver') return undefined;
  const rideId = noticeText(message.ride_id) || noticeText(fallbackRideId);
  if (rideId.length === 0) return undefined;
  const reasonLabel = noticeText(raw.cancellation_reason_label);
  return { rideId, ...(reasonLabel.length > 0 ? { reasonLabel } : {}) };
}

/** A recent terminal driver-cancelled ride is eligible for reopen/reconnect recovery. */
export function isRecentDriverCancelledRide(
  ride: (ModelRide & { readonly cancelled_by?: unknown }) | null | undefined,
  nowMs: number = Date.now(),
  windowMs: number = DRIVER_CANCELLED_NOTICE_RECOVERY_WINDOW_MS,
): boolean {
  if (!ride || ride.status !== 'cancelled') return false;
  if (normalizeCancelledBy(ride.cancelled_by) !== 'driver') return false;
  const stamp = noticeText(ride.cancelled_at) || noticeText(ride.updated_at) || noticeText(ride.created_at);
  if (stamp.length === 0) return true;
  const parsed = Date.parse(stamp);
  if (!Number.isFinite(parsed) || !Number.isFinite(nowMs) || !Number.isFinite(windowMs)) return false;
  const age = nowMs - parsed;
  return age >= -60_000 && age <= windowMs;
}

/** Pure transition table: WS/REST status -> the screen the rider should see. */
export function stageForStatus(status: string | undefined, current: RiderStage): RiderStage {
  switch (status) {
    case 'accepted':
    case 'driver_arrived':
    case 'in_progress':
      // WS is authoritative: even if the create response has not painted the
      // matching screen yet, an acceptance must open the active trip. A late
      // out-of-order event never reopens a completed receipt or the login form.
      return current === 'login' || current === 'receipt' ? current : 'trip';
    case 'completed':
      return 'receipt';
    case 'cancelled':
    case 'no_driver_available':
      return current === 'trip' || current === 'matching' ? 'home' : current;
    default:
      return current;
  }
}

export interface RiderStatusCopy {
  readonly primary: string;
  readonly eyebrow: string;
  readonly supporting?: string;
}

export interface RiderStatusCopyOptions {
  readonly error?: string;
  readonly etaSeconds?: number;
  readonly destinationLabel?: string;
  /**
   * Global arrival-geofence capability. Authoritative `driver_arrived` still
   * renders its primary status when false; only proximity-arrival supporting
   * copy is hidden. Missing defaults to preserving existing copy.
   */
  readonly arrivalGeofenceEnabled?: boolean;
}

export function latestRiderDestination(
  latest: MapPoint | undefined,
  fallback: MapPoint | undefined,
): MapPoint | undefined {
  return latest ?? fallback;
}

export function riderRouteRetryReset(): {
  readonly routeState: { readonly status: 'error' };
  readonly etaSeconds: undefined;
  readonly totalDistanceM: undefined;
  readonly totalDurationS: undefined;
  readonly rideEta: undefined;
} {
  return {
    routeState: { status: 'error' },
    etaSeconds: undefined,
    totalDistanceM: undefined,
    totalDurationS: undefined,
    rideEta: undefined,
  };
}

/** The server state machine allows rider cancellation only in these states. */
export function canCancelRide(status: string | undefined): boolean {
  return status === 'pending' || status === 'accepted' || status === 'driver_arrived';
}

export interface RiderCancelReset {
  readonly ride: null;
  readonly rideStops: readonly RiderRideStop[];
  readonly rideStatus: undefined;
  readonly rideEta: undefined;
  readonly driver: undefined;
  readonly tripRouteError: undefined;
  readonly requestError: undefined;
  readonly pendingDestination: undefined;
}

/** Ride-local state cleared only after the server confirms a cancellation. */
export function riderCancelReset(): RiderCancelReset {
  return {
    ride: null,
    rideStops: [],
    rideStatus: undefined,
    rideEta: undefined,
    driver: undefined,
    tripRouteError: undefined,
    requestError: undefined,
    pendingDestination: undefined,
  };
}

export function riderStatusCopy(
  status: string | undefined,
  options: RiderStatusCopyOptions = {},
): RiderStatusCopy {
  if (options.error) {
    return { primary: options.error, eyebrow: 'RIDE ERROR' };
  }
  switch (status) {
    case 'pending':
      return { primary: 'Finding a driver', eyebrow: 'RIDE REQUESTED' };
    case 'accepted':
      return {
        primary: 'Driver on the way',
        eyebrow: 'DRIVER ASSIGNED',
        supporting: isUnknownEta(options.etaSeconds) ? undefined : `ETA ${etaLabel(options.etaSeconds)}`,
      };
    case 'driver_arrived':
      return options.arrivalGeofenceEnabled === false
        ? { primary: 'Driver arrived', eyebrow: 'PICKUP' }
        : { primary: 'Driver arrived', eyebrow: 'PICKUP', supporting: 'Waiting at pickup' };
    case 'in_progress':
      return {
        primary: 'On the way',
        eyebrow: 'LIVE TRIP',
        supporting: options.destinationLabel ? `Destination · ${options.destinationLabel}` : 'Destination',
      };
    case 'completed':
      return { primary: 'Ride complete', eyebrow: 'RECEIPT' };
    case 'cancelled':
      return { primary: 'Ride cancelled', eyebrow: 'RIDE STATUS' };
    case 'no_driver_available':
      return { primary: 'No driver available', eyebrow: 'RIDE STATUS' };
    default:
      return { primary: 'Finding a driver', eyebrow: 'RIDE REQUESTED' };
  }
}

export function statusLabel(status: string | undefined): string {
  return riderStatusCopy(status).primary;
}

export function isUnknownEta(seconds: number | undefined): boolean {
  return !hasKnownEta(seconds);
}

/** Home shows the quote's route duration; active rides show only an API driver ETA. */
export function riderEtaForStage(
  stage: RiderStage,
  quoteEtaSeconds: number | undefined,
  driverEtaSeconds: number | undefined,
): number | undefined {
  return stage === 'home' ? quoteEtaSeconds : driverEtaSeconds;
}

/** 300 is the API sentinel for "unknown"; it is never rendered as a countdown. */
export function etaLabel(seconds: number | undefined): string {
  if (!hasKnownEta(seconds)) {
    return UNKNOWN_ETA_LABEL;
  }
  const minutes = Math.ceil((seconds as number) / 60);
  return `${minutes} min`;
}

/** The accepted ride.updated carries the assigned driver's last fix. */
export function driverPointFromRideMessage(message: RideUpdatedMessage): MapPoint | undefined {
  const location = (message.driver as { location?: { lat?: unknown; lng?: unknown; heading?: unknown } } | undefined)?.location;
  const lat = location?.lat;
  const lng = location?.lng;
  const heading = location?.heading;
  if (
    typeof lat !== 'number' || typeof lng !== 'number'
    || !Number.isFinite(lat) || !Number.isFinite(lng)
  ) return undefined;
  return {
    lat,
    lng,
    heading: typeof heading === 'number' && Number.isFinite(heading) ? heading : undefined,
    label: 'Driver',
  };
}

/** Additive WS fields are tolerated; preserve 300 as the unknown sentinel, but discard invalid values. */
export function etaFromRideMessage(message: RideUpdatedMessage): number | undefined {
  const direct = message.eta_seconds;
  const nested = (message.ride as { eta_seconds?: unknown } | undefined)?.eta_seconds;
  const value = typeof direct === 'number' ? direct : nested;
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  if (value === 300) return 300;
  return hasKnownEta(value) ? value : undefined;
}

export function isRiderLocationLive(stage: RiderStage): boolean {
  return stage === 'matching' || stage === 'trip';
}

/** Restore screen stage from a persisted ride after login or a socket reconnect. */
export function stageFromRide(status: string | undefined): RiderStage {
  switch (status) {
    case 'pending':
      return 'matching';
    case 'accepted':
    case 'driver_arrived':
    case 'in_progress':
      return 'trip';
    case 'completed':
      return 'receipt';
    default:
      return 'home';
  }
}

export type RiderTerminalStatus = 'cancelled' | 'no_driver_available' | 'completed';

const NO_DRIVER_AVAILABLE_MESSAGE = 'No driver available';

export function isTerminalRideStatus(status: string | undefined): status is RiderTerminalStatus {
  return status === 'cancelled' || status === 'no_driver_available' || status === 'completed';
}

const RIDE_STATUS_RANK: Readonly<Record<string, number>> = {
  pending: 0,
  accepted: 1,
  driver_arrived: 2,
  in_progress: 3,
  completed: 4,
  cancelled: 5,
  no_driver_available: 5,
};

/** Monotonic rank used so a late HTTP response cannot roll WS state backwards. */
export function rideStatusRank(status: string | undefined): number {
  if (status === undefined) return -1;
  return RIDE_STATUS_RANK[status] ?? -1;
}

/**
 * Single rider lifecycle snapshot. Keeping these fields together makes
 * restoration and terminal convergence atomic: a ride reset never leaves a
 * stale ETA, driver, route error, menu section, receipt or cancel error behind.
 */
export interface RiderLifecycleState {
  readonly stage: RiderStage;
  readonly menuSection: RiderMenuSection | null;
  readonly ride: ModelRide | null;
  readonly rideStops: readonly RiderRideStop[];
  readonly rideStatus: string | undefined;
  readonly rideEta: number | undefined;
  readonly driver: MapPoint | undefined;
  readonly tripRouteError: string | undefined;
  readonly requestError: string | undefined;
  readonly pendingDestination: PlaceResult | undefined;
  readonly cancelBusy: boolean;
  readonly cancelError: string | undefined;
  readonly receipt: HandlerRideReceiptResponse | undefined;
  readonly receiptError: string | undefined;
  readonly ratingOpen: boolean;
  readonly ratingBusy: boolean;
  readonly ratingError: string | undefined;
  readonly ratedScore: number | undefined;
  readonly paymentBusy: boolean;
  readonly paymentError: string | undefined;
  readonly paymentErrorKind: 'change' | 'retry' | undefined;
  readonly paymentRetryNonRetryable: boolean;
  readonly paymentRequestId: number;
  readonly paymentRetryChange: RidePaymentChangeTarget | undefined;
  readonly terminalRideId: string | undefined;
  readonly terminalStatus: RiderTerminalStatus | undefined;
  readonly driverCancelledNotice: RiderDriverCancelledNotice | undefined;
}

export function initialRiderLifecycleState(
  stage: RiderStage = 'login',
  menuSection: RiderMenuSection | null = null,
): RiderLifecycleState {
  return {
    stage,
    menuSection,
    ride: null,
    rideStops: [],
    rideStatus: undefined,
    rideEta: undefined,
    driver: undefined,
    tripRouteError: undefined,
    requestError: undefined,
    pendingDestination: undefined,
    cancelBusy: false,
    cancelError: undefined,
    receipt: undefined,
    receiptError: undefined,
    ratingOpen: false,
    ratingBusy: false,
    ratingError: undefined,
    ratedScore: undefined,
    paymentBusy: false,
    paymentError: undefined,
    paymentErrorKind: undefined,
    paymentRetryNonRetryable: false,
    paymentRequestId: 0,
    paymentRetryChange: undefined,
    terminalRideId: undefined,
    terminalStatus: undefined,
    driverCancelledNotice: undefined,
  };
}

export type RiderLifecycleAction =
  | { readonly type: 'stage'; readonly stage: RiderStage }
  | { readonly type: 'signedIn' }
  | { readonly type: 'setMenuSection'; readonly section: RiderMenuSection | null }
  | {
      readonly type: 'rideRestored';
      readonly ride: ModelRide | null;
      readonly stops: readonly ModelRideStop[] | undefined;
      readonly cancelError?: string;
    }
  | {
      readonly type: 'rideCreated';
      readonly ride: ModelRide | null;
      readonly stops: readonly ModelRideStop[] | undefined;
    }
  | { readonly type: 'rideUpdated'; readonly message: RideUpdatedMessage }
  | { readonly type: 'stopProgress'; readonly message: RideStopProgressMessage }
  | { readonly type: 'driverLocation'; readonly point: MapPoint }
  | { readonly type: 'setRouteError'; readonly message: string | undefined }
  | { readonly type: 'setRideEta'; readonly eta: number | undefined }
  | { readonly type: 'setRequestError'; readonly message: string | undefined }
  | { readonly type: 'setPendingDestination'; readonly destination: PlaceResult | undefined }
  | { readonly type: 'cancelStarted'; readonly rideId: string }
  | { readonly type: 'cancelSucceeded'; readonly rideId: string }
  | {
      readonly type: 'cancelFailed';
      readonly rideId: string;
      readonly message: string;
    }
  | {
      readonly type: 'receiptLoaded';
      readonly rideId: string;
      readonly receipt: HandlerRideReceiptResponse;
    }
  | {
      readonly type: 'receiptError';
      readonly rideId: string;
      readonly message: string | undefined;
    }
  | { readonly type: 'ratingToggled'; readonly rideId: string }
  | { readonly type: 'ratingStarted'; readonly rideId: string }
  | { readonly type: 'ratingSucceeded'; readonly rideId: string; readonly score: number }
  | { readonly type: 'ratingFailed'; readonly rideId: string; readonly message: string }
  | {
      readonly type: 'paymentStarted';
      readonly rideId: string;
      readonly requestId: number;
    }
  | {
      readonly type: 'paymentFailed';
      readonly rideId: string;
      readonly requestId: number;
      readonly kind: 'change' | 'retry';
      readonly message: string;
      readonly nonRetryable?: boolean;
      readonly retryChange?: RidePaymentChangeTarget;
    }
  | {
      readonly type: 'paymentSucceeded';
      readonly rideId: string;
      readonly requestId: number;
      readonly ride: ModelRide;
    }
  | {
      readonly type: 'rideSynced';
      readonly ride: ModelRide;
      readonly stops?: readonly ModelRideStop[];
      readonly paymentConflict?: {
        readonly message: string;
        readonly requestId: number;
        readonly retryChange: RidePaymentChangeTarget;
      };
    }
  | {
      readonly type: 'driverCancelledNoticeReasonLoaded';
      readonly rideId: string;
      readonly reasonLabel?: string;
    }
  | {
      readonly type: 'driverCancelledNoticeRecovered';
      readonly rideId: string;
      readonly reasonLabel?: string;
    }
  | {
      readonly type: 'driverCancelledNoticeDismissed';
      readonly rideId?: string;
    }
  | { readonly type: 'rideDone' }
  | { readonly type: 'signOut' };

/** Clear every ride-local field; quote/pickup state intentionally lives outside this reducer. */
function clearRideLocalFields(state: RiderLifecycleState): RiderLifecycleState {
  return {
    ...state,
    ride: null,
    rideStops: [],
    rideStatus: undefined,
    rideEta: undefined,
    driver: undefined,
    tripRouteError: undefined,
    requestError: undefined,
    pendingDestination: undefined,
    cancelBusy: false,
    cancelError: undefined,
    receipt: undefined,
    receiptError: undefined,
    ratingOpen: false,
    ratingBusy: false,
    ratingError: undefined,
    ratedScore: undefined,
    paymentBusy: false,
    paymentError: undefined,
    paymentErrorKind: undefined,
    paymentRetryNonRetryable: false,
    paymentRequestId: 0,
    paymentRetryChange: undefined,
  };
}

function activeMenuSection(
  menuSection: RiderMenuSection | null,
  stage: RiderStage,
): RiderMenuSection | null {
  if (
    menuSection === 'history'
    && (stage === 'matching' || stage === 'trip' || stage === 'receipt')
  ) {
    return null;
  }
  return menuSection;
}

function applyPaymentConflict(
  state: RiderLifecycleState,
  conflict: {
    readonly message: string;
    readonly requestId: number;
    readonly retryChange: RidePaymentChangeTarget;
  } | undefined,
): RiderLifecycleState {
  if (conflict === undefined) return state;
  if (state.paymentRequestId !== conflict.requestId) return state;
  return {
    ...state,
    paymentBusy: false,
    paymentError: conflict.message,
    paymentErrorKind: 'change',
    paymentRetryNonRetryable: false,
    paymentRetryChange: conflict.retryChange,
  };
}

function reduceRideSynced(
  state: RiderLifecycleState,
  action: Extract<RiderLifecycleAction, { type: 'rideSynced' }>,
): RiderLifecycleState {
  const incoming = action.ride;
  // Never resurrect an exited/replaced ride from a late refresh response.
  if (state.ride === null || state.ride.id !== incoming.id) return state;
  const incomingStatus = incoming.status ?? state.rideStatus ?? state.ride.status;
  const stopsPatch = action.stops !== undefined
    ? { rideStops: mergeRiderStops(state.rideStops, action.stops) }
    : {};
  const existingStatus = state.rideStatus ?? state.ride.status;
  if (
    existingStatus === 'completed'
    && incomingStatus !== 'completed'
  ) {
    return applyPaymentConflict(state, action.paymentConflict);
  }
  if (
    existingStatus !== undefined
    && incomingStatus !== undefined
    && rideStatusRank(incomingStatus) < rideStatusRank(existingStatus)
  ) {
    // A late snapshot must not roll WS-advanced state backwards.
    return applyPaymentConflict(state, action.paymentConflict);
  }
  if (
    (existingStatus === 'cancelled' || existingStatus === 'no_driver_available')
    && incomingStatus !== existingStatus
  ) {
    return applyPaymentConflict(state, action.paymentConflict);
  }
  const currentVersion = parseEntityVersion(state.ride.version);
  const incomingVersion = parseEntityVersion(incoming.version);
  if (
    currentVersion !== undefined
    && incomingVersion !== undefined
    && incomingVersion < currentVersion
  ) {
    // A late refresh must not overwrite a newer confirmed edit/version.
    return applyPaymentConflict(state, action.paymentConflict);
  }

  if (incomingStatus === 'cancelled' || incomingStatus === 'no_driver_available') {
    const incomingNotice = incomingStatus === 'cancelled'
      ? driverCancelledNoticeFromRide(incoming)
      : undefined;
    const priorNotice = state.driverCancelledNotice;
    const keptReason = incomingNotice !== undefined
      && incomingNotice.reasonLabel === undefined
      && priorNotice !== undefined
      && priorNotice.rideId === incoming.id
      && priorNotice.reasonLabel !== undefined
      ? priorNotice.reasonLabel
      : undefined;
    const notice = incomingNotice !== undefined
      ? {
          ...incomingNotice,
          ...(keptReason !== undefined ? { reasonLabel: keptReason } : {}),
        }
      : undefined;
    return {
      ...clearRideLocalFields(state),
      stage: 'home',
      menuSection: null,
      terminalRideId: incoming.id,
      terminalStatus: incomingStatus,
      driverCancelledNotice: notice,
      ...(incomingStatus === 'no_driver_available'
        ? { requestError: NO_DRIVER_AVAILABLE_MESSAGE }
        : {}),
    };
  }

  const syncedRide = preserveConfirmedCashPaymentFields(state.ride, incoming);
  if (incomingStatus === 'completed') {
    if (state.stage === 'receipt' || state.terminalStatus === 'completed') {
      return applyPaymentConflict({
        ...state,
        ride: syncedRide,
        ...stopsPatch,
        rideStatus: 'completed',
      }, action.paymentConflict);
    }
    return applyPaymentConflict({
      ...state,
      ride: syncedRide,
      ...stopsPatch,
      rideStatus: 'completed',
      stage: 'receipt',
      menuSection: null,
      tripRouteError: undefined,
      requestError: undefined,
      pendingDestination: undefined,
      cancelBusy: false,
      cancelError: undefined,
      receipt: undefined,
      receiptError: undefined,
      ratingOpen: false,
      ratingBusy: false,
      ratingError: undefined,
      ratedScore: undefined,
      terminalRideId: incoming.id,
      terminalStatus: 'completed',
    }, action.paymentConflict);
  }

  const next: RiderLifecycleState = {
    ...state,
    ride: syncedRide,
    ...stopsPatch,
    ...(incomingStatus !== undefined ? { rideStatus: incomingStatus } : {}),
  };
  return applyPaymentConflict(next, action.paymentConflict);
}

function reduceRideRestored(
  state: RiderLifecycleState,
  action: Extract<RiderLifecycleAction, { type: 'rideRestored' }>,
): RiderLifecycleState {
  if (!action.ride) {
    // A reconnect while the receipt is open must not discard a completed
    // receipt just because GET /rides/current only returns ACTIVE rides.
    if (
      state.terminalStatus === 'completed'
      || state.rideStatus === 'completed'
      || state.ride?.status === 'completed'
    ) {
      return action.cancelError !== undefined
        ? { ...state, cancelError: action.cancelError }
        : state;
    }
    const cleared = clearRideLocalFields(state);
    return {
      ...cleared,
      stage: state.stage === 'login' ? 'login' : 'home',
      menuSection: null,
      // Keep a known terminal reason (e.g. no_driver_available) and its
      // request error when a late null restore follows it, so the dismissal
      // never turns into a silent return to Home.
      ...(state.terminalStatus === 'no_driver_available'
        ? {
            requestError: state.requestError ?? NO_DRIVER_AVAILABLE_MESSAGE,
            terminalStatus: state.terminalStatus,
          }
        : {}),
      // Remember the ride that vanished so a late WS event for it cannot
      // reopen matching/trip after an authoritative null restore.
      terminalRideId: state.ride?.id ?? state.terminalRideId,
    };
  }

  const incomingStatus = action.ride.status;
  // A terminal/dismissed ride must never reopen from a late restore response.
  if (
    state.terminalRideId === action.ride.id
    && state.ride === null
    && isTerminalRideStatus(state.terminalStatus)
  ) {
    return state;
  }
  const sameRide = state.ride !== null && state.ride.id === action.ride.id;
  const existingStatus = sameRide && state.ride !== null
    ? (state.rideStatus ?? state.ride.status)
    : undefined;
  if (sameRide && state.ride !== null) {
    const currentVersion = parseEntityVersion(state.ride.version);
    const incomingVersion = parseEntityVersion(action.ride.version);
    if (
      currentVersion !== undefined
      && incomingVersion !== undefined
      && incomingVersion < currentVersion
    ) {
      return state;
    }
  }
  if (
    state.terminalStatus === 'completed'
    && state.terminalRideId === action.ride.id
    && incomingStatus === 'completed'
  ) {
    return state;
  }
  if (
    existingStatus !== undefined
    && rideStatusRank(incomingStatus) >= 0
    && rideStatusRank(existingStatus) > rideStatusRank(incomingStatus)
  ) {
    return state;
  }
  if (incomingStatus === 'cancelled' || incomingStatus === 'no_driver_available') {
    const incomingNotice = incomingStatus === 'cancelled'
      ? driverCancelledNoticeFromRide(action.ride)
      : undefined;
    const priorNotice = state.driverCancelledNotice;
    const keptReason = incomingNotice !== undefined
      && incomingNotice.reasonLabel === undefined
      && priorNotice !== undefined
      && priorNotice.rideId === action.ride.id
      && priorNotice.reasonLabel !== undefined
      ? priorNotice.reasonLabel
      : undefined;
    const notice = incomingNotice !== undefined
      ? {
          ...incomingNotice,
          ...(keptReason !== undefined ? { reasonLabel: keptReason } : {}),
        }
      : undefined;
    return {
      ...clearRideLocalFields(state),
      stage: state.stage === 'login' ? 'login' : 'home',
      menuSection: null,
      terminalRideId: action.ride.id,
      terminalStatus: incomingStatus,
      driverCancelledNotice: notice,
      ...(incomingStatus === 'no_driver_available'
        ? { requestError: NO_DRIVER_AVAILABLE_MESSAGE }
        : {}),
    };
  }
  const nextStage = stageFromRide(incomingStatus);
  if (nextStage === 'home') {
    // Never keep a non-home ride row while painting the Home request screen.
    return {
      ...clearRideLocalFields(state),
      stage: state.stage === 'login' ? 'login' : 'home',
      menuSection: null,
      terminalRideId: action.ride.id,
      terminalStatus: undefined,
      driverCancelledNotice: undefined,
    };
  }
  const cleared = clearRideLocalFields(state);
  const restoredRide = sameRide && state.ride !== null
    ? preserveConfirmedCashPaymentFields(state.ride, action.ride)
    : action.ride;
  const restoredStops = action.stops !== undefined
    ? mergeRiderStops(sameRide ? state.rideStops : [], action.stops)
    : sameRide ? state.rideStops : [];
  return {
    ...cleared,
    ride: restoredRide,
    rideStops: restoredStops,
    rideStatus: incomingStatus,
    stage: nextStage,
    menuSection: activeMenuSection(state.menuSection, nextStage),
    cancelError: action.cancelError,
    driverCancelledNotice: undefined,
    // A same-status restore fills in authoritative ride/stops data without
    // erasing live WS driver/ETA values already painted for this ride.
    ...(sameRide && existingStatus === incomingStatus
      ? { driver: state.driver, rideEta: state.rideEta }
      : {}),
    terminalRideId: undefined,
    terminalStatus: undefined,
  };
}

function reduceRideCreated(
  state: RiderLifecycleState,
  action: Extract<RiderLifecycleAction, { type: 'rideCreated' }>,
): RiderLifecycleState {
  if (!action.ride) {
    return {
      ...clearRideLocalFields(state),
      stage: state.stage === 'login' ? 'login' : 'home',
      menuSection: null,
      driverCancelledNotice: undefined,
    };
  }
  const status = action.ride.status ?? 'pending';
  if (
    state.terminalRideId === action.ride.id
    && (state.ride === null || isTerminalRideStatus(state.terminalStatus))
  ) {
    // A late create response must not reopen a ride that already ended or was
    // dismissed from the receipt.
    return state;
  }
  const sameRide = state.ride?.id === action.ride.id;
  const existingStatus = sameRide
    ? (state.rideStatus ?? state.ride?.status)
    : undefined;
  if (sameRide && rideStatusRank(existingStatus) > rideStatusRank(status)) {
    // WS/restore already advanced this ride further than the HTTP snapshot.
    return state;
  }
  const sameStatus = sameRide && existingStatus === status;
  const nextStage = stageFromRide(status);
  if (nextStage === 'home') {
    return {
      ...clearRideLocalFields(state),
      stage: state.stage === 'login' ? 'login' : 'home',
      menuSection: null,
      terminalRideId: action.ride.id,
      terminalStatus: isTerminalRideStatus(status) ? status : undefined,
      driverCancelledNotice: status === 'cancelled'
        ? driverCancelledNoticeFromRide(action.ride)
        : undefined,
      ...(status === 'no_driver_available'
        ? { requestError: NO_DRIVER_AVAILABLE_MESSAGE }
        : {}),
    };
  }
  const cleared = clearRideLocalFields(state);
  const createdRide = sameRide && state.ride !== null
    ? preserveConfirmedCashPaymentFields(state.ride, action.ride)
    : action.ride;
  const createdStops = action.stops !== undefined
    ? mergeRiderStops(sameRide ? state.rideStops : [], action.stops)
    : sameRide ? state.rideStops : [];
  return {
    ...cleared,
    ride: createdRide,
    rideStops: createdStops,
    rideStatus: status,
    stage: nextStage,
    menuSection: null,
    ...(sameStatus ? { driver: state.driver, rideEta: state.rideEta } : {}),
    terminalRideId: undefined,
    terminalStatus: undefined,
    driverCancelledNotice: undefined,
  };
}

function applyRidePaymentPatch(ride: ModelRide, patch: RidePaymentPatch | undefined): ModelRide {
  if (patch === undefined) return ride;
  return mergeRidePaymentFields(ride, { ...ride, ...patch } as ModelRide);
}

function reduceRideUpdated(
  state: RiderLifecycleState,
  message: RideUpdatedMessage,
): RiderLifecycleState {
  const status = message.status;
  const messageRideId = message.ride_id;
  const paymentPatch = paymentPatchFromRideMessage(message);

  if (state.ride !== null) {
    const messageVersion = parseEntityVersion((paymentPatch as { version?: unknown } | undefined)?.version);
    const currentVersion = parseEntityVersion(state.ride.version);
    if (
      messageVersion !== undefined
      && currentVersion !== undefined
      && messageVersion < currentVersion
    ) {
      // A late WS frame carrying an older ride version must not roll back
      // confirmed payment/status fields.
      return state;
    }
    // An event for a different active ride is stale and must never overwrite
    // the newer ride.
    if (messageRideId !== undefined && messageRideId !== state.ride.id) {
      return state;
    }
    if (
      status !== undefined
      && status !== 'completed'
      && state.terminalStatus === 'completed'
      && state.terminalRideId === state.ride.id
    ) {
      // A late non-terminal update must not regress a completed receipt.
      return paymentPatch !== undefined
        ? { ...state, ride: applyRidePaymentPatch(state.ride, paymentPatch) }
        : state;
    }
    if (status === undefined) {
      const currentRideStatus = state.rideStatus ?? state.ride.status;
      const completedTerminal = state.terminalStatus === 'completed'
        && state.terminalRideId === state.ride.id;
      if (completedTerminal || currentRideStatus === 'completed') {
        // Status-less legacy frames must never mutate a completed terminal
        // ride's places or payment fields, even when the version is absent,
        // equal, or newer.
        return state;
      }
      const placed = applyRiderRidePlaceInfo(
        { ride: state.ride, stops: state.rideStops },
        message,
      );
      const placedRide = placed.ride ?? state.ride;
      const nextEta = etaFromRideMessage(message);
      const nextDriver = driverPointFromRideMessage(message);
      if (
        nextEta === undefined
        && nextDriver === undefined
        && paymentPatch === undefined
        && placedRide === state.ride
        && placed.stops === state.rideStops
      ) {
        return state;
      }
      const nextRide = paymentPatch !== undefined
        ? applyRidePaymentPatch(placedRide, paymentPatch)
        : placedRide;
      return {
        ...state,
        ...(nextRide !== state.ride ? { ride: nextRide } : {}),
        ...(placed.stops !== state.rideStops ? { rideStops: placed.stops } : {}),
        ...(nextEta !== undefined ? { rideEta: nextEta } : {}),
        ...(nextDriver !== undefined ? { driver: nextDriver } : {}),
      };
    }

    if (status === 'cancelled' || status === 'no_driver_available') {
      const rideId = state.ride.id;
      if (state.terminalStatus === status && state.terminalRideId === rideId) return state;
      const notice = status === 'cancelled'
        ? driverCancelledNoticeFromMessage(message, rideId)
        : undefined;
      return {
        ...clearRideLocalFields(state),
        stage: 'home',
        menuSection: null,
        terminalRideId: rideId,
        terminalStatus: status,
        driverCancelledNotice: notice,
        ...(status === 'no_driver_available'
          ? { requestError: NO_DRIVER_AVAILABLE_MESSAGE }
          : {}),
      };
    }

    if (status === 'completed') {
      const rideId = state.ride.id;
      const placed = applyRiderRidePlaceInfo(
        { ride: state.ride, stops: state.rideStops },
        message,
      );
      const placedRide = placed.ride ?? state.ride;
      const nextRide = paymentPatch !== undefined
        ? applyRidePaymentPatch(placedRide, paymentPatch)
        : placedRide;
      if (state.terminalStatus === 'completed' && state.terminalRideId === rideId) {
        if (nextRide === state.ride && placed.stops === state.rideStops) return state;
        return {
          ...state,
          ...(nextRide !== state.ride ? { ride: nextRide } : {}),
          ...(placed.stops !== state.rideStops ? { rideStops: placed.stops } : {}),
        };
      }
      return {
        ...state,
        ride: nextRide,
        rideStops: placed.stops,
        rideStatus: 'completed',
        stage: 'receipt',
        menuSection: null,
        tripRouteError: undefined,
        requestError: undefined,
        pendingDestination: undefined,
        cancelBusy: false,
        cancelError: undefined,
        receipt: undefined,
        receiptError: undefined,
        ratingOpen: false,
        ratingBusy: false,
        ratingError: undefined,
        ratedScore: undefined,
        terminalRideId: rideId,
        terminalStatus: 'completed',
      };
    }

    const placed = applyRiderRidePlaceInfo(
      { ride: state.ride, stops: state.rideStops },
      message,
    );
    const placedRide = placed.ride ?? state.ride;
    const nextRide = paymentPatch !== undefined
      ? applyRidePaymentPatch(placedRide, paymentPatch)
      : placedRide;
    const nextEta = etaFromRideMessage(message);
    const nextDriver = driverPointFromRideMessage(message);
    const nextStage = stageForStatus(status, state.stage);
    return {
      ...state,
      ride: nextRide,
      rideStops: placed.stops,
      rideStatus: status,
      stage: nextStage,
      ...(nextEta !== undefined ? { rideEta: nextEta } : {}),
      ...(nextDriver !== undefined ? { driver: nextDriver } : {}),
    };
  }

  // Local ride is missing (lost/ambiguous create response or a stale restore).
  // Recover only with an authoritative ride id; never reopen a rubbed-out or
  // dismissed terminal ride, and never mutate the login screen.
  if (messageRideId === undefined || state.stage === 'login') return state;
  // Any newer terminal tombstone (dismissed notice, completed receipt, prior
  // cancellation) blocks late frames for unrelated/older rides.
  if (state.terminalRideId !== undefined) return state;
  if (status === undefined) return state;

  if (status === 'cancelled' || status === 'no_driver_available') {
    const notice = status === 'cancelled'
      ? driverCancelledNoticeFromMessage(message, messageRideId)
      : undefined;
    return {
      ...clearRideLocalFields(state),
      stage: 'home',
      menuSection: null,
      terminalRideId: messageRideId,
      terminalStatus: status,
      driverCancelledNotice: notice,
      ...(status === 'no_driver_available'
        ? { requestError: NO_DRIVER_AVAILABLE_MESSAGE }
        : {}),
    };
  }

  const places = parseRiderRideUpdatedPlaces(message);
  const recoveredRideFor = (statusValue: string): ModelRide => {
    const base = {
      id: messageRideId,
      status: statusValue,
      ...(paymentPatch ?? {}),
    } as ModelRide;
    return places === undefined ? base : applyRiderPlaceInfoToRide(base, places);
  };

  if (status === 'completed') {
    return {
      ...clearRideLocalFields(state),
      ride: recoveredRideFor('completed'),
      rideStops: [],
      rideStatus: 'completed',
      stage: 'receipt',
      menuSection: null,
      terminalRideId: messageRideId,
      terminalStatus: 'completed',
      driverCancelledNotice: undefined,
    };
  }

  const recoveredRide = recoveredRideFor(status);
  const nextEta = etaFromRideMessage(message);
  const nextDriver = driverPointFromRideMessage(message);
  const nextStage = stageFromRide(status);
  if (nextStage === 'home') return state;
  return {
    ...clearRideLocalFields(state),
    ride: recoveredRide,
    rideStops: [],
    rideStatus: status,
    stage: nextStage,
    menuSection: null,
    ...(nextEta !== undefined ? { rideEta: nextEta } : {}),
    ...(nextDriver !== undefined ? { driver: nextDriver } : {}),
    terminalRideId: undefined,
    terminalStatus: undefined,
    driverCancelledNotice: undefined,
  };
}

/**
 * A restored ride may fill the Home request draft endpoints only while it is
 * still an acceptable active/restorable ride. A finished receipt or dismissed
 * terminal ride must never repopulate pickup/dropoff from a late restore frame.
 */
export function shouldApplyRestoredRideEndpoints(
  state: RiderLifecycleState,
  ride: ModelRide,
): boolean {
  if (state.terminalRideId !== ride.id) return true;
  if (state.terminalStatus === 'completed') return false;
  return !(state.ride === null && isTerminalRideStatus(state.terminalStatus));
}

export function riderLifecycleReducer(
  state: RiderLifecycleState,
  action: RiderLifecycleAction,
): RiderLifecycleState {
  switch (action.type) {
    case 'stage': {
      if (action.stage === 'home' && state.ride !== null) {
        // An active/completed ride owns the screen; never fall back to the
        // request surface (Confirm ride) while a ride still exists.
        const rideStage = stageFromRide(state.rideStatus ?? state.ride.status);
        if (rideStage === 'home' || rideStage === state.stage) return state;
        return { ...state, stage: rideStage };
      }
      return { ...state, stage: action.stage };
    }
    case 'signedIn':
      return state.stage === 'login' ? { ...state, stage: 'home' } : state;
    case 'setMenuSection':
      return { ...state, menuSection: action.section };
    case 'rideRestored':
      return reduceRideRestored(state, action);
    case 'rideCreated':
      return reduceRideCreated(state, action);
    case 'rideUpdated':
      return reduceRideUpdated(state, action.message);
    case 'stopProgress': {
      const currentRide = state.ride;
      if (!currentRide) return state;
      if (state.stage === 'login' || state.stage === 'receipt') return state;
      if (state.terminalRideId === currentRide.id) return state;
      const currentStatus = state.rideStatus ?? currentRide.status;
      if (isTerminalRideStatus(currentStatus)) return state;
      const update = parseStopProgressMessage(action.message);
      if (!update) return state;
      if (update.rideId !== undefined && update.rideId !== currentRide.id) return state;
      const nextStops = applyStopProgressToStops(state.rideStops, update);
      if (nextStops === state.rideStops) return state;
      return { ...state, rideStops: nextStops };
    }
    case 'rideSynced':
      return reduceRideSynced(state, action);
    case 'driverLocation':
      if (state.ride === null) return state;
      if (state.stage !== 'matching' && state.stage !== 'trip') return state;
      return { ...state, driver: action.point };
    case 'setRouteError':
      return { ...state, tripRouteError: action.message };
    case 'setRideEta':
      return { ...state, rideEta: action.eta };
    case 'setRequestError':
      return { ...state, requestError: action.message };
    case 'setPendingDestination':
      return { ...state, pendingDestination: action.destination };
    case 'cancelStarted':
      if (state.ride?.id !== action.rideId) return state;
      return { ...state, cancelBusy: true, cancelError: undefined };
    case 'cancelSucceeded': {
      if (state.ride !== null && state.ride.id !== action.rideId) return state;
      if (
        state.ride === null
        && state.terminalRideId !== undefined
        && state.terminalRideId !== action.rideId
      ) {
        return state;
      }
      return {
        ...clearRideLocalFields(state),
        stage: 'home',
        menuSection: null,
        terminalRideId: action.rideId,
        terminalStatus: 'cancelled',
        driverCancelledNotice: undefined,
      };
    }
    case 'cancelFailed':
      if (state.ride?.id !== action.rideId) return state;
      return { ...state, cancelBusy: false, cancelError: action.message };
    case 'receiptLoaded':
      if (state.ride?.id !== action.rideId || state.stage !== 'receipt') return state;
      return { ...state, receipt: action.receipt, receiptError: undefined };
    case 'receiptError':
      if (state.ride?.id !== action.rideId || state.stage !== 'receipt') return state;
      return { ...state, receiptError: action.message };
    case 'ratingToggled':
      if (state.ride?.id !== action.rideId) return state;
      return {
        ...state,
        ratingOpen: !state.ratingOpen,
        ratingError: undefined,
      };
    case 'ratingStarted':
      if (state.ride?.id !== action.rideId) return state;
      return { ...state, ratingBusy: true, ratingError: undefined };
    case 'ratingSucceeded':
      if (state.ride?.id !== action.rideId) return state;
      return {
        ...state,
        ratingBusy: false,
        ratingError: undefined,
        ratedScore: action.score,
      };
    case 'ratingFailed':
      if (state.ride?.id !== action.rideId) return state;
      return { ...state, ratingBusy: false, ratingError: action.message };
    case 'paymentStarted':
      if (state.ride?.id !== action.rideId) return state;
      return {
        ...state,
        paymentBusy: true,
        paymentError: undefined,
        paymentErrorKind: undefined,
        paymentRetryNonRetryable: false,
        paymentRequestId: action.requestId,
        paymentRetryChange: undefined,
      };
    case 'paymentFailed':
      if (state.ride?.id !== action.rideId) return state;
      if (state.paymentRequestId !== action.requestId) return state;
      return {
        ...state,
        paymentBusy: false,
        paymentError: action.message,
        paymentErrorKind: action.kind,
        paymentRetryNonRetryable: action.kind === 'retry' && action.nonRetryable === true,
        paymentRetryChange: action.kind === 'change' ? action.retryChange : undefined,
      };
    case 'paymentSucceeded': {
      if (state.ride?.id !== action.rideId) return state;
      if (state.paymentRequestId !== action.requestId) return state;
      if (action.ride.id !== undefined && action.ride.id !== action.rideId) return state;
      return {
        ...state,
        ride: mergeRidePaymentFields(state.ride, action.ride),
        paymentBusy: false,
        paymentError: undefined,
        paymentErrorKind: undefined,
        paymentRetryNonRetryable: false,
        paymentRetryChange: undefined,
      };
    }
    case 'rideDone':
      // Keep the finished ride id/status as a tombstone so late WS/restore
      // frames for it cannot reopen the receipt after the rider tapped Done.
      return {
        ...clearRideLocalFields(state),
        stage: 'home',
        menuSection: null,
        terminalRideId: state.terminalRideId ?? state.ride?.id,
        terminalStatus: state.terminalStatus ?? 'completed',
        driverCancelledNotice: undefined,
      };
    case 'driverCancelledNoticeReasonLoaded': {
      const notice = state.driverCancelledNotice;
      if (!notice || notice.rideId !== action.rideId) return state;
      const reasonLabel = noticeText(action.reasonLabel);
      if (reasonLabel.length === 0 || reasonLabel === notice.reasonLabel) return state;
      return {
        ...state,
        driverCancelledNotice: { rideId: notice.rideId, reasonLabel },
      };
    }
    case 'driverCancelledNoticeRecovered': {
      const rideId = noticeText(action.rideId);
      if (rideId.length === 0) return state;
      const existing = state.driverCancelledNotice;
      const reasonLabel = noticeText(action.reasonLabel) || undefined;
      if (existing !== undefined) {
        if (existing.rideId !== rideId) return state;
        if (reasonLabel === undefined || reasonLabel === existing.reasonLabel) return state;
        return {
          ...state,
          driverCancelledNotice: { rideId, reasonLabel },
        };
      }
      if (state.ride !== null) return state;
      if (state.stage === 'matching' || state.stage === 'trip' || state.stage === 'receipt') return state;
      if (state.terminalRideId !== undefined) {
        const sameRide = state.terminalRideId === rideId;
        if (!sameRide || state.terminalStatus !== undefined) return state;
      }
      return {
        ...state,
        stage: state.stage === 'login' ? 'login' : 'home',
        menuSection: null,
        terminalRideId: rideId,
        terminalStatus: 'cancelled',
        driverCancelledNotice: {
          rideId,
          ...(reasonLabel !== undefined ? { reasonLabel } : {}),
        },
      };
    }
    case 'driverCancelledNoticeDismissed': {
      const notice = state.driverCancelledNotice;
      if (notice === undefined) return state;
      if (action.rideId !== undefined && notice.rideId !== action.rideId) return state;
      return { ...state, driverCancelledNotice: undefined };
    }
    case 'signOut':
      return initialRiderLifecycleState('login');
  }
}
