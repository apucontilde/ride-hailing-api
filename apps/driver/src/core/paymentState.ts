import type { HistoryRide } from './history';
import type { RidePaymentSnapshot } from './receipt';

function maxVersion(
  current: number | undefined,
  incoming: number | undefined,
): number | undefined {
  if (current === undefined) return incoming;
  if (incoming === undefined) return current;
  return Math.max(current, incoming);
}

function paymentSnapshotsEqual(
  a: RidePaymentSnapshot,
  b: RidePaymentSnapshot,
): boolean {
  return a.status === b.status
    && a.methodType === b.methodType
    && a.failureReason === b.failureReason
    && a.paidAt === b.paidAt
    && a.version === b.version;
}

function normalizePaymentSnapshot(input: {
  readonly status: RidePaymentSnapshot['status'];
  readonly methodType: RidePaymentSnapshot['methodType'];
  readonly failureReason?: string;
  readonly paidAt?: string;
  readonly version?: number;
}): RidePaymentSnapshot {
  return {
    status: input.status,
    methodType: input.methodType,
    ...(input.status === 'failed' && input.failureReason !== undefined
      ? { failureReason: input.failureReason }
      : {}),
    ...(input.paidAt !== undefined ? { paidAt: input.paidAt } : {}),
    ...(input.version !== undefined ? { version: input.version } : {}),
  };
}

/**
 * Monotonic ride payment merge for one ride:
 * - `paid` is terminal/confirmed and never regresses to pending/failed/unknown
 *   from deferred GETs, stale history refreshes or >=/older versions;
 * - an incoming paid snapshot upgrades pending/failed/unknown;
 * - when both snapshots carry versions, a lower incoming version is ignored;
 * - missing method type never erases a known method type, and malformed
 *   unknown status never erases a known status.
 */
export function mergePaymentSnapshots(
  current: RidePaymentSnapshot | null | undefined,
  incoming: RidePaymentSnapshot | null | undefined,
): RidePaymentSnapshot | null | undefined {
  if (!incoming) return current;
  if (!current) return incoming;

  if (current.status === 'paid' && incoming.status === 'paid') {
    const currentVersion = current.version;
    const incomingVersion = incoming.version;
    if (
      currentVersion !== undefined
      && incomingVersion !== undefined
      && incomingVersion < currentVersion
    ) {
      return current;
    }
    const next = normalizePaymentSnapshot({
      status: 'paid',
      methodType: incoming.methodType !== 'unknown' ? incoming.methodType : current.methodType,
      paidAt: incoming.paidAt ?? current.paidAt,
      version: maxVersion(currentVersion, incomingVersion),
    });
    return paymentSnapshotsEqual(current, next) ? current : next;
  }
  // Confirmed payment is monotonic: a stale pending/failed/unknown snapshot
  // never reopens a paid ride.
  if (current.status === 'paid' && incoming.status !== 'paid') {
    return current;
  }
  if (incoming.status === 'paid' && current.status !== 'paid') {
    const next = normalizePaymentSnapshot({
      status: 'paid',
      methodType: incoming.methodType !== 'unknown' ? incoming.methodType : current.methodType,
      paidAt: incoming.paidAt ?? current.paidAt,
      version: maxVersion(current.version, incoming.version),
    });
    return paymentSnapshotsEqual(current, next) ? current : next;
  }

  const currentVersion = current.version;
  const incomingVersion = incoming.version;
  if (
    currentVersion !== undefined
    && incomingVersion !== undefined
    && incomingVersion < currentVersion
  ) {
    return current;
  }
  // A malformed/empty incoming status does not erase a known state.
  if (incoming.status === 'unknown' && current.status !== 'unknown') {
    return current;
  }

  const next = normalizePaymentSnapshot({
    status: incoming.status,
    methodType: incoming.methodType !== 'unknown' ? incoming.methodType : current.methodType,
    failureReason: incoming.status === 'failed'
      ? (incoming.failureReason ?? current.failureReason)
      : undefined,
    paidAt: incoming.paidAt ?? current.paidAt,
    version: maxVersion(currentVersion, incomingVersion),
  });
  return paymentSnapshotsEqual(current, next) ? current : next;
}

export function paymentSnapshotFromHistoryRide(ride: HistoryRide): RidePaymentSnapshot {
  return {
    status: ride.paymentStatus,
    methodType: ride.paymentMethodType,
    ...(ride.paymentFailureReason !== undefined ? { failureReason: ride.paymentFailureReason } : {}),
    ...(ride.paymentPaidAt !== undefined ? { paidAt: ride.paymentPaidAt } : {}),
    ...(ride.version !== undefined ? { version: ride.version } : {}),
  };
}

export function applyPaymentSnapshotToHistoryRide(
  ride: HistoryRide,
  snapshot: RidePaymentSnapshot,
): HistoryRide {
  const { paymentFailureReason: _ignoredFailure, ...rest } = ride;
  const { paymentPaidAt: _ignoredPaidAt, ...restWithoutPaidAt } = rest;
  void _ignoredFailure;
  void _ignoredPaidAt;
  const { version: _ignoredVersion, ...base } = restWithoutPaidAt;
  void _ignoredVersion;
  return {
    ...base,
    paymentStatus: snapshot.status,
    paymentMethodType: snapshot.methodType,
    ...(snapshot.failureReason !== undefined ? { paymentFailureReason: snapshot.failureReason } : {}),
    ...(snapshot.paidAt !== undefined ? { paymentPaidAt: snapshot.paidAt } : {}),
    ...(snapshot.version !== undefined ? { version: snapshot.version } : {}),
  };
}

export function mergeHistoryRidePayment(
  current: HistoryRide | undefined,
  incoming: HistoryRide,
): HistoryRide {
  if (!current || current.id !== incoming.id) return incoming;
  const merged = mergePaymentSnapshots(
    paymentSnapshotFromHistoryRide(current),
    paymentSnapshotFromHistoryRide(incoming),
  );
  if (!merged) return incoming;
  return applyPaymentSnapshotToHistoryRide(incoming, merged);
}

/**
 * Merge refreshed history rows against already-held rows without letting a
 * stale pending refresh overwrite a confirmed paid payment state.
 */
export function mergeHistoryPaymentStates(
  current: readonly HistoryRide[],
  incoming: readonly HistoryRide[],
): HistoryRide[] {
  const byId = new Map<string, HistoryRide>();
  for (const ride of current) byId.set(ride.id, ride);
  return incoming.map((ride) => mergeHistoryRidePayment(byId.get(ride.id), ride));
}
