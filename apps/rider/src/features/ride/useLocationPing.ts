import { useEffect, useRef } from 'react';
import { LocationPublishController, LocationStabilizer } from '@poc/core';
import type { ApiPoint } from '../../services/api';
import { currentPosition, ensurePermission, type PositionFix } from '../../services/location';

const PING_INTERVAL_MS = 10_000;
const STABILIZE_RETRY_MS = 1_000;

type Ping = (point: ApiPoint) => Promise<unknown>;

/**
 * Foreground rider location publishing. Matching/on-trip only; permission or a
 * missing fix is best-effort and never blocks the ride flow. The first update
 * waits for a stable fix, then updates are throttled/coalesced like the driver.
 */
export function useLocationPing(active: boolean, ping: Ping): void {
  const pingRef = useRef(ping);
  useEffect(() => {
    pingRef.current = ping;
  }, [ping]);

  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    let nextTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
    let inFlight = false;

    const stabilizer = new LocationStabilizer();
    const controller = new LocationPublishController({
      publish: async (fix) => {
        await pingRef.current({ lat: fix.lat, lng: fix.lng });
      },
      publishBatch: async (fixes) => {
        const latest = fixes[fixes.length - 1];
        if (latest) await pingRef.current({ lat: latest.lat, lng: latest.lng });
      },
    });

    const schedule = (delayMs: number): void => {
      if (cancelled) return;
      nextTimer = globalThis.setTimeout(() => {
        nextTimer = undefined;
        void tick();
      }, delayMs);
    };

    const publish = async (fix: PositionFix): Promise<void> => {
      await controller.publish(fix, { online: true });
    };

    const tick = async (): Promise<void> => {
      if (cancelled || inFlight) return;
      inFlight = true;
      let gotFix = false;
      try {
        const fix = await currentPosition();
        if (!fix || cancelled) return;
        gotFix = true;
        if (stabilizer.isStable()) {
          await publish(fix);
          return;
        }
        const settled = stabilizer.add(fix, Date.now());
        if (settled) await publish(settled);
      } catch {
        // Best-effort telemetry; retry on the next tick.
      } finally {
        inFlight = false;
        if (!cancelled) {
          // Retry quickly only while a real fix is being stabilized; a missing
          // fix/permission stays on the normal slow cadence instead of 1 Hz.
          schedule(stabilizer.isStable() || !gotFix ? PING_INTERVAL_MS : STABILIZE_RETRY_MS);
        }
      }
    };

    void (async () => {
      const granted = await ensurePermission();
      if (!granted || cancelled) return;
      await tick();
    })();

    return () => {
      cancelled = true;
      if (nextTimer !== undefined) globalThis.clearTimeout(nextTimer);
      controller.reset();
    };
  }, [active]);
}
