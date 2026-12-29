import { toApiFailure } from '@poc/core';
import type {
  CancellationPreviewView,
  CancellationRequestBody,
} from '@poc/ui';
import {
  driverCancellationSubmitBody,
  parseDriverCancellationRide,
  type DriverCancellationSnapshot,
  type DriverCancellationSuccess,
} from '../../core/cancellation';
import { publicMessage } from '../../core/errors';
import { parseRideResponse, type RideSnapshot } from '../../core/model';

export const DRIVER_CANCELLATION_NOTE_MAX = 500;

/** One fresh Idempotency-Key per explicit confirm attempt. */
export function newDriverCancellationKey(): string {
  const maybeCrypto = globalThis.crypto as { randomUUID?: () => string } | undefined;
  if (maybeCrypto && typeof maybeCrypto.randomUUID === 'function') {
    return `cancel-${maybeCrypto.randomUUID()}`;
  }
  return `cancel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export interface DriverCancellationSheetState {
  readonly open: boolean;
  readonly rideId?: string;
  readonly previewRequestId: number;
  readonly loadingPreview: boolean;
  readonly preview?: CancellationPreviewView;
  readonly previewError?: string;
  readonly unavailableRideId?: string;
  readonly selectedReasonCode?: string;
  readonly note: string;
  readonly submitting: boolean;
  readonly submitError?: string;
  readonly success?: DriverCancellationSuccess;
}

export const initialDriverCancellationSheetState: DriverCancellationSheetState = {
  open: false,
  previewRequestId: 0,
  loadingPreview: false,
  note: '',
  submitting: false,
};

export type DriverCancellationSheetAction =
  | { readonly type: 'open'; readonly rideId: string; readonly requestId: number }
  | {
    readonly type: 'previewLoaded';
    readonly rideId: string;
    readonly requestId: number;
    readonly preview: CancellationPreviewView;
  }
  | {
    readonly type: 'previewError';
    readonly rideId: string;
    readonly requestId: number;
    readonly message: string;
  }
  | { readonly type: 'selectReason'; readonly reasonCode: string }
  | { readonly type: 'note'; readonly note: string }
  | { readonly type: 'submitStart'; readonly rideId: string }
  | { readonly type: 'submitError'; readonly rideId: string; readonly message: string }
  | { readonly type: 'submitSuccess'; readonly success: DriverCancellationSuccess }
  | { readonly type: 'dismiss' }
  | { readonly type: 'close' }
  | { readonly type: 'clearSuccess' }
  | { readonly type: 'reset' };

function closedState(state: DriverCancellationSheetState): DriverCancellationSheetState {
  return {
    open: false,
    rideId: state.rideId,
    previewRequestId: state.previewRequestId + 1,
    loadingPreview: false,
    unavailableRideId: state.unavailableRideId,
    note: '',
    submitting: false,
  };
}

function selectedStillAvailable(
  preview: CancellationPreviewView | undefined,
  reasonCode: string | undefined,
): string | undefined {
  if (!preview || !reasonCode) return undefined;
  return preview.options.some((option) => option.reasonCode === reasonCode)
    ? reasonCode
    : undefined;
}

/**
 * Pure driver cancellation sheet reducer. Stale preview responses are ignored
 * by ride id + request id, dismiss/close cannot race a submitting confirm, and
 * a non-cancellable/empty preview closes the sheet and hides the entry.
 */
export function driverCancellationSheetReducer(
  state: DriverCancellationSheetState,
  action: DriverCancellationSheetAction,
): DriverCancellationSheetState {
  switch (action.type) {
    case 'open':
      return {
        open: true,
        rideId: action.rideId,
        previewRequestId: action.requestId,
        loadingPreview: true,
        unavailableRideId: state.unavailableRideId === action.rideId
          ? state.unavailableRideId
          : undefined,
        note: '',
        submitting: false,
      };
    case 'previewLoaded': {
      if (
        !state.open
        || state.rideId !== action.rideId
        || state.previewRequestId !== action.requestId
      ) {
        return state;
      }
      const usable = action.preview.cancellable && action.preview.options.length > 0;
      if (!usable) {
        return {
          ...state,
          open: false,
          loadingPreview: false,
          preview: undefined,
          selectedReasonCode: undefined,
          submitError: undefined,
          note: '',
          unavailableRideId: action.rideId,
        };
      }
      return {
        ...state,
        loadingPreview: false,
        preview: action.preview,
        previewError: undefined,
        selectedReasonCode: selectedStillAvailable(action.preview, state.selectedReasonCode),
      };
    }
    case 'previewError':
      if (
        !state.open
        || state.rideId !== action.rideId
        || state.previewRequestId !== action.requestId
      ) {
        return state;
      }
      return {
        ...state,
        loadingPreview: false,
        preview: undefined,
        previewError: action.message,
        selectedReasonCode: undefined,
      };
    case 'selectReason':
      if (!state.open || state.submitting) return state;
      if (!state.preview?.options.some((option) => option.reasonCode === action.reasonCode)) {
        return state;
      }
      return { ...state, selectedReasonCode: action.reasonCode };
    case 'note':
      if (!state.open || state.submitting) return state;
      return { ...state, note: action.note.slice(0, DRIVER_CANCELLATION_NOTE_MAX) };
    case 'submitStart':
      if (
        !state.open
        || state.rideId !== action.rideId
        || state.submitting
        || state.loadingPreview
        || !state.preview?.cancellable
        || !state.selectedReasonCode
        || !state.preview.options.some((option) => option.reasonCode === state.selectedReasonCode)
      ) {
        return state;
      }
      return { ...state, submitting: true, submitError: undefined };
    case 'submitError':
      if (state.rideId !== action.rideId) return state;
      return { ...state, submitting: false, submitError: action.message };
    case 'submitSuccess':
      return {
        open: false,
        rideId: action.success.rideId,
        previewRequestId: state.previewRequestId + 1,
        loadingPreview: false,
        note: '',
        submitting: false,
        success: action.success,
      };
    case 'dismiss':
      if (state.submitting) return state;
      return closedState(state);
    case 'close':
      return closedState(state);
    case 'clearSuccess':
      return state.success ? { ...state, success: undefined } : state;
    case 'reset':
      return initialDriverCancellationSheetState;
  }
}

export interface DriverCancellationDeps {
  readonly cancelRide: (
    id: string,
    body: CancellationRequestBody,
    idempotencyKey: string,
  ) => Promise<unknown>;
  readonly getCurrentRide: () => Promise<unknown>;
}

export interface DriverCancellationAttempt {
  readonly rideId: string;
  readonly reasonCode: string;
  readonly note?: string;
  readonly isCurrent: () => boolean;
  readonly idempotencyKey?: string;
}

export type DriverCancellationOutcome =
  | { readonly kind: 'ignored' }
  | {
    readonly kind: 'cancelled';
    readonly ride?: RideSnapshot;
    readonly cancellation?: DriverCancellationSnapshot;
    readonly message?: string;
  }
  | { readonly kind: 'terminal'; readonly ride: RideSnapshot | null; readonly message?: string }
  | { readonly kind: 'active'; readonly ride?: RideSnapshot; readonly message: string }
  | { readonly kind: 'error'; readonly message: string; readonly ambiguous?: boolean };

/**
 * 409/not-cancellable, invalid transition, network/timeout (status 0), or a 5xx
 * may have happened after the server committed the cancellation, so reconcile
 * instead of resubmitting.
 */
export function isCancellationAmbiguity(error: unknown): boolean {
  const failure = toApiFailure(error);
  if (failure.status === 0) return true;
  if (failure.status === 400 || failure.status === 409) return true;
  return failure.status >= 500;
}

async function reconcileCurrentRide(
  deps: DriverCancellationDeps,
  rideId: string,
  isCurrent: () => boolean,
  message?: string,
): Promise<DriverCancellationOutcome> {
  try {
    const raw = await deps.getCurrentRide();
    if (!isCurrent()) return { kind: 'ignored' };
    const ride = parseRideResponse(raw);
    if (!ride) {
      return { kind: 'terminal', ride: null, ...(message ? { message } : {}) };
    }
    if (ride.status === 'cancelled' || ride.status === 'no_driver_available') {
      if (ride.id !== rideId) {
        return { kind: 'terminal', ride, ...(message ? { message } : {}) };
      }
      const cancellation = parseDriverCancellationRide(raw);
      return {
        kind: 'cancelled',
        ride,
        ...(cancellation !== undefined ? { cancellation } : {}),
        ...(message ? { message } : {}),
      };
    }
    if (ride.status === 'accepted' || ride.status === 'driver_arrived') {
      if (ride.id !== rideId) {
        return { kind: 'terminal', ride, ...(message ? { message } : {}) };
      }
      return {
        kind: 'active',
        ride,
        message: message ?? 'Ride state changed. Review the updated trip before trying again.',
      };
    }
    return { kind: 'terminal', ride, ...(message ? { message } : {}) };
  } catch {
    if (!isCurrent()) return { kind: 'ignored' };
    return {
      kind: 'error',
      message: message ?? 'The service is unavailable. Please try again.',
      ambiguous: true,
    };
  }
}

/**
 * Submit one explicit driver cancellation. Exactly one POST is attempted per
 * call with one fresh Idempotency-Key; ambiguous failures reconcile through
 * GET /driver/rides/current without resubmitting. Stale attempts are ignored.
 */
export async function submitDriverCancellation(
  deps: DriverCancellationDeps,
  attempt: DriverCancellationAttempt,
): Promise<DriverCancellationOutcome> {
  if (!attempt.isCurrent()) return { kind: 'ignored' };
  const idempotencyKey = attempt.idempotencyKey ?? newDriverCancellationKey();
  const body = driverCancellationSubmitBody(attempt.reasonCode, attempt.note);
  try {
    const response = await deps.cancelRide(attempt.rideId, body, idempotencyKey);
    if (!attempt.isCurrent()) return { kind: 'ignored' };
    const ride = parseRideResponse(response);
    if (ride && ride.id === attempt.rideId && ride.status === 'cancelled') {
      const cancellation = parseDriverCancellationRide(response);
      return {
        kind: 'cancelled',
        ride,
        ...(cancellation !== undefined ? { cancellation } : {}),
      };
    }
    if (!ride || ride.id !== attempt.rideId || ride.status === 'unknown') {
      return reconcileCurrentRide(deps, attempt.rideId, attempt.isCurrent);
    }
    if (ride.status === 'accepted' || ride.status === 'driver_arrived') {
      return reconcileCurrentRide(deps, attempt.rideId, attempt.isCurrent);
    }
    return { kind: 'terminal', ride };
  } catch (cause) {
    if (!attempt.isCurrent()) return { kind: 'ignored' };
    const message = publicMessage(cause);
    if (!isCancellationAmbiguity(cause)) {
      return { kind: 'error', message };
    }
    return reconcileCurrentRide(deps, attempt.rideId, attempt.isCurrent, message);
  }
}
