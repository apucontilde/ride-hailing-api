import type { ApiPoint } from '../../services/api';

export const NEARBY_DRIVERS_REFRESH_SECONDS = 10;

export interface NearbyDriversState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly count: number | undefined;
  readonly error: string | undefined;
  readonly refreshInSeconds: number;
}

/**
 * The generated schema leaves `drivers` unknown. Normalize it defensively at
 * the app edge: a missing/malformed payload is unknown, never a zero count.
 */
export function normalizeNearbyDriverCount(raw: unknown): number | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.filter((entry) => typeof entry === 'object' && entry !== null).length;
}

/** Zero-padded lowercase seconds (`10s` … `00s`), clamped defensively. */
export function formatNearbyDriversTimer(seconds: number): string {
  if (!Number.isFinite(seconds)) return '00s';
  const clamped = Math.min(
    NEARBY_DRIVERS_REFRESH_SECONDS,
    Math.max(0, Math.floor(seconds)),
  );
  return `${String(clamped).padStart(2, '0')}s`;
}

export interface NearbyDriversControllerOptions {
  readonly now: () => number;
  readonly setTimeout: (handler: () => void, delayMs: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
  readonly fetch: (pickup: ApiPoint) => Promise<number | undefined>;
  readonly onState: (state: NearbyDriversState) => void;
  readonly errorMessage?: (cause: unknown) => string;
}

export interface NearbyDriversController {
  readonly getState: () => NearbyDriversState;
  readonly setPickup: (pickup: ApiPoint | null) => void;
  readonly retry: () => void;
  readonly stop: () => void;
}

const IDLE_STATE: NearbyDriversState = {
  status: 'idle',
  count: undefined,
  error: undefined,
  refreshInSeconds: 0,
};

function pickupKey(pickup: ApiPoint): string {
  return `${pickup.lat},${pickup.lng}`;
}

function defaultErrorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim().length > 0) return cause.message;
  return 'Nearby drivers unavailable';
}

/**
 * Pure injectable nearby-drivers refresh/timer controller.
 *
 * The countdown is deadline-based (no drift-prone decrement interval). Every
 * fetch start—automatic tick, manual retry or pickup change—bumps a request
 * generation and resets the visible countdown to 10s; older late responses are
 * ignored instead of being single-flighted.
 */
export function createNearbyDriversController(
  options: NearbyDriversControllerOptions,
): NearbyDriversController {
  let state: NearbyDriversState = IDLE_STATE;
  let activePickup: ApiPoint | null = null;
  let activeKey: string | null = null;
  let deadline: number | null = null;
  let timer: unknown;
  let hasTimer = false;
  let generation = 0;

  const emit = (next: NearbyDriversState): void => {
    state = next;
    options.onState(next);
  };

  const clearTimer = (): void => {
    if (!hasTimer) return;
    hasTimer = false;
    options.clearTimeout(timer);
    timer = undefined;
  };

  const scheduleTick = (): void => {
    clearTimer();
    if (activePickup === null || deadline === null) return;
    const remaining = deadline - options.now();
    if (remaining <= 0) {
      timer = options.setTimeout(onTimer, 0);
      hasTimer = true;
      return;
    }
    const display = Math.min(
      NEARBY_DRIVERS_REFRESH_SECONDS,
      Math.max(1, Math.ceil(remaining / 1000)),
    );
    const nextDelay = Math.max(0, remaining - (display - 1) * 1000);
    timer = options.setTimeout(onTimer, nextDelay);
    hasTimer = true;
  };

  const startFetch = (): void => {
    if (activePickup === null) return;
    const pickup = activePickup;
    const requestGeneration = generation + 1;
    generation = requestGeneration;
    deadline = options.now() + NEARBY_DRIVERS_REFRESH_SECONDS * 1000;
    emit({
      status: 'loading',
      count: undefined,
      error: undefined,
      refreshInSeconds: NEARBY_DRIVERS_REFRESH_SECONDS,
    });
    scheduleTick();
    let pending: Promise<number | undefined>;
    try {
      pending = Promise.resolve(options.fetch(pickup));
    } catch (cause) {
      pending = Promise.reject(cause);
    }
    pending
      .then((count) => {
        if (requestGeneration !== generation || activePickup === null) return;
        if (count === undefined) {
          emit({
            status: 'error',
            count: undefined,
            error: 'Nearby drivers unavailable',
            refreshInSeconds: state.refreshInSeconds,
          });
          return;
        }
        emit({
          status: 'ready',
          count,
          error: undefined,
          refreshInSeconds: state.refreshInSeconds,
        });
      })
      .catch((cause: unknown) => {
        if (requestGeneration !== generation || activePickup === null) return;
        emit({
          status: 'error',
          count: undefined,
          error: options.errorMessage ? options.errorMessage(cause) : defaultErrorMessage(cause),
          refreshInSeconds: state.refreshInSeconds,
        });
      });
  };

  function onTimer(): void {
    hasTimer = false;
    timer = undefined;
    if (activePickup === null || deadline === null) return;
    const remaining = deadline - options.now();
    if (remaining <= 0) {
      emit({ ...state, refreshInSeconds: 0 });
      startFetch();
      return;
    }
    const display = Math.min(
      NEARBY_DRIVERS_REFRESH_SECONDS,
      Math.max(1, Math.ceil(remaining / 1000)),
    );
    if (display !== state.refreshInSeconds) {
      emit({ ...state, refreshInSeconds: display });
    }
    scheduleTick();
  }

  const deactivate = (): void => {
    generation += 1;
    activePickup = null;
    activeKey = null;
    deadline = null;
    clearTimer();
  };

  return {
    getState: () => state,
    setPickup(pickup: ApiPoint | null): void {
      if (pickup === null) {
        if (activePickup === null && state.status === 'idle') return;
        deactivate();
        emit(IDLE_STATE);
        return;
      }
      const key = pickupKey(pickup);
      if (activePickup !== null && activeKey === key) return;
      activePickup = { lat: pickup.lat, lng: pickup.lng };
      activeKey = key;
      startFetch();
    },
    retry(): void {
      if (activePickup === null) return;
      startFetch();
    },
    stop(): void {
      if (activePickup === null && state.status === 'idle') {
        clearTimer();
        return;
      }
      deactivate();
      emit(IDLE_STATE);
    },
  };
}
