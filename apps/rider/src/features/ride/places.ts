import { toApiFailure } from '@poc/core';

export interface PlaceResult {
  readonly id: string;
  readonly name: string;
  readonly address?: string;
  readonly lat: number;
  readonly lng: number;
  readonly provider?: string;
  readonly placeId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asId(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

function slug(value: string, index: number): string {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return normalized.length > 0 ? normalized : `place-${index + 1}`;
}

export interface GeocodePlace {
  readonly id: string;
  readonly name: string;
  readonly address?: string;
  readonly category?: string;
  readonly lat?: number;
  readonly lng?: number;
}

/**
 * Reverse-geocode responses are `{ place: unknown | null }`. Return undefined
 * for null/malformed places so callers never invent an address for a pin.
 */
export function normalizeGeocodePlace(raw: unknown): GeocodePlace | undefined {
  if (!isRecord(raw)) return undefined;
  const name = typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name.trim() : undefined;
  const address = typeof raw.address === 'string' && raw.address.trim().length > 0
    ? raw.address.trim()
    : undefined;
  if (name === undefined && address === undefined) return undefined;
  const category = typeof raw.category === 'string' && raw.category.trim().length > 0
    ? raw.category.trim()
    : undefined;
  const resolvedName = name ?? address ?? '';
  const lat = raw.lat ?? raw.latitude;
  const lng = raw.lng ?? raw.longitude;
  return {
    id: asId(raw.id, slug(resolvedName, 0)),
    name: resolvedName,
    // Preserve an absent address as undefined rather than copying the name.
    ...(address === undefined ? {} : { address }),
    ...(category === undefined ? {} : { category }),
    ...(typeof lat === 'number' && Number.isFinite(lat) ? { lat } : {}),
    ...(typeof lng === 'number' && Number.isFinite(lng) ? { lng } : {}),
  };
}

/**
 * `GET /places/details` returns the same `{ place }` envelope as geocode.
 * A null/malformed place normalizes to undefined so callers render an explicit
 * empty state instead of fabricating an address.
 */
export function normalizePlaceDetails(raw: unknown): GeocodePlace | undefined {
  return normalizeGeocodePlace(raw);
}

export function geocodePlaceLabel(place: GeocodePlace | undefined): string | undefined {
  if (place === undefined) return undefined;
  return place.address ?? place.name;
}

export type ReverseGeocodeResult =
  | { readonly status: 'resolved'; readonly place: GeocodePlace; readonly label: string }
  | { readonly status: 'empty' }
  | { readonly status: 'error'; readonly message: string };

/**
 * Resolve one coordinate to a human-readable label through the real geocode
 * endpoint. A `{ place: null }` response stays explicitly empty and a failed
 * request carries the public API error message verbatim.
 */
export async function reverseGeocodePoint(
  geocode: (lat: number, lng: number) => Promise<{ readonly place?: unknown }>,
  lat: number,
  lng: number,
): Promise<ReverseGeocodeResult> {
  try {
    const response = await geocode(lat, lng);
    const place = normalizeGeocodePlace(response?.place);
    const label = geocodePlaceLabel(place);
    if (place === undefined || label === undefined) return { status: 'empty' };
    return { status: 'resolved', place, label };
  } catch (cause) {
    return { status: 'error', message: toApiFailure(cause).message };
  }
}

/** The generated schema leaves `places` unknown; normalize defensively at the app edge. */
export function normalizePlaces(raw: unknown): PlaceResult[] {
  if (!Array.isArray(raw)) return [];
  const results: PlaceResult[] = [];
  raw.forEach((entry, index) => {
    if (!isRecord(entry)) return;
    const lat = entry.lat ?? entry.latitude;
    const lng = entry.lng ?? entry.longitude;
    if (typeof lat !== 'number' || typeof lng !== 'number') return;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const name = typeof entry.name === 'string' && entry.name.length > 0 ? entry.name : 'Selected place';
    const provider = typeof entry.provider === 'string' && entry.provider.trim().length > 0
      ? entry.provider.trim()
      : undefined;
    const rawPlaceId = entry.place_id ?? entry.placeId;
    const placeId = typeof rawPlaceId === 'string' && rawPlaceId.trim().length > 0
      ? rawPlaceId.trim()
      : undefined;
    results.push({
      id: asId(entry.id, slug(name, index)),
      name,
      address: typeof entry.address === 'string' ? entry.address : undefined,
      lat,
      lng,
      ...(provider === undefined ? {} : { provider }),
      ...(placeId === undefined ? {} : { placeId }),
    });
  });
  return results;
}
