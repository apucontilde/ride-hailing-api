import { useCallback, useEffect, useRef, useState } from 'react';
import { SafeAreaView, ScrollView, Text, View } from 'react-native';
import { Button, ErrorRow, SectionHeader, Sheet, TextField, useTheme } from '@poc/ui';
import { driverApi } from '../../api/client';
import { createAttemptGuard } from '../../core/attemptGuard';
import {
  NOT_PROVIDED,
  profileFrom,
  type DriverProfile,
} from '../../core/profile';
import { loadDriverProfile, saveDriverProfile, shouldApplyDriverProfile } from './profileFlow';

interface ProfileScreenProps {
  /** Keeps the app-level driver version in sync after profile reads/writes. */
  readonly onDriverVersionChange?: (version: number | undefined) => void;
}

export function ProfileScreen({ onDriverVersionChange }: ProfileScreenProps = {}) {
  const theme = useTheme();
  const [profile, setProfile] = useState<DriverProfile | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [staleConflict, setStaleConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  const profileRef = useRef<DriverProfile | null>(null);
  const editGenerationRef = useRef(0);
  const saveGuardRef = useRef(createAttemptGuard());

  const applyProfile = useCallback((
    next: DriverProfile,
    previous: DriverProfile | null | undefined,
    keepDraft: boolean,
  ): void => {
    const merged: DriverProfile = {
      ...previous,
      ...next,
      email: next.email ?? previous?.email,
      phone: next.phone ?? previous?.phone,
      photoUrl: next.photoUrl ?? previous?.photoUrl,
      version: next.version ?? previous?.version,
    };
    profileRef.current = merged;
    setProfile(merged);
    if (!keepDraft) setName(merged.name ?? '');
    setEmail(merged.email ?? '');
    onDriverVersionChange?.(merged.version);
  }, [onDriverVersionChange]);

  const loadProfile = useCallback(async (options: {
    readonly keepDraft?: boolean;
    readonly clearSaveError?: boolean;
  } = {}): Promise<void> => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setLoadError(undefined);
    try {
      const outcome = await loadDriverProfile({
        getDriverMe: () => driverApi.getDriverMeConditional(),
        isCurrent: () => mountedRef.current && requestId === requestRef.current,
      });
      if (outcome.kind === 'ignored') return;
      if (outcome.kind === 'loaded') {
        if (shouldApplyDriverProfile(outcome.notModified, profileRef.current !== null)) {
          applyProfile(profileFrom(outcome.response), profileRef.current, options.keepDraft === true);
        }
        if (options.clearSaveError) {
          setSaveError(undefined);
          setStaleConflict(false);
        }
      } else {
        setLoadError(outcome.message);
      }
    } finally {
      if (mountedRef.current && requestId === requestRef.current) setLoading(false);
    }
  }, [applyProfile]);

  useEffect(() => {
    mountedRef.current = true;
    void loadProfile();
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, [loadProfile]);

  const saveProfile = async (): Promise<void> => {
    if (!saveGuardRef.current.begin()) return;
    const requestId = ++requestRef.current;
    const editGeneration = editGenerationRef.current;
    setSaving(true);
    setSaveError(undefined);
    setStaleConflict(false);
    setSaved(false);
    try {
      const outcome = await saveDriverProfile({
        updateDriverProfile: (body, expectedVersion) =>
          driverApi.updateDriverProfile(body, expectedVersion),
        isCurrent: () => mountedRef.current && requestId === requestRef.current,
      }, {
        name,
        photoUrl: profileRef.current?.photoUrl,
        expectedVersion: profileRef.current?.version,
      });
      if (outcome.kind === 'ignored') return;
      if (outcome.kind === 'saved') {
        const editedDuringSave = editGenerationRef.current !== editGeneration;
        applyProfile(profileFrom(outcome.response), profileRef.current, editedDuringSave);
        setSaved(true);
      } else if (outcome.kind === 'stale') {
        // Keep the draft visible; the server message is shown verbatim and
        // only an explicit Refresh re-reads profile + version.
        setSaveError(outcome.message);
        setStaleConflict(true);
      } else {
        setSaveError(outcome.message);
      }
    } finally {
      saveGuardRef.current.end();
      if (mountedRef.current) setSaving(false);
    }
  };

  const error = loadError ?? saveError;
  const changeName = (value: string): void => {
    editGenerationRef.current += 1;
    setName(value);
    setSaved(false);
    setSaveError(undefined);
    setStaleConflict(false);
  };

  return (
    <SafeAreaView testID="driver-profile" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: theme.space[3], padding: theme.space[3] }}
        keyboardShouldPersistTaps="handled"
      >
        <SectionHeader title="Profile" eyebrow="ACCOUNT" density="comfortable" />

        {loading && profile === null ? (
          <Text style={{ color: theme.color.muted, fontSize: theme.font.base }}>Loading…</Text>
        ) : null}

        {profile !== null ? (
          <>
            <Sheet title="Account details" density="comfortable">
              <View style={{ gap: theme.space[3] }}>
                <TextField
                  label="Name"
                  testID="driver-profile-name"
                  value={name}
                  onChangeText={changeName}
                  placeholder={NOT_PROVIDED}
                  helperText={name.trim().length === 0 ? NOT_PROVIDED : undefined}
                  autoCapitalize="words"
                  density="comfortable"
                />
                <TextField
                  label="Email"
                  testID="driver-profile-email"
                  value={email}
                  editable={false}
                  placeholder={NOT_PROVIDED}
                  helperText={email.trim().length === 0 ? NOT_PROVIDED : undefined}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  density="comfortable"
                />
                <View style={{ gap: theme.space[1] }}>
                  <Text style={{ color: theme.color.fg, fontSize: theme.font.base }}>Phone</Text>
                  <Text style={{ color: theme.color.muted, fontSize: theme.font.base }}>
                    {profile.phone ?? NOT_PROVIDED}
                  </Text>
                </View>
                <View style={{ gap: theme.space[1] }}>
                  <Text style={{ color: theme.color.fg, fontSize: theme.font.base }}>Driver status</Text>
                  <Text style={{ color: theme.color.muted, fontSize: theme.font.base }}>
                    {profile.status ?? NOT_PROVIDED}
                  </Text>
                </View>
                <Button
                  testID="driver-profile-save"
                  label={saving ? 'Saving…' : 'Save profile'}
                  icon="check"
                  density="comfortable"
                  disabled={saving}
                  onPress={() => void saveProfile()}
                />
                {saved ? (
                  <Text
                    testID="driver-profile-saved"
                    accessibilityLiveRegion="polite"
                    style={{ color: theme.color.fg, fontSize: theme.font.base }}
                  >
                    Profile saved
                  </Text>
                ) : null}
              </View>
            </Sheet>
          </>
        ) : null}

        {error ? (
          <ErrorRow
            testID="driver-profile-error"
            message={error}
            onRetry={
              staleConflict
                ? () => void loadProfile({ keepDraft: true, clearSaveError: true })
                : loadError
                  ? () => void loadProfile()
                  : () => void saveProfile()
            }
            retryLabel={staleConflict ? 'Refresh' : 'Retry'}
            variant="banner"
            density="comfortable"
          />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
