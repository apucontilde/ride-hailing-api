export interface PlaceResult {
  readonly id: string;
  readonly name: string;
  readonly address?: string;
  readonly lat: number;
  readonly lng: number;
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
    results.push({
      id: asId(entry.id, slug(name, index)),
      name,
      address: typeof entry.address === 'string' ? entry.address : undefined,
      lat,
      lng,
    });
  });
  return results;
}
