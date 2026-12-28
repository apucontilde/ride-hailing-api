import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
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
  mergeProfileUpdate,
  profileDisplay,
  profileFromResponse,
  profileUpdateRequest,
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
  const [version, setVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setLoadError(undefined);
    riderApi.me()
      .then((response) => {
        if (!alive) return;
        const next = profileFromResponse(response);
        setProfile(next);
        setName(next.name);
        setPhone(next.phone);
      })
      .catch((cause: unknown) => {
        if (alive) setLoadError(apiFailureMessage(cause));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [version]);

  const handleSave = useCallback(async (): Promise<void> => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(undefined);
    setSaved(false);
    const request = profileUpdateRequest({ name, phone });
    try {
      const response = await riderApi.updateProfile(request);
      const next = mergeProfileUpdate(profile, response, request);
      setProfile(next);
      setName(next.name);
      setPhone(next.phone);
      setSaved(true);
    } catch (cause) {
      setSaveError(apiFailureMessage(cause));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [name, phone, profile]);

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
              onPress={() => setVersion((value) => value + 1)}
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
