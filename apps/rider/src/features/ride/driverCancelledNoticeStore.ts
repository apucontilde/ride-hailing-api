import type { StorageAdapter } from '@poc/core';

export const DRIVER_CANCELLED_NOTICE_STORAGE_KEY =
  'ridehailing.rider.driver-cancelled-notice.v1';

const MAX_DISMISSED_IDS = 50;

export interface DriverCancelledNoticeAccountRecord {
  readonly pendingRideId?: string;
  readonly dismissedRideIds: readonly string[];
}

interface StoredAccountEntry {
  pendingRideId?: string;
  dismissedRideIds: string[];
}

type StoredMap = Record<string, StoredAccountEntry>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseStoredMap(raw: string | null): StoredMap {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const map: StoredMap = {};
    for (const [accountKey, value] of Object.entries(parsed)) {
      if (!isRecord(value)) continue;
      const pending = clean(value.pendingRideId);
      const dismissed = Array.isArray(value.dismissedRideIds)
        ? [...new Set(value.dismissedRideIds.map(clean).filter((id) => id.length > 0))]
        : [];
      const entry: StoredAccountEntry = { dismissedRideIds: dismissed };
      if (pending.length > 0) entry.pendingRideId = pending;
      map[accountKey] = entry;
    }
    return map;
  } catch {
    return {};
  }
}

export interface DriverCancelledNoticeStore {
  load(accountKey: string): Promise<DriverCancelledNoticeAccountRecord>;
  isDismissed(accountKey: string, rideId: string): Promise<boolean>;
  setPendingRide(accountKey: string, rideId: string): Promise<void>;
  clearPendingRide(accountKey: string, rideId?: string): Promise<void>;
  dismiss(accountKey: string, rideId: string): Promise<void>;
  clearAccount(accountKey: string): Promise<void>;
}

/**
 * Per-account persistence for the driver-cancelled notice: the candidate ride
 * id survives reload until dismissed, and the dismissed marker is scoped to
 * account + ride id and cleared on sign-out.
 */
export function createDriverCancelledNoticeStore(
  storage: StorageAdapter,
  key: string = DRIVER_CANCELLED_NOTICE_STORAGE_KEY,
): DriverCancelledNoticeStore {
  let tail: Promise<void> = Promise.resolve();

  const readMap = async (): Promise<StoredMap> => {
    try {
      return parseStoredMap(await storage.getItem(key));
    } catch {
      return {};
    }
  };

  const writeMap = async (map: StoredMap): Promise<void> => {
    try {
      await storage.setItem(key, JSON.stringify(map));
    } catch {
      // Storage outages must never break the rider flow.
    }
  };

  const mutate = (change: (map: StoredMap) => boolean): Promise<void> => {
    const next = tail.then(async () => {
      const map = await readMap();
      if (!change(map)) return;
      await writeMap(map);
    });
    tail = next.catch(() => undefined);
    return next;
  };

  const entryFor = (map: StoredMap, accountKey: string): StoredAccountEntry => {
    const existing = map[accountKey];
    if (existing) return existing;
    const created: StoredAccountEntry = { dismissedRideIds: [] };
    map[accountKey] = created;
    return created;
  };

  return {
    async load(accountKey) {
      const account = clean(accountKey);
      if (account.length === 0) return { dismissedRideIds: [] };
      const map = await readMap();
      const entry = map[account];
      if (!entry) return { dismissedRideIds: [] };
      return {
        ...(entry.pendingRideId !== undefined ? { pendingRideId: entry.pendingRideId } : {}),
        dismissedRideIds: [...entry.dismissedRideIds],
      };
    },
    async isDismissed(accountKey, rideId) {
      const account = clean(accountKey);
      const ride = clean(rideId);
      if (account.length === 0 || ride.length === 0) return false;
      const map = await readMap();
      return map[account]?.dismissedRideIds.includes(ride) === true;
    },
    setPendingRide(accountKey, rideId) {
      const account = clean(accountKey);
      const ride = clean(rideId);
      if (account.length === 0 || ride.length === 0) return Promise.resolve();
      return mutate((map) => {
        const entry = entryFor(map, account);
        if (entry.dismissedRideIds.includes(ride)) return false;
        if (entry.pendingRideId === ride) return false;
        entry.pendingRideId = ride;
        return true;
      });
    },
    clearPendingRide(accountKey, rideId) {
      const account = clean(accountKey);
      const ride = clean(rideId);
      if (account.length === 0) return Promise.resolve();
      return mutate((map) => {
        const entry = map[account];
        if (!entry || entry.pendingRideId === undefined) return false;
        if (ride.length > 0 && entry.pendingRideId !== ride) return false;
        delete entry.pendingRideId;
        return true;
      });
    },
    dismiss(accountKey, rideId) {
      const account = clean(accountKey);
      const ride = clean(rideId);
      if (account.length === 0 || ride.length === 0) return Promise.resolve();
      return mutate((map) => {
        const entry = entryFor(map, account);
        let changed = false;
        if (!entry.dismissedRideIds.includes(ride)) {
          entry.dismissedRideIds = [
            ...entry.dismissedRideIds.slice(-(MAX_DISMISSED_IDS - 1)),
            ride,
          ];
          changed = true;
        }
        if (entry.pendingRideId === ride) {
          delete entry.pendingRideId;
          changed = true;
        }
        return changed;
      });
    },
    clearAccount(accountKey) {
      const account = clean(accountKey);
      if (account.length === 0) return Promise.resolve();
      return mutate((map) => {
        if (!(account in map)) return false;
        delete map[account];
        return true;
      });
    },
  };
}
