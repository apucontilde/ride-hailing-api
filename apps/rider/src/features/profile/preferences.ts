import type { HandlerPreferencesResponse } from '@ride-hailing/api-client';
import {
  expectationFromVersion,
  isConflictFailure,
  nextEntityVersion,
  parseEntityVersion,
  type ConflictFailureLike,
} from '../consistency/version';

export const PREFERENCES_MAX_BYTES = 16 * 1024;

export type PreferencesObject = Record<string, unknown>;

export type PreferencesParseResult =
  | {
      readonly ok: true;
      readonly value: PreferencesObject;
      readonly serialized: string;
    }
  | { readonly ok: false; readonly error: string };

export function isPlainJsonObject(value: unknown): value is PreferencesObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// UTF-16 surrogate range boundaries in decimal so the lint rule never
// mistakes hex numeric literals for raw colors in an app screen.
const SURROGATE_HIGH_START = 55_296;
const SURROGATE_HIGH_END = 56_319;
const SURROGATE_LOW_START = 56_320;
const SURROGATE_LOW_END = 57_343;

/** Counts the UTF-8 request body bytes the same way the backend limit does. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 128) {
      bytes += 1;
    } else if (code < 2048) {
      bytes += 2;
    } else if (
      code >= SURROGATE_HIGH_START
      && code <= SURROGATE_HIGH_END
      && index + 1 < text.length
    ) {
      const next = text.charCodeAt(index + 1);
      if (next >= SURROGATE_LOW_START && next <= SURROGATE_LOW_END) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function serializePreferences(value: PreferencesObject): string {
  return JSON.stringify(value);
}

export function formatPreferencesInput(value: PreferencesObject): string {
  return serializePreferences(value);
}

/**
 * Parses an opaque preferences JSON object body. Parse errors are returned
 * verbatim; non-objects and >16 KiB bodies use the backend's public wording.
 */
export function parsePreferencesInput(text: string): PreferencesParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'Invalid JSON',
    };
  }
  if (!isPlainJsonObject(parsed)) {
    return { ok: false, error: 'Preferences must be a JSON object' };
  }
  const serialized = serializePreferences(parsed);
  if (utf8ByteLength(serialized) > PREFERENCES_MAX_BYTES) {
    return { ok: false, error: 'Preferences must be 16 KiB or less' };
  }
  return { ok: true, value: parsed, serialized };
}

/**
 * Reads GET/PUT /rider/me/preferences. A malformed response fails instead of
 * fabricating an empty local object.
 */
export function preferencesFromResponse(
  response: HandlerPreferencesResponse | unknown,
): PreferencesParseResult {
  if (!isPlainJsonObject(response)) {
    return { ok: false, error: 'The server did not return preferences.' };
  }
  const raw = response.preferences;
  if (!isPlainJsonObject(raw)) {
    return { ok: false, error: 'The server did not return preferences.' };
  }
  const serialized = serializePreferences(raw);
  if (utf8ByteLength(serialized) > PREFERENCES_MAX_BYTES) {
    return { ok: false, error: 'Preferences must be 16 KiB or less' };
  }
  return { ok: true, value: raw, serialized };
}

export function preferencesVersionFromResponse(
  response: HandlerPreferencesResponse | unknown,
): number | undefined {
  if (!isPlainJsonObject(response)) return undefined;
  return parseEntityVersion(response.version);
}

export function preferencesExpectedVersion(version: number | undefined): number | undefined {
  return expectationFromVersion(version);
}

export function preferencesNextVersion(
  previous: number | undefined,
  response: HandlerPreferencesResponse | unknown,
): number | undefined {
  if (!isPlainJsonObject(response)) return previous;
  return nextEntityVersion(previous, response.version);
}

export function isPreferencesStaleConflict(failure: ConflictFailureLike | unknown): boolean {
  return isConflictFailure(failure)
    && /^preferences were modified; refresh and retry$/i.test(failure.message.trim());
}

export interface PreferencesSaveApplication {
  readonly ok: boolean;
  readonly error?: string;
  readonly stored?: PreferencesObject;
  readonly version?: number | undefined;
  /** Replacement draft text only when the saved draft is still the latest edit. */
  readonly draft?: string;
  readonly saved: boolean;
}

/**
 * Applies a confirmed preferences save: advances the confirmed version, and
 * replaces the editor only while no newer draft edit landed mid-flight.
 */
export function preferencesSaveApplication(
  previousVersion: number | undefined,
  response: HandlerPreferencesResponse | unknown,
  draftUnchanged: boolean,
): PreferencesSaveApplication {
  const parsed = preferencesFromResponse(response);
  if (!parsed.ok) return { ok: false, error: parsed.error, saved: false };
  return {
    ok: true,
    stored: parsed.value,
    version: preferencesNextVersion(previousVersion, response),
    ...(draftUnchanged ? { draft: formatPreferencesInput(parsed.value) } : {}),
    saved: draftUnchanged,
  };
}
