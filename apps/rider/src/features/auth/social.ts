/**
 * Build-time social provider availability. The backend exposes no provider
 * discovery endpoint (/version only carries feature flags), so the rider app
 * shows social sign-in only for providers explicitly listed in
 * EXPO_PUBLIC_SOCIAL_PROVIDERS. Provider names match the backend's normalized
 * lower-case SOCIAL_PROVIDERS names.
 */
export const SOCIAL_PROVIDERS_ENV = 'EXPO_PUBLIC_SOCIAL_PROVIDERS';

const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  google: 'Google',
  apple: 'Apple',
  'apple-id': 'Apple',
  facebook: 'Facebook',
  dev: 'Dev',
};

export function parseSocialProviders(raw: string | undefined): string[] {
  if (typeof raw !== 'string' || raw.trim().length === 0) return [];
  const seen = new Set<string>();
  const providers: string[] = [];
  for (const entry of raw.split(',')) {
    const provider = entry.trim().toLowerCase();
    if (provider.length === 0 || seen.has(provider)) continue;
    seen.add(provider);
    providers.push(provider);
  }
  return providers;
}

export function socialProviderLabel(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  const known = PROVIDER_LABELS[normalized];
  if (known !== undefined) return known;
  return normalized.length > 0
    ? `${normalized.charAt(0).toUpperCase()}${normalized.slice(1)}`
    : '';
}
