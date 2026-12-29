import { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { toApiFailure } from '@poc/core';
import {
  Button,
  ErrorRow,
  SectionHeader,
  TextField,
  bodyText,
  metaText,
  useTheme,
} from '@poc/ui';
import { apiFailureMessage, riderApi } from '../../services/api';
import { useTextScale } from '../a11y/textScale';
import {
  formatPreferencesInput,
  isPreferencesStaleConflict,
  parsePreferencesInput,
  preferencesExpectedVersion,
  preferencesFromResponse,
  preferencesSaveApplication,
  preferencesVersionFromResponse,
  type PreferencesObject,
} from './preferences';

/**
 * Rider preferences surface backed by GET/PUT /rider/me/preferences. The API
 * stores an opaque JSON object, so the UI edits that JSON directly with no
 * invented fields or local fallback values, and only an API-confirmed save
 * announces success.
 */
export default function PreferencesSection() {
  const theme = useTheme();
  const textScale = useTextScale();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [stored, setStored] = useState<PreferencesObject | undefined>(undefined);
  const [draft, setDraft] = useState('');
  const [preferencesVersion, setPreferencesVersion] = useState<number | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [saveConflict, setSaveConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const loadRequestRef = useRef(0);
  const saveRequestRef = useRef(0);
  const editGenerationRef = useRef(0);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadRequestRef.current += 1;
      saveRequestRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    let alive = true;
    setLoading(true);
    setLoadError(undefined);
    setSaveError(undefined);
    setSaveConflict(false);
    setSaved(false);
    setStored(undefined);
    setDraft('');
    setPreferencesVersion(undefined);
    riderApi.preferences()
      .then((response) => {
        if (!alive || requestId !== loadRequestRef.current) return;
        const parsed = preferencesFromResponse(response);
        if (!parsed.ok) {
          setLoadError(parsed.error);
          return;
        }
        setStored(parsed.value);
        setDraft(formatPreferencesInput(parsed.value));
        setPreferencesVersion(preferencesVersionFromResponse(response));
      })
      .catch((cause: unknown) => {
        if (!alive || requestId !== loadRequestRef.current) return;
        setLoadError(apiFailureMessage(cause));
      })
      .finally(() => {
        if (alive && requestId === loadRequestRef.current) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [reloadToken]);

  const reloadPreferences = useCallback((): void => {
    setSaveConflict(false);
    setSaveError(undefined);
    setReloadToken((value) => value + 1);
  }, []);

  const handleDraftChange = useCallback((value: string): void => {
    editGenerationRef.current += 1;
    setDraft(value);
    setSaved(false);
    setSaveError(undefined);
    setSaveConflict(false);
  }, []);

  const handleSave = useCallback(async (): Promise<void> => {
    if (savingRef.current) return;
    setSaveError(undefined);
    setSaveConflict(false);
    setSaved(false);
    const parsed = parsePreferencesInput(draft);
    if (!parsed.ok) {
      setSaveError(parsed.error);
      return;
    }
    const loadRequest = loadRequestRef.current;
    const saveId = saveRequestRef.current + 1;
    saveRequestRef.current = saveId;
    const editGeneration = editGenerationRef.current;
    savingRef.current = true;
    setSaving(true);
    try {
      const response = await riderApi.updatePreferences(
        parsed.value,
        preferencesExpectedVersion(preferencesVersion),
      );
      if (
        !mountedRef.current
        || loadRequest !== loadRequestRef.current
        || saveId !== saveRequestRef.current
      ) {
        return;
      }
      const applied = preferencesSaveApplication(
        preferencesVersion,
        response,
        editGeneration === editGenerationRef.current,
      );
      if (!applied.ok) {
        setSaveError(applied.error ?? 'The server did not return preferences.');
        return;
      }
      if (applied.stored !== undefined) setStored(applied.stored);
      setPreferencesVersion(applied.version);
      if (applied.draft !== undefined) setDraft(applied.draft);
      setSaved(applied.saved);
    } catch (cause) {
      if (
        !mountedRef.current
        || loadRequest !== loadRequestRef.current
        || saveId !== saveRequestRef.current
      ) {
        return;
      }
      const failure = toApiFailure(cause);
      setSaveError(failure.message);
      setSaveConflict(isPreferencesStaleConflict(failure));
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }, [draft, preferencesVersion]);

  const isEmpty = stored !== undefined && Object.keys(stored).length === 0;

  return (
    <View testID="rider-preferences" style={{ gap: theme.space[3] }}>
      <SectionHeader title="Preferences" eyebrow="RIDER ACCOUNT" textScale={textScale} />

      {loading ? (
        <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
          Loading preferences…
        </Text>
      ) : null}

      {!loading && loadError !== undefined ? (
        <ErrorRow
          testID="rider-preferences-error"
          message={loadError}
          onRetry={() => setReloadToken((value) => value + 1)}
        />
      ) : null}

      {!loading && loadError === undefined ? (
        <>
          {isEmpty ? (
            <Text
              testID="rider-preferences-empty"
              style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}
            >
              No preferences saved yet.
            </Text>
          ) : null}

          <TextField
            label="Preferences (JSON object)"
            testID="rider-preferences-json"
            value={draft}
            onChangeText={handleDraftChange}
            helperText="Enter a JSON object up to 16 KiB."
            autoCapitalize="none"
            autoCorrect={false}
            density="compact"
            textScale={textScale}
          />

          {saveError !== undefined ? (
            <ErrorRow testID="rider-preferences-error" message={saveError} />
          ) : null}
          {saveConflict ? (
            <Button
              testID="rider-preferences-reload"
              label="Reload preferences"
              icon="refresh"
              variant="secondary"
              density="compact"
              onPress={reloadPreferences}
              textScale={textScale}
            />
          ) : null}
          {saved ? (
            <Text
              testID="rider-preferences-saved"
              accessibilityLiveRegion="polite"
              style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}
            >
              Preferences saved
            </Text>
          ) : null}

          <Button
            testID="rider-preferences-save"
            label={saving ? 'Saving…' : 'Save preferences'}
            icon="check"
            onPress={() => void handleSave()}
            disabled={saving}
            textScale={textScale}
          />
        </>
      ) : null}
    </View>
  );
}
