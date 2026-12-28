import { useCallback, useEffect, useRef, useState } from 'react';
import { SafeAreaView, ScrollView, Text, View } from 'react-native';
import { Button, ErrorRow, SectionHeader, Sheet, TextField, useTheme } from '@poc/ui';
import { driverApi } from '../../api/client';
import { publicMessage } from '../../core/errors';
import {
  NOT_PROVIDED,
  driverProfileUpdateFromName,
  profileFrom,
  type DriverProfile,
} from '../../core/profile';

export function ProfileScreen() {
  const theme = useTheme();
  const [profile, setProfile] = useState<DriverProfile | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);
  const requestRef = useRef(0);
  const mountedRef = useRef(true);

  const applyProfile = useCallback((next: DriverProfile, previous?: DriverProfile | null): void => {
    const merged: DriverProfile = {
      ...previous,
      ...next,
      email: next.email ?? previous?.email,
      phone: next.phone ?? previous?.phone,
      photoUrl: next.photoUrl ?? previous?.photoUrl,
    };
    setProfile(merged);
    setName(merged.name ?? '');
    setEmail(merged.email ?? '');
  }, []);

  const loadProfile = useCallback(async (): Promise<void> => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setLoadError(undefined);
    try {
      const response = await driverApi.getDriverMe();
      if (!mountedRef.current || requestId !== requestRef.current) return;
      applyProfile(profileFrom(response));
    } catch (cause) {
      if (!mountedRef.current || requestId !== requestRef.current) return;
      setLoadError(publicMessage(cause));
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
    if (saving) return;
    const requestId = ++requestRef.current;
    setSaving(true);
    setSaveError(undefined);
    setSaved(false);
    try {
      const response = await driverApi.updateDriverProfile(
        driverProfileUpdateFromName(name, profile?.photoUrl),
      );
      if (!mountedRef.current || requestId !== requestRef.current) return;
      applyProfile(profileFrom(response), profile);
      setSaved(true);
    } catch (cause) {
      if (!mountedRef.current || requestId !== requestRef.current) return;
      setSaveError(publicMessage(cause));
    } finally {
      if (mountedRef.current && requestId === requestRef.current) setSaving(false);
    }
  };

  const error = loadError ?? saveError;
  const changeName = (value: string): void => {
    setName(value);
    setSaved(false);
    setSaveError(undefined);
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
            onRetry={loadError ? () => void loadProfile() : () => void saveProfile()}
            retryLabel="Retry"
            variant="banner"
            density="comfortable"
          />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
