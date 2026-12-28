import type { PositionFix } from './model';

/** API contract: at most one location publish every 5 seconds while online. */
export const LOCATION_PUBLISH_MIN_INTERVAL_MS = 5_000;

/** Bounded retry buffer for failed publishes; flushed as one batch on recovery. */
export const MAX_PENDING_LOCATION_FIXES = 20;

export interface LocationPublishState {
  readonly lastFix?: PositionFix;
  readonly pending: readonly PositionFix[];
  readonly lastAttemptAtMs?: number;
  readonly inFlight: boolean;
}

export interface PublishRequestOptions {
  readonly force?: boolean;
  readonly online?: boolean;
}

export type PublishSkipReason = 'offline' | 'no-fix' | 'throttled' | 'in-flight';

export type PublishRequest =
  | {
      readonly kind: 'skip';
      readonly state: LocationPublishState;
      readonly reason: PublishSkipReason;
    }
  | {
      readonly kind: 'send';
      readonly state: LocationPublishState;
      readonly fixes: readonly PositionFix[];
      readonly batch: boolean;
    };

export function isPublishableFix(fix: PositionFix | null | undefined): fix is PositionFix {
  if (!fix) return false;
  if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lng)) return false;
  if (Math.abs(fix.lat) > 90 || Math.abs(fix.lng) > 180) return false;
  if (fix.heading !== undefined && !Number.isFinite(fix.heading)) return false;
  if (fix.speed !== undefined && !Number.isFinite(fix.speed)) return false;
  return true;
}

export function normalizeFix(fix: PositionFix): PositionFix {
  return {
    lat: fix.lat,
    lng: fix.lng,
    ...(fix.heading === undefined ? {} : { heading: fix.heading }),
    ...(fix.speed === undefined ? {} : { speed: fix.speed }),
  };
}

function sameFix(left: PositionFix | undefined, right: PositionFix | undefined): boolean {
  if (!left || !right) return false;
  return left.lat === right.lat
    && left.lng === right.lng
    && left.heading === right.heading
    && left.speed === right.speed;
}

function boundedPending(fixes: readonly PositionFix[]): PositionFix[] {
  const result: PositionFix[] = [];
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
export function recordFix(state: LocationPublishState, fix: PositionFix): LocationPublishState {
  if (!isPublishableFix(fix)) return state;
  return { ...state, lastFix: normalizeFix(fix) };
}

/**
 * Decide whether a publish should happen now. Pending fixes from a prior failed
 * attempt are sent together with the newest fix so recovery is one batch call.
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
  submittedFixes: readonly PositionFix[],
): LocationPublishState {
  void submittedFixes;
  return { ...state, inFlight: false, pending: [] };
}

export function completePublishFailure(
  state: LocationPublishState,
  attemptedFixes: readonly PositionFix[],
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

  lastFix(): PositionFix | undefined {
    return this.state.lastFix;
  }

  /** Clears pending work and ignores any in-flight result after going offline. */
  reset(): void {
    this.epoch += 1;
    this.state = initialPublishState();
  }

  record(fix: PositionFix): void {
    if (!isPublishableFix(fix)) return;
    this.state = recordFix(this.state, fix);
  }

  async publish(fix: PositionFix, options: PublishRequestOptions = {}): Promise<boolean> {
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
  publish(fix: PositionFix): Promise<void>;
  publishBatch(fixes: readonly PositionFix[]): Promise<void>;
}
