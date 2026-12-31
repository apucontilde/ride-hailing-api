import {
  applyRidePlaceInfo,
  applyRideVersion,
  isStaleRideVersion,
  optionalNumber,
  optionalString,
  rideUpdateSource,
  type RideSnapshot,
} from '../../core/model';
import { paymentStatusFromRide, type RidePaymentSnapshot } from '../../core/receipt';
import type { RideUpdatedLike } from '../../core/stage';
import { isIgnoredRideUpdated, type RideLifecycle } from '../../core/tripExit';

export interface RideUpdatedApplication {
  readonly ride: RideSnapshot | null;
  readonly etaSeconds?: number;
}

/**
 * Compose additive WS `ride.updated` fields onto one active ride snapshot:
 * `PlaceInfo` pickup/dropoff (raw coordinates + normalized flat snapped pair)
 * under the ride-id guard, then additive `version`, preserving intermediate
 * stops and every unrelated field. Frames without PlaceInfo/version leave the
 * snapshot unchanged.
 */
export function applyRideUpdatedToRide(
  current: RideSnapshot | null,
  message: RideUpdatedLike,
): RideUpdatedApplication {
  const source = rideUpdateSource(message);
  const frameRideId = optionalString(source?.ride_id);
  const version = source?.version;
  if (isStaleRideVersion(current, version)) {
    return { ride: current };
  }
  const etaSeconds = optionalNumber(source?.eta_seconds);
  const placed = applyRidePlaceInfo(current, message);
  const ride = applyRideVersion(placed, frameRideId, version);
  return {
    ride,
    ...(etaSeconds === undefined ? {} : { etaSeconds }),
  };
}

export interface RideUpdatedFrameDecision extends RideUpdatedApplication {
  readonly ignored: boolean;
  /** True when the frame's valid source version is older than the local ride. */
  readonly stale: boolean;
  readonly frameRideId?: string;
  readonly status?: string;
  readonly payment?: RidePaymentSnapshot;
}

/**
 * App WS `ride.updated` guard + reconcile: exited/mismatched/idle frames are
 * ignored before any PlaceInfo/version mutation; matching older-version frames
 * are marked stale before any stage/payment/eta/completion side effect. Only a
 * current/newer or legacy version-less frame resolves frame id, status, payment
 * metadata, eta, and additive place/version fields. Missing/malformed frame
 * versions stay non-stale per `isStaleRideVersion`; a status-less frame still
 * exposes its payment metadata but never invents a status transition.
 * Generation/exit checks live in the shared `isIgnoredRideUpdated` lifecycle
 * guard.
 */
export function applyRideUpdatedFrame(
  lifecycle: RideLifecycle,
  activeRideId: string | undefined,
  current: RideSnapshot | null,
  message: RideUpdatedLike,
): RideUpdatedFrameDecision {
  if (isIgnoredRideUpdated(lifecycle, activeRideId, message)) {
    return { ignored: true, stale: false, ride: current };
  }
  const source = rideUpdateSource(message);
  if (isStaleRideVersion(current, source?.version)) {
    return { ignored: false, stale: true, ride: current };
  }
  const frameRideId = optionalString(source?.ride_id);
  const status = optionalString(source?.status);
  const applied = applyRideUpdatedToRide(current, message);
  return {
    ignored: false,
    stale: false,
    ...(frameRideId === undefined ? {} : { frameRideId }),
    ...(status === undefined ? {} : { status }),
    ...(applied.etaSeconds === undefined ? {} : { etaSeconds: applied.etaSeconds }),
    payment: paymentStatusFromRide(source ?? message),
    ride: applied.ride,
  };
}
