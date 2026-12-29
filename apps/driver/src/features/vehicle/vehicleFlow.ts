import type { HandlerPutDriverVehicleRequest } from '@ride-hailing/api-client';
import { publicMessage } from '../../core/errors';
import {
  driverVehicleRequestFromDraft,
  isStaleDriverVehicleConflict,
  type DriverVehicleDraft,
} from '../../core/vehicle';

export type VehicleLoadOutcome =
  | { readonly kind: 'ignored' }
  | { readonly kind: 'loaded'; readonly response: unknown }
  | { readonly kind: 'error'; readonly message: string };

export interface VehicleLoadDeps {
  readonly getDriverVehicle: () => Promise<unknown>;
  readonly isCurrent: () => boolean;
}

/** GET /driver/me/vehicle with unmount/request-generation guards; never invents state. */
export async function loadDriverVehicle(deps: VehicleLoadDeps): Promise<VehicleLoadOutcome> {
  if (!deps.isCurrent()) return { kind: 'ignored' };
  try {
    const response = await deps.getDriverVehicle();
    if (!deps.isCurrent()) return { kind: 'ignored' };
    return { kind: 'loaded', response };
  } catch (cause) {
    if (!deps.isCurrent()) return { kind: 'ignored' };
    return { kind: 'error', message: publicMessage(cause) };
  }
}

export type VehicleSaveOutcome =
  | { readonly kind: 'ignored' }
  | { readonly kind: 'saved'; readonly response: unknown }
  | { readonly kind: 'stale'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

export interface VehicleSaveDeps {
  readonly updateDriverVehicle: (body: HandlerPutDriverVehicleRequest) => Promise<unknown>;
  readonly isCurrent: () => boolean;
}

export interface VehicleSaveAttempt {
  readonly draft: DriverVehicleDraft;
  readonly expectedVersion?: number;
}

/**
 * PUT /driver/me/vehicle with the last loaded server version when present.
 * A stale 409 surfaces the API message verbatim and is never auto-retried;
 * the screen keeps the draft and offers an explicit Refresh action.
 */
export async function saveDriverVehicle(
  deps: VehicleSaveDeps,
  attempt: VehicleSaveAttempt,
): Promise<VehicleSaveOutcome> {
  if (!deps.isCurrent()) return { kind: 'ignored' };
  try {
    const response = await deps.updateDriverVehicle(
      driverVehicleRequestFromDraft(attempt.draft, attempt.expectedVersion),
    );
    if (!deps.isCurrent()) return { kind: 'ignored' };
    return { kind: 'saved', response };
  } catch (cause) {
    if (!deps.isCurrent()) return { kind: 'ignored' };
    const message = publicMessage(cause);
    return isStaleDriverVehicleConflict(cause)
      ? { kind: 'stale', message }
      : { kind: 'error', message };
  }
}
