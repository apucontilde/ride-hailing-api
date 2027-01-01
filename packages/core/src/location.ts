/** Pure location stabilization + throttled publishing shared by rider and driver. */

export interface LocationFix {
  readonly lat: number;
  readonly lng: number;
  readonly accuracy?: number;
  readonly heading?: number;
  readonly speed?: number;
  readonly timestamp?: number;
}

/** API contract: at most one location publish every 5 seconds while online. */
export const LOCATION_PUBLISH_MIN_INTERVAL_MS = 5_000;

/** Bounded retry buffer for failed publishes; flushed as one batch on recovery. */
export const MAX_PENDING_LOCATION_FIXES = 20;

/** Skip near-stationary fixes until the heartbeat is due. */
export const LOCATION_MIN_MOVE_METERS = 10;

/** Keep an online stationary driver within the server's 60 s liveness window (repository.DriverLivenessWindow). */
export const LOCATION_HEARTBEAT_MS = 15_000;

/** Initial-session stabilization thresholds. */
export const LOCATION_MAX_ACCURACY_METERS = 30;
export const LOCATION_STABILITY_RADIUS_METERS = 20;
export const LOCATION_STABILIZE_TIMEOUT_MS = 4_000;

const EARTH_RADIUS_METERS = 6_371_000;

export function distanceMeters(left: LocationFix, right: LocationFix): number {
  const toRad = (degrees: number): number => (degrees * Math.PI) / 180;
  const dLat = toRad(right.lat - left.lat);
  const dLng = toRad(right.lng - left.lng);
  const lat1 = toRad(left.lat);
  const lat2 = toRad(right.lat);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface LocationPublishState {
  readonly lastFix?: LocationFix;
  readonly pending: readonly LocationFix[];
  readonly lastAttemptAtMs?: number;
  readonly inFlight: boolean;
  readonly lastPublishedAtMs?: number;
  readonly lastPublishedFix?: LocationFix;
}

export interface PublishRequestOptions {
  readonly force?: boolean;
  readonly online?: boolean;
}

export type PublishSkipReason = 'offline' | 'no-fix' | 'throttled' | 'in-flight' | 'stationary';

export type PublishRequest =
  | {
      readonly kind: 'skip';
      readonly state: LocationPublishState;
      readonly reason: PublishSkipReason;
    }
  | {
      readonly kind: 'send';
      readonly state: LocationPublishState;
      readonly fixes: readonly LocationFix[];
      readonly batch: boolean;
    };

export function isPublishableFix(fix: LocationFix | null | undefined): fix is LocationFix {
  if (!fix) return false;
  if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lng)) return false;
  if (Math.abs(fix.lat) > 90 || Math.abs(fix.lng) > 180) return false;
  if (fix.heading !== undefined && !Number.isFinite(fix.heading)) return false;
  if (fix.speed !== undefined && !Number.isFinite(fix.speed)) return false;
  if (fix.accuracy !== undefined && (!Number.isFinite(fix.accuracy) || fix.accuracy < 0)) return false;
  if (fix.timestamp !== undefined && !Number.isFinite(fix.timestamp)) return false;
  return true;
}

export function normalizeFix(fix: LocationFix): LocationFix {
  return {
    lat: fix.lat,
    lng: fix.lng,
    ...(fix.accuracy === undefined ? {} : { accuracy: fix.accuracy }),
    ...(fix.heading === undefined ? {} : { heading: fix.heading }),
    ...(fix.speed === undefined ? {} : { speed: fix.speed }),
    ...(fix.timestamp === undefined ? {} : { timestamp: fix.timestamp }),
  };
}

function sameFix(left: LocationFix | undefined, right: LocationFix | undefined): boolean {
  if (!left || !right) return false;
  return left.lat === right.lat
    && left.lng === right.lng
    && left.accuracy === right.accuracy
    && left.heading === right.heading
    && left.speed === right.speed;
}

function boundedPending(fixes: readonly LocationFix[]): LocationFix[] {
  const result: LocationFix[] = [];
  for (const fix of fixes) {
    if (!isPublishableFix(fix)) continue;
    const normalized = normalizeFix(fix);
    if (!sameFix(result[result.length - 1], normalized)) result.push(normalized);
  }
  return result.slice(-MAX_PENDING_LOCATION_FIXES);
}

export function initialPublishState(): LocationPublishState {
  return { pending: [], inFlight: false };
}

/** Record the newest fix for UI/resume use without altering the throttle clock. */
export function recordFix(state: LocationPublishState, fix: LocationFix): LocationPublishState {
  if (!isPublishableFix(fix)) return state;
  return { ...state, lastFix: normalizeFix(fix) };
}

/**
 * Decide whether a publish should happen now. Pending fixes from a prior failed
 * attempt are sent together with the newest fix so recovery is one batch call.
 * Near-stationary fixes are skipped until the heartbeat is due; `force` bypasses
 * both the throttle clock and the movement/heartbeat gate.
 */
export function requestPublish(
  state: LocationPublishState,
  nowMs: number,
  options: PublishRequestOptions = {},
): PublishRequest {
  if (options.online === false) return { kind: 'skip', state, reason: 'offline' };
  if (state.inFlight) return { kind: 'skip', state, reason: 'in-flight' };

  const pending = boundedPending(state.pending);
  const latest = isPublishableFix(state.lastFix) ? normalizeFix(state.lastFix) : undefined;
  if (!latest && pending.length === 0) return { kind: 'skip', state, reason: 'no-fix' };

  const lastAttempt = state.lastAttemptAtMs;
  if (
    options.force !== true
    && lastAttempt !== undefined
    && Number.isFinite(nowMs)
    && nowMs - lastAttempt < LOCATION_PUBLISH_MIN_INTERVAL_MS
  ) {
    return { kind: 'skip', state, reason: 'throttled' };
  }

  if (
    options.force !== true
    && pending.length === 0
    && latest
    && state.lastPublishedFix
    && state.lastPublishedAtMs !== undefined
    && Number.isFinite(nowMs)
  ) {
    const moved = distanceMeters(state.lastPublishedFix, latest);
    const heartbeatDue = nowMs - state.lastPublishedAtMs >= LOCATION_HEARTBEAT_MS;
    if (moved < LOCATION_MIN_MOVE_METERS && !heartbeatDue) {
      return { kind: 'skip', state, reason: 'stationary' };
    }
  }

  const fixes = [...pending];
  if (latest && !sameFix(fixes[fixes.length - 1], latest)) fixes.push(latest);
  if (fixes.length === 0) return { kind: 'skip', state, reason: 'no-fix' };

  return {
    kind: 'send',
    state: { ...state, pending, lastAttemptAtMs: nowMs, inFlight: true },
    fixes,
    batch: fixes.length > 1,
  };
}

export function completePublishSuccess(
  state: LocationPublishState,
  submittedFixes: readonly LocationFix[],
): LocationPublishState {
  const published = submittedFixes.length > 0 ? submittedFixes[submittedFixes.length - 1] : state.lastFix;
  return {
    ...state,
    inFlight: false,
    pending: [],
    ...(published && isPublishableFix(published) ? { lastPublishedFix: normalizeFix(published) } : {}),
    ...(state.lastAttemptAtMs === undefined ? {} : { lastPublishedAtMs: state.lastAttemptAtMs }),
  };
}

export function completePublishFailure(
  state: LocationPublishState,
  attemptedFixes: readonly LocationFix[],
): LocationPublishState {
  return {
    ...state,
    inFlight: false,
    pending: boundedPending(attemptedFixes.length > 0 ? attemptedFixes : state.pending),
  };
}

export class LocationPublishController {
  private state: LocationPublishState = initialPublishState();
  private epoch = 0;
  private readonly now: () => number;

  constructor(
    private readonly transport: LocationPublishTransport,
    options: { readonly now?: () => number } = {},
  ) {
    this.now = options.now ?? Date.now;
  }

  current(): LocationPublishState {
    return this.state;
  }

  lastFix(): LocationFix | undefined {
    return this.state.lastFix;
  }

  /** Clears pending work and ignores any in-flight result after going offline. */
  reset(): void {
    this.epoch += 1;
    this.state = initialPublishState();
  }

  record(fix: LocationFix): void {
    if (!isPublishableFix(fix)) return;
    this.state = recordFix(this.state, fix);
  }

  async publish(fix: LocationFix, options: PublishRequestOptions = {}): Promise<boolean> {
    if (!isPublishableFix(fix) || options.online === false) return false;
    this.state = recordFix(this.state, fix);
    return this.flush(options);
  }

  async republish(options: PublishRequestOptions = {}): Promise<boolean> {
    return this.flush({ ...options, force: true });
  }

  private async flush(options: PublishRequestOptions): Promise<boolean> {
    const epoch = this.epoch;
    const request = requestPublish(this.state, this.now(), options);
    if (request.kind === 'skip') {
      this.state = request.state;
      return false;
    }
    this.state = request.state;
    try {
      if (request.batch) {
        await this.transport.publishBatch(request.fixes);
      } else {
        const fix = request.fixes[0];
        if (!fix) {
          if (epoch === this.epoch) this.state = completePublishFailure(this.state, request.fixes);
          return false;
        }
        await this.transport.publish(fix);
      }
      if (epoch !== this.epoch) return false;
      this.state = completePublishSuccess(this.state, request.fixes);
      return true;
    } catch {
      if (epoch !== this.epoch) return false;
      this.state = completePublishFailure(this.state, request.fixes);
      return false;
    }
  }
}

export interface LocationPublishTransport {
  publish(fix: LocationFix): Promise<void>;
  publishBatch(fixes: readonly LocationFix[]): Promise<void>;
}

export interface LocationStabilizerOptions {
  readonly maxAccuracyM?: number;
  readonly stabilityRadiusM?: number;
  readonly timeoutMs?: number;
}

/**
 * Emits one stable initial fix: a good-accuracy fix agreed by the next close
 * fix, or the best available fix once the stabilization window times out.
 * After emitting once it stays quiet until reset().
 */
export class LocationStabilizer {
  private readonly maxAccuracyM: number;
  private readonly stabilityRadiusM: number;
  private readonly timeoutMs: number;
  private windowStartMs?: number;
  private lastGood?: LocationFix;
  private best?: LocationFix;
  private stable = false;

  constructor(options: LocationStabilizerOptions = {}) {
    this.maxAccuracyM = options.maxAccuracyM ?? LOCATION_MAX_ACCURACY_METERS;
    this.stabilityRadiusM = options.stabilityRadiusM ?? LOCATION_STABILITY_RADIUS_METERS;
    this.timeoutMs = options.timeoutMs ?? LOCATION_STABILIZE_TIMEOUT_MS;
  }

  reset(): void {
    this.windowStartMs = undefined;
    this.lastGood = undefined;
    this.best = undefined;
    this.stable = false;
  }

  isStable(): boolean {
    return this.stable;
  }

  add(fix: LocationFix, nowMs: number): LocationFix | undefined {
    if (this.stable) return undefined;
    if (!isPublishableFix(fix)) return undefined;
    const normalized = normalizeFix(fix);
    if (this.windowStartMs === undefined) this.windowStartMs = nowMs;
    this.best = chooseBetterFix(this.best, normalized);

    const good = normalized.accuracy === undefined || normalized.accuracy <= this.maxAccuracyM;
    if (good) {
      if (this.lastGood && distanceMeters(this.lastGood, normalized) <= this.stabilityRadiusM) {
        return this.emit(normalized);
      }
      this.lastGood = normalized;
    }
    return this.maybeTimeout(nowMs);
  }

  /** Call when the stabilization timer fires; returns the best fix after the window. */
  flush(nowMs: number): LocationFix | undefined {
    if (this.stable || this.windowStartMs === undefined) return undefined;
    if (nowMs - this.windowStartMs < this.timeoutMs) return undefined;
    return this.maybeTimeout(nowMs);
  }

  private maybeTimeout(nowMs: number): LocationFix | undefined {
    if (this.stable || this.windowStartMs === undefined) return undefined;
    if (!Number.isFinite(nowMs) || nowMs - this.windowStartMs < this.timeoutMs) return undefined;
    const candidate = this.best ?? this.lastGood;
    if (!candidate) return undefined;
    return this.emit(candidate);
  }

  private emit(fix: LocationFix): LocationFix {
    this.stable = true;
    return fix;
  }
}

function chooseBetterFix(
  current: LocationFix | undefined,
  candidate: LocationFix,
): LocationFix {
  if (!current) return candidate;
  const currentAccuracy = current.accuracy ?? Number.POSITIVE_INFINITY;
  const candidateAccuracy = candidate.accuracy ?? Number.POSITIVE_INFINITY;
  return candidateAccuracy <= currentAccuracy ? candidate : current;
}
