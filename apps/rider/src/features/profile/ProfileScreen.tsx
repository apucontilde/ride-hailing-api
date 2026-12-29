import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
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
import { ScreenFrame } from '../a11y/ScreenFrame';
import { useTextScale } from '../a11y/textScale';
import PaymentMethodsSection from '../payments/PaymentMethodsSection';
import PreferencesSection from './PreferencesSection';
import VerificationSection from './VerificationSection';
import {
  PROFILE_NOT_PROVIDED,
  isProfileStaleConflict,
  profileDisplay,
  profileExpectedVersion,
  profileFromResponse,
  profileNextVersion,
  profileSaveApplication,
  profileUpdateRequest,
  profileVersionFromResponse,
  resolveProfileLoad,
  type RiderProfileView,
} from './profile';

const EMPTY_PROFILE: RiderProfileView = {
  firstName: '',
  lastName: '',
  name: '',
  email: '',
  phone: '',
  role: '',
  photoUrl: '',
};

/**
 * Rider account profile. Reads GET /rider/me and writes only the fields the API
 * allows (first/last name and phone); email and role are display-only.
 */
export default function ProfileScreen() {
  const theme = useTheme();
  const textScale = useTextScale();
  const [profile, setProfile] = useState<RiderProfileView>(EMPTY_PROFILE);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | undefined>(undefined);
  const [reloadToken, setReloadToken] = useState(0);
  const [profileVersion, setProfileVersion] = useState<number | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [saveConflict, setSaveConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  const requestRef = useRef(0);
  const editGenerationRef = useRef(0);
  const loadedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    let alive = true;
    const hadLoadedProfile = loadedRef.current;
    // Initial load shows the loading state; an explicit refresh revalidates
    // conditionally and must keep the current profile visible (no spinner
    // flicker) so a 304 preserves the rendered fields/version.
    if (!hadLoadedProfile) setLoading(true);
    setLoadError(undefined);
    riderApi.meResult()
      .then((result) => {
        if (!alive || requestId !== requestRef.current) return;
        const application = resolveProfileLoad(hadLoadedProfile, result);
        loadedRef.current = true;
        if (application.preserve) {
          // 304: keep the current profile, draft fields and version untouched.
          setSaveError(undefined);
          setSaveConflict(false);
          return;
        }
        const next = profileFromResponse(application.response);
        setProfile(next);
        setName(next.name);
        setPhone(next.phone);
        setProfileVersion(profileVersionFromResponse(application.response));
        setSaveError(undefined);
        setSaveConflict(false);
        setSaved(false);
      })
      .catch((cause: unknown) => {
        if (alive && requestId === requestRef.current) {
          setLoadError(apiFailureMessage(cause));
        }
      })
      .finally(() => {
        if (alive && requestId === requestRef.current) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [reloadToken]);

  const refreshProfile = useCallback((): void => {
    setSaveConflict(false);
    setSaveError(undefined);
    setReloadToken((value) => value + 1);
  }, []);

  const handleSave = useCallback(async (): Promise<void> => {
    if (savingRef.current) return;
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    const editGeneration = editGenerationRef.current;
    savingRef.current = true;
    setSaving(true);
    setSaveError(undefined);
    setSaveConflict(false);
    setSaved(false);
    const request = profileUpdateRequest({ name, phone });
    try {
      const response = await riderApi.updateProfile(
        request,
        profileExpectedVersion(profileVersion),
      );
      if (!mountedRef.current || requestId !== requestRef.current) return;
      setProfileVersion(profileNextVersion(profileVersion, response));
      const applied = profileSaveApplication(
        profile,
        response,
        request,
        editGeneration === editGenerationRef.current,
      );
      setProfile(applied.profile);
      if (applied.draft !== undefined) {
        setName(applied.draft.name);
        setPhone(applied.draft.phone);
        setSaved(true);
      } else {
        // A newer draft edit landed while saving: keep it visible, but still
        // apply the confirmed server version and non-editable profile fields.
        setSaved(false);
      }
    } catch (cause) {
      if (!mountedRef.current || requestId !== requestRef.current) return;
      const failure = toApiFailure(cause);
      setSaveError(failure.message);
      setSaveConflict(isProfileStaleConflict(failure));
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  }, [name, phone, profile, profileVersion]);

  return (
    <ScreenFrame testID="rider-profile">
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: theme.space[4],
          gap: theme.space[3],
          maxWidth: theme.size.touchMin * 12,
          width: '100%',
          alignSelf: 'center',
        }}
      >
        <SectionHeader title="Profile" eyebrow="RIDER ACCOUNT" textScale={textScale} />

        {loading ? (
          <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
            Loading profile…
          </Text>
        ) : null}

        {!loading && loadError ? (
          <View style={{ gap: theme.space[2] }}>
            <ErrorRow testID="rider-profile-error" message={loadError} />
            <Button
              testID="rider-profile-retry"
              label="Retry"
              icon="refresh"
              variant="secondary"
              onPress={refreshProfile}
              textScale={textScale}
            />
          </View>
        ) : null}

        {!loading && !loadError ? (
          <>
            <TextField
              label="Name"
              testID="rider-profile-name"
              value={name}
              onChangeText={(value) => {
                editGenerationRef.current += 1;
                setName(value);
                setSaved(false);
              }}
              placeholder={PROFILE_NOT_PROVIDED}
              helperText={name.trim().length > 0 ? undefined : PROFILE_NOT_PROVIDED}
              autoCapitalize="words"
              textScale={textScale}
            />

            <View style={{ gap: theme.space[1] }}>
              <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                Email
              </Text>
              <View
                style={{
                  minHeight: theme.size.touchMin,
                  justifyContent: 'center',
                  paddingHorizontal: theme.space[3],
                  paddingVertical: theme.space[2],
                  backgroundColor: theme.color.surface,
                  borderColor: theme.color.line,
                  borderWidth: theme.border.width,
                  borderRadius: theme.radius.md,
                }}
              >
                <Text
                  testID="rider-profile-email"
                  style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}
                >
                  {profileDisplay(profile.email)}
                </Text>
              </View>
            </View>

            <TextField
              label="Phone"
              testID="rider-profile-phone"
              value={phone}
              onChangeText={(value) => {
                editGenerationRef.current += 1;
                setPhone(value);
                setSaved(false);
              }}
              placeholder={PROFILE_NOT_PROVIDED}
              helperText={phone.trim().length > 0 ? undefined : PROFILE_NOT_PROVIDED}
              keyboardType="phone-pad"
              autoCapitalize="none"
              autoCorrect={false}
              textScale={textScale}
            />

            <View style={{ gap: theme.space[1] }}>
              <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                Role
              </Text>
              <Text
                testID="rider-profile-role"
                style={{
                  color: theme.color.muted,
                  ...metaText(theme),
                  fontSize: theme.font.base * textScale,
                }}
              >
                {profileDisplay(profile.role)}
              </Text>
            </View>

            {saveError ? (
              <ErrorRow testID="rider-profile-error" message={saveError} />
            ) : null}
            {saveConflict ? (
              <Button
                testID="rider-profile-refresh"
                label="Refresh profile"
                icon="refresh"
                variant="secondary"
                density="compact"
                onPress={refreshProfile}
                textScale={textScale}
              />
            ) : null}
            {saved ? (
              <Text
                testID="rider-profile-saved"
                accessibilityLiveRegion="polite"
                style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.base * textScale }}
              >
                Profile saved
              </Text>
            ) : null}

            <Button
              testID="rider-profile-save"
              label={saving ? 'Saving…' : 'Save profile'}
              icon="check"
              onPress={() => void handleSave()}
              disabled={saving}
              textScale={textScale}
            />

            <VerificationSection
              emailVerified={profile.emailVerified}
              phoneVerified={profile.phoneVerified}
              onVerified={(channel) => {
                setProfile((current) => channel === 'email'
                  ? { ...current, emailVerified: true }
                  : { ...current, phoneVerified: true });
              }}
            />
          </>
        ) : null}

        <PreferencesSection />

        <PaymentMethodsSection />
      </ScrollView>
    </ScreenFrame>
  );
}
