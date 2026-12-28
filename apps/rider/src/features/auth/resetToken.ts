/**
 * The backend returns `reset_token` only when it can hand one back (dev/test
 * flows). Production responses omit it; callers must treat both shapes
 * honestly instead of pretending an email was delivered.
 */
export function resetTokenFromResponse(response: unknown): string | undefined {
  if (typeof response !== 'object' || response === null) return undefined;
  const token = (response as { reset_token?: unknown }).reset_token;
  if (typeof token !== 'string') return undefined;
  const trimmed = token.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
