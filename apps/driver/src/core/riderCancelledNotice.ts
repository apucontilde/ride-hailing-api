import type { StorageAdapter } from '@poc/core';
import { parseDriverCancellationRide } from './cancellation';
import { asRecord, rideUpdateSource } from './model';

/**
 * Driver-facing rider-cancelled notice state, parsing, guards and per-account
 * persistence. The notice exposes only the actor and the server catalog reason
 * label; rider notes, payment details and fee/charge fields are never copied.
 */
export const RIDER_CANCELLED_NOTICE_TEXT = 'Rider cancelled the ride';
/** Recent-cancellation recovery window for a persisted notice. */
export const RIDER_CANCELLED_NOTICE_TTL_MS = 30 * 60 * 1000;
export const RIDER_CANCELLED_NOTICE_STORAGE_KEY = 'ridehailing.driver.riderCancelledNotice.v1';
export const RIDER_CANCELLED_DISMISSED_STORAGE_KEY = 'ridehailing.driver.riderCancelledDismissed.v1';

const MAX_DISMISSED_RIDES_PER_ACCOUNT = 100;

export interface RiderCancelledNotice {
  readonly rideId: string;
  readonly reasonLabel?: string;
  readonly createdAtMs: number;
}

function textField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function actorIsRider(value: unknown): boolean {
  return textField(value)?.toLowerCase() === 'rider';
}

/**
 * Build a rider-cancelled notice from a `ride.updated` frame. Frames for other
 * terminal statuses (`no_driver_available`) or non-rider actors are ignored.
 */
export function riderCancelledNoticeFromMessage(
  rideId: string,
  message: unknown,
  nowMs: number,
): RiderCancelledNotice | undefined {
  const source = rideUpdateSource(message);
  const record = asRecord(source);
  if (!record) return undefined;
  const status = textField(record.status);
  if (status !== undefined && status !== 'cancelled') return undefined;
  const snapshot = parseDriverCancellationRide({ ride: record });
  if (!actorIsRider(snapshot?.cancelledBy)) return undefined;
  const reasonLabel = snapshot?.reasonLabel;
  return {
    rideId,
    ...(reasonLabel === undefined ? {} : { reasonLabel }),
    createdAtMs: nowMs,
  };
}

/**
 * Build a rider-cancelled notice from an authoritative driver ride read
 * (`GET /driver/rides/:id`). Requires `status: cancelled` and `cancelled_by:
 * rider`; only the catalog reason label is retained.
 */
export function riderCancelledNoticeFromAuthoritativeRide(
  rideId: string,
  value: unknown,
  nowMs: number,
): RiderCancelledNotice | undefined {
  const root = asRecord(value);
  const ride = asRecord(root?.ride) ?? root;
  if (!ride) return undefined;
  if (textField(ride.id) !== undefined && textField(ride.id) !== rideId) return undefined;
  if (textField(ride.status) !== 'cancelled') return undefined;
  const snapshot = parseDriverCancellationRide(value);
  if (!actorIsRider(snapshot?.cancelledBy)) return undefined;
  const reasonLabel = snapshot?.reasonLabel;
  return {
    rideId,
    ...(reasonLabel === undefined ? {} : { reasonLabel }),
    createdAtMs: nowMs,
  };
}

/**
 * Merge a newer authoritative/fetched detail into the current notice for the
 * same ride: keep the original creation time (so the recovery TTL never
 * resets), keep a known reason label when the update omits it, and adopt a
 * server-provided reason label when present.
 */
export function mergeRiderCancelledNotice(
  current: RiderCancelledNotice | null,
  incoming: RiderCancelledNotice,
): RiderCancelledNotice {
  if (!current || current.rideId !== incoming.rideId) return incoming;
  const reasonLabel = incoming.reasonLabel ?? current.reasonLabel;
  return {
    rideId: incoming.rideId,
    createdAtMs: Math.min(current.createdAtMs, incoming.createdAtMs),
    ...(reasonLabel === undefined ? {} : { reasonLabel }),
  };
}

/** True only while the notice is within its recent-cancellation recovery window. */
export function isRiderCancelledNoticeFresh(
  notice: RiderCancelledNotice,
  nowMs: number,
  ttlMs: number = RIDER_CANCELLED_NOTICE_TTL_MS,
): boolean {
  if (!Number.isFinite(notice.createdAtMs) || !Number.isFinite(nowMs)) return false;
  const age = nowMs - notice.createdAtMs;
  return age >= 0 && age <= ttlMs;
}

/**
 * A late detail fetch applies only when it is still the most recent request and
 * the active notice still belongs to the same ride.
 */
export function riderCancelledFetchStillCurrent(
  activeRequestId: number,
  activeNoticeRideId: string | undefined,
  request: { readonly requestId: number; readonly rideId: string },
): boolean {
  return activeRequestId === request.requestId && activeNoticeRideId === request.rideId;
}

export interface PersistedRiderCancelledNotice {
  readonly accountKey: string;
  readonly notice: RiderCancelledNotice;
}

export function parsePersistedRiderCancelledNotice(
  raw: string | null,
): PersistedRiderCancelledNotice | undefined {
  if (!raw) return undefined;
  try {
    const root = asRecord(JSON.parse(raw) as unknown);
    const accountKey = textField(root?.accountKey);
    const noticeRecord = asRecord(root?.notice);
    const rideId = textField(noticeRecord?.rideId);
    const createdAtMs = noticeRecord?.createdAtMs;
    if (
      !accountKey
      || !rideId
      || typeof createdAtMs !== 'number'
      || !Number.isFinite(createdAtMs)
    ) {
      return undefined;
    }
    const reasonLabel = textField(noticeRecord?.reasonLabel);
    return {
      accountKey,
      notice: {
        rideId,
        createdAtMs,
        ...(reasonLabel === undefined ? {} : { reasonLabel }),
      },
    };
  } catch {
    return undefined;
  }
}

export async function loadPendingRiderCancelledNotice(
  storage: StorageAdapter,
  accountKey: string,
  nowMs: number,
): Promise<RiderCancelledNotice | undefined> {
  try {
    const raw = await storage.getItem(RIDER_CANCELLED_NOTICE_STORAGE_KEY);
    const persisted = parsePersistedRiderCancelledNotice(raw);
    if (!persisted || persisted.accountKey !== accountKey) return undefined;
    if (!isRiderCancelledNoticeFresh(persisted.notice, nowMs)) {
      await storage.removeItem(RIDER_CANCELLED_NOTICE_STORAGE_KEY).catch(() => undefined);
      return undefined;
    }
    return persisted.notice;
  } catch {
    return undefined;
  }
}

export async function savePendingRiderCancelledNotice(
  storage: StorageAdapter,
  accountKey: string,
  notice: RiderCancelledNotice,
): Promise<void> {
  try {
    await storage.setItem(
      RIDER_CANCELLED_NOTICE_STORAGE_KEY,
      JSON.stringify({
        accountKey,
        notice: {
          rideId: notice.rideId,
          createdAtMs: notice.createdAtMs,
          ...(notice.reasonLabel === undefined ? {} : { reasonLabel: notice.reasonLabel }),
        },
      }),
    );
  } catch {
    // Persistence is best-effort; the in-memory notice still works.
  }
}

export async function clearPendingRiderCancelledNotice(storage: StorageAdapter): Promise<void> {
  await storage.removeItem(RIDER_CANCELLED_NOTICE_STORAGE_KEY).catch(() => undefined);
}

interface DismissedEnvelope {
  readonly accounts: Readonly<Record<string, readonly string[]>>;
}

export function parseDismissedRiderCancelledNotices(
  raw: string | null,
): DismissedEnvelope {
  if (!raw) return { accounts: {} };
  try {
    const root = asRecord(JSON.parse(raw) as unknown);
    const accounts = asRecord(root?.accounts);
    if (!accounts) return { accounts: {} };
    const parsed: Record<string, string[]> = {};
    for (const [accountKey, value] of Object.entries(accounts)) {
      if (!Array.isArray(value)) continue;
      const rideIds = value.filter(
        (entry): entry is string => typeof entry === 'string' && entry.length > 0,
      );
      if (rideIds.length > 0) parsed[accountKey] = rideIds;
    }
    return { accounts: parsed };
  } catch {
    return { accounts: {} };
  }
}

export async function loadDismissedRiderCancelledRideIds(
  storage: StorageAdapter,
  accountKey: string,
): Promise<ReadonlySet<string>> {
  try {
    const raw = await storage.getItem(RIDER_CANCELLED_DISMISSED_STORAGE_KEY);
    return new Set(parseDismissedRiderCancelledNotices(raw).accounts[accountKey] ?? []);
  } catch {
    return new Set();
  }
}

export async function isRiderCancelledNoticeDismissed(
  storage: StorageAdapter,
  accountKey: string,
  rideId: string,
): Promise<boolean> {
  const rideIds = await loadDismissedRiderCancelledRideIds(storage, accountKey);
  return rideIds.has(rideId);
}

export async function markRiderCancelledNoticeDismissed(
  storage: StorageAdapter,
  accountKey: string,
  rideId: string,
): Promise<void> {
  try {
    const raw = await storage.getItem(RIDER_CANCELLED_DISMISSED_STORAGE_KEY);
    const envelope = parseDismissedRiderCancelledNotices(raw);
    const rideIds = new Set(envelope.accounts[accountKey] ?? []);
    rideIds.add(rideId);
    const trimmed = Array.from(rideIds).slice(-MAX_DISMISSED_RIDES_PER_ACCOUNT);
    const accounts: Record<string, string[]> = {};
    for (const [key, value] of Object.entries(envelope.accounts)) {
      accounts[key] = [...value];
    }
    accounts[accountKey] = trimmed;
    await storage.setItem(
      RIDER_CANCELLED_DISMISSED_STORAGE_KEY,
      JSON.stringify({ accounts }),
    );
  } catch {
    // Dismissal still applies in memory for this session.
  }
}

/** Sign-out/session-expiry clears both the pending notice and dismissed markers. */
export async function clearRiderCancelledNoticeStorage(storage: StorageAdapter): Promise<void> {
  await Promise.all([
    clearPendingRiderCancelledNotice(storage),
    storage.removeItem(RIDER_CANCELLED_DISMISSED_STORAGE_KEY).catch(() => undefined),
  ]);
}
