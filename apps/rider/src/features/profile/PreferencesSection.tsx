import { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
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
  parsePreferencesInput,
  preferencesFromResponse,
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
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const loadRequestRef = useRef(0);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    let alive = true;
    setLoading(true);
    setLoadError(undefined);
    setSaveError(undefined);
    setSaved(false);
    setStored(undefined);
    setDraft('');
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

  const handleDraftChange = useCallback((value: string): void => {
    setDraft(value);
    setSaved(false);
    setSaveError(undefined);
  }, []);

  const handleSave = useCallback(async (): Promise<void> => {
    if (savingRef.current) return;
    setSaveError(undefined);
    setSaved(false);
    const parsed = parsePreferencesInput(draft);
    if (!parsed.ok) {
      setSaveError(parsed.error);
      return;
    }
    const loadRequest = loadRequestRef.current;
    savingRef.current = true;
    setSaving(true);
    try {
      const response = await riderApi.updatePreferences(parsed.value);
      if (!mountedRef.current || loadRequest !== loadRequestRef.current) return;
      const storedResult = preferencesFromResponse(response);
      if (!storedResult.ok) {
        setSaveError(storedResult.error);
        return;
      }
      setStored(storedResult.value);
      setDraft(formatPreferencesInput(storedResult.value));
      setSaved(true);
    } catch (cause) {
      if (!mountedRef.current || loadRequest !== loadRequestRef.current) return;
      setSaveError(apiFailureMessage(cause));
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }, [draft]);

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
