import type { HandlerVersionResponse } from '@ride-hailing/api-client';

/**
 * Reads the global GET /api/v1/version features.arrival_geofence.enabled
 * capability. Flags are global-only; missing, malformed, or disabled
 * capability fails closed to the explicit manual arrival fallback.
 */
export function resolveArrivalGeofenceCapability(
  response: HandlerVersionResponse | undefined | null,
): boolean {
  const features = response?.features;
  if (typeof features !== 'object' || features === null) return false;
  const arrivalGeofence = features.arrival_geofence;
  if (typeof arrivalGeofence !== 'object' || arrivalGeofence === null) return false;
  return arrivalGeofence.enabled === true;
}
