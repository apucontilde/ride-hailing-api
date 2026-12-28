import {
  hasKnownEta,
  type HandlerRideReceiptResponse,
  type ModelRide,
  type ModelRideStop,
  type RideUpdatedMessage,
} from '@ride-hailing/api-client';
import type { MapPoint } from '../map/types';
import {
  mergeRidePaymentFields,
  paymentPatchFromRideMessage,
} from '../payments/payments';
import type { PlaceResult } from './places';

export type RiderStage =
  | 'login'
  | 'home'
  | 'search'
  | 'matching'
  | 'trip'
  | 'receipt'
  | 'profile'
  | 'history'
  | 'safety'
  | 'feedback';

export type RiderMenuSection = 'profile' | 'history' | 'safety' | 'feedback';

export function isRiderMenuSection(stage: RiderStage): stage is RiderMenuSection {
  return stage === 'profile' || stage === 'history' || stage === 'safety' || stage === 'feedback';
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
  readonly rideEta: undefined;
} {
  return {
    routeState: { status: 'error' },
    etaSeconds: undefined,
    rideEta: undefined,
  };
}

/** The server state machine allows rider cancellation only in these states. */
export function canCancelRide(status: string | undefined): boolean {
  return status === 'pending' || status === 'accepted' || status === 'driver_arrived';
}

export interface RiderCancelReset {
  readonly ride: null;
  readonly rideStops: readonly MapPoint[];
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
      return { primary: 'Driver arrived', eyebrow: 'PICKUP', supporting: 'Waiting at pickup' };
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

/** Stops are the ordered server array; the top-level dropoff is not a stop. */
export function pointsFromStops(stops: readonly ModelRideStop[] | undefined): MapPoint[] {
  if (!Array.isArray(stops)) return [];
  return stops.flatMap((stop): MapPoint[] => {
    if (typeof stop.lat !== 'number' || typeof stop.lng !== 'number') return [];
    if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) return [];
    return [{ lat: stop.lat, lng: stop.lng, label: stop.address }];
  });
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

export function isTerminalRideStatus(status: string | undefined): status is RiderTerminalStatus {
  return status === 'cancelled' || status === 'no_driver_available' || status === 'completed';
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
  readonly rideStops: readonly MapPoint[];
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
  readonly terminalRideId: string | undefined;
  readonly terminalStatus: RiderTerminalStatus | undefined;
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
    terminalRideId: undefined,
    terminalStatus: undefined,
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
    }
  | {
      readonly type: 'paymentSucceeded';
      readonly rideId: string;
      readonly requestId: number;
      readonly ride: ModelRide;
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

function reduceRideRestored(
  state: RiderLifecycleState,
  action: Extract<RiderLifecycleAction, { type: 'rideRestored' }>,
): RiderLifecycleState {
  if (!action.ride) {
    const cleared = clearRideLocalFields(state);
    return {
      ...cleared,
      stage: 'home',
      menuSection: null,
      // Remember the ride that vanished so a late WS event for it cannot
      // reopen matching/trip after an authoritative null restore.
      terminalRideId: state.ride?.id ?? state.terminalRideId,
      terminalStatus: undefined,
    };
  }
  const cleared = clearRideLocalFields(state);
  const nextStage = stageFromRide(action.ride.status);
  return {
    ...cleared,
    ride: action.ride,
    rideStops: pointsFromStops(action.stops),
    rideStatus: action.ride.status,
    stage: nextStage,
    menuSection: activeMenuSection(state.menuSection, nextStage),
    cancelError: action.cancelError,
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
      stage: 'home',
      menuSection: null,
    };
  }
  const cleared = clearRideLocalFields(state);
  const nextStage = stageFromRide(action.ride.status ?? 'pending');
  return {
    ...cleared,
    ride: action.ride,
    rideStops: pointsFromStops(action.stops),
    rideStatus: action.ride.status ?? 'pending',
    stage: nextStage,
    menuSection: null,
    terminalRideId: undefined,
    terminalStatus: undefined,
  };
}

function reduceRideUpdated(
  state: RiderLifecycleState,
  message: RideUpdatedMessage,
): RiderLifecycleState {
  const status = message.status;
  const messageRideId = message.ride_id;

  // An event for a different active ride is stale and must never overwrite the
  // newer ride. With no active ride, all non-terminal events are late noise.
  if (messageRideId !== undefined && state.ride !== null && messageRideId !== state.ride.id) {
    return state;
  }
  if (messageRideId !== undefined && state.ride === null) return state;
  if (state.ride === null) return state;

  const paymentPatch = paymentPatchFromRideMessage(message);
  if (status === undefined) {
    const nextEta = etaFromRideMessage(message);
    const nextDriver = driverPointFromRideMessage(message);
    if (nextEta === undefined && nextDriver === undefined && paymentPatch === undefined) {
      return state;
    }
    return {
      ...state,
      ...(nextEta !== undefined ? { rideEta: nextEta } : {}),
      ...(nextDriver !== undefined ? { driver: nextDriver } : {}),
      ...(paymentPatch !== undefined && state.ride !== null
        ? { ride: { ...state.ride, ...paymentPatch } }
        : {}),
    };
  }

  if (status === 'cancelled' || status === 'no_driver_available') {
    const rideId = state.ride.id;
    if (state.terminalStatus === status && state.terminalRideId === rideId) return state;
    return {
      ...clearRideLocalFields(state),
      stage: 'home',
      menuSection: null,
      terminalRideId: rideId,
      terminalStatus: status,
    };
  }

  if (status === 'completed') {
    const rideId = state.ride.id;
    if (state.terminalStatus === 'completed' && state.terminalRideId === rideId) return state;
    return {
      ...state,
      ...(paymentPatch !== undefined ? { ride: { ...state.ride, ...paymentPatch } } : {}),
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

  const nextEta = etaFromRideMessage(message);
  const nextDriver = driverPointFromRideMessage(message);
  const nextStage = stageForStatus(status, state.stage);
  return {
    ...state,
    ...(paymentPatch !== undefined ? { ride: { ...state.ride, ...paymentPatch } } : {}),
    rideStatus: status,
    stage: nextStage,
    ...(nextEta !== undefined ? { rideEta: nextEta } : {}),
    ...(nextDriver !== undefined ? { driver: nextDriver } : {}),
  };
}

export function riderLifecycleReducer(
  state: RiderLifecycleState,
  action: RiderLifecycleAction,
): RiderLifecycleState {
  switch (action.type) {
    case 'stage':
      return { ...state, stage: action.stage };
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
      };
    }
    case 'rideDone':
      return {
        ...clearRideLocalFields(state),
        stage: 'home',
        menuSection: null,
        terminalRideId: undefined,
        terminalStatus: undefined,
      };
    case 'signOut':
      return initialRiderLifecycleState('login');
  }
}
