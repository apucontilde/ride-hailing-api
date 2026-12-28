import { hasKnownEta } from '@ride-hailing/api-client';

export function formatDistanceMeters(meters: number | undefined): string | undefined {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters < 0) return undefined;
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

export function formatDurationSeconds(seconds: number | undefined): string | undefined {
  if (!hasKnownEta(seconds)) return undefined;
  const minutes = Math.ceil((seconds as number) / 60);
  return `${minutes} min`;
}

/**
 * Route summary copy. An unknown/missing duration is shown as the honest
 * sentinel, never rendered as a fabricated countdown.
 */
export function routeSummaryText(
  distanceM: number | undefined,
  durationS: number | undefined,
): string {
  const distance = formatDistanceMeters(distanceM);
  const duration = formatDurationSeconds(durationS) ?? 'ETA unavailable';
  return distance ? `${distance} · ${duration}` : duration;
}
