/** Locked rotation cadence for the login map value chips. */
export const MAP_VALUE_CHIPS_INTERVAL_MS = 4000;

export interface ChipRotationConditions {
  readonly count: number;
  readonly animate: boolean;
  readonly reducedMotion: boolean;
  readonly active: boolean;
}

/** Accepts only a positive finite interval; anything else uses the locked default. */
export function resolveChipInterval(intervalMs: number | undefined): number {
  if (typeof intervalMs !== 'number' || !Number.isFinite(intervalMs) || intervalMs <= 0) {
    return MAP_VALUE_CHIPS_INTERVAL_MS;
  }
  return intervalMs;
}

/** Static/empty/single-item/reduced-motion/backgrounded states never rotate. */
export function shouldRotateChips({
  count,
  animate,
  reducedMotion,
  active,
}: ChipRotationConditions): boolean {
  return animate && !reducedMotion && active && count > 1;
}

export function nextChipIndex(index: number, count: number): number {
  if (!Number.isFinite(count) || count <= 1) return 0;
  const total = Math.trunc(count);
  const current = Number.isFinite(index) ? Math.trunc(index) : 0;
  const normalized = ((current % total) + total) % total;
  return (normalized + 1) % total;
}

/** Parses a duration token such as `240ms` into milliseconds. */
export function motionDurationMs(token: string | undefined): number {
  const parsed = typeof token === 'string' ? Number.parseFloat(token) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

export interface ChipTimerApi {
  readonly setInterval: (
    handler: () => void,
    timeout: number,
  ) => ReturnType<typeof setInterval>;
  readonly clearInterval: (handle: ReturnType<typeof setInterval>) => void;
}

export interface ChipRotationScheduler {
  readonly start: () => void;
  readonly stop: () => void;
  readonly isRunning: () => boolean;
}

/**
 * Owns the interval handle so rotation can pause/resume and always clear its
 * timer on cleanup. `start` is idempotent and `stop` releases the timer.
 */
export function createChipRotationScheduler(
  intervalMs: number,
  onTick: () => void,
  timers: ChipTimerApi = {
    setInterval: (handler, timeout) => globalThis.setInterval(handler, timeout),
    clearInterval: (handle) => globalThis.clearInterval(handle),
  },
): ChipRotationScheduler {
  let handle: ReturnType<typeof setInterval> | undefined;
  return {
    start: () => {
      if (handle !== undefined) return;
      handle = timers.setInterval(onTick, resolveChipInterval(intervalMs));
    },
    stop: () => {
      if (handle === undefined) return;
      timers.clearInterval(handle);
      handle = undefined;
    },
    isRunning: () => handle !== undefined,
  };
}
