import React, { useEffect, useState } from 'react';
import { ScrollView, Text, View, useWindowDimensions } from 'react-native';
import {
  AppearanceControl,
  Button,
  ErrorRow,
  MapValueChips,
  SectionHeader,
  TextField,
  Toast,
  useTheme,
} from '@poc/ui';
import type { AppearancePreference } from '@poc/ui';
import type { RouteRenderState } from '@poc/mapkit';
import { ScreenFrame } from '../a11y/ScreenFrame';
import { useTextScale } from '../a11y/textScale';
import MapView from '../map/MapView';
import { ensurePermission, currentPosition } from '../../services/location';
import { RIDER_LOGIN_MAP_CHIPS, RIDER_LOGIN_MAP_CHIPS_TEST_ID } from './loginChips';
import { socialProviderLabel } from './social';

export interface LoginScreenProps {
  readonly onLogin: (email: string, password: string) => void;
  readonly onRegister?: () => void;
  readonly onForgotPassword?: () => void;
  readonly error?: string;
  readonly notice?: string;
  readonly onErrorDismiss: () => void;
  readonly busy?: boolean;
  readonly appearancePreference: AppearancePreference;
  readonly onAppearanceChange: (preference: AppearancePreference) => void;
  /** Only providers configured for this build are rendered; empty hides social. */
  readonly socialProviders?: readonly string[];
  readonly socialBusy?: boolean;
  readonly socialError?: string;
  readonly onSocial?: (provider: string, token: string) => void;
  readonly onSocialErrorDismiss?: () => void;
}

const DEFAULT_CITIES: ReadonlyArray<{ lat: number; lng: number; label: string }> = [
  { lat: 37.7749, lng: -122.4194, label: 'San Francisco' },
  { lat: 40.7128, lng: -74.006, label: 'New York' },
  { lat: 51.5074, lng: -0.1278, label: 'London' },
  { lat: 48.8566, lng: 2.3522, label: 'Paris' },
  { lat: 35.6762, lng: 139.6503, label: 'Tokyo' },
  { lat: -33.8688, lng: 151.2093, label: 'Sydney' },
  { lat: 52.52, lng: 13.405, label: 'Berlin' },
  { lat: 1.3521, lng: 103.8198, label: 'Singapore' },
];

const NO_ROUTE: RouteRenderState = { status: 'error' };

function pickDefaultCity(): { lat: number; lng: number } {
  const city = DEFAULT_CITIES[Math.floor(Math.random() * DEFAULT_CITIES.length)] ?? DEFAULT_CITIES[0];
  return { lat: city.lat, lng: city.lng };
}

export default function LoginScreen({
  onLogin,
  onRegister,
  onForgotPassword,
  error,
  notice,
  onErrorDismiss,
  busy = false,
  appearancePreference,
  onAppearanceChange,
  socialProviders = [],
  socialBusy = false,
  socialError,
  onSocial,
  onSocialErrorDismiss,
}: LoginScreenProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [socialProviderChoice, setSocialProviderChoice] = useState('');
  const [socialToken, setSocialToken] = useState('');
  const [mapCenter, setMapCenter] = useState<{ lat: number; lng: number }>(() => pickDefaultCity());
  const [mapKey, setMapKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const granted = await ensurePermission();
      if (!granted || cancelled) return;
      const fix = await currentPosition();
      if (!cancelled && fix) {
        setMapCenter({ lat: fix.lat, lng: fix.lng });
        setMapKey((value) => value + 1);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <ScreenFrame
      testID="rider-login"
      style={{ flexDirection: portrait ? 'column' : 'row' }}
    >
      <View
        style={{
          flex: 1,
          minHeight: portrait ? theme.size.touchMin * 6 : undefined,
          position: 'relative',
        }}
      >
        <MapView
          key={`rider-login-map-${mapKey}`}
          testID="rider-login-map"
          route={NO_ROUTE}
          rider={{ ...mapCenter, label: 'You' }}
          riderMarkerTestID="rider-login-marker"
        />
        <MapValueChips
          testID={RIDER_LOGIN_MAP_CHIPS_TEST_ID}
          items={RIDER_LOGIN_MAP_CHIPS}
          textScale={textScale}
        />
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={{
          ...(portrait ? { flexShrink: 1 } : { flex: 1 }),
          minWidth: portrait ? undefined : theme.size.touchMin * 6,
        }}
        contentContainerStyle={{
          flexGrow: 1,
          padding: theme.space[4],
          gap: theme.space[3],
          justifyContent: 'center',
          backgroundColor: theme.color.bg,
        }}
      >
        <SectionHeader title="Request a ride" eyebrow="RIDE HAILING · RIDER" textScale={textScale} />
        <TextField
          label="Email"
          placeholder="rider@example.com"
          value={email}
          onChangeText={setEmail}
          testID="rider-login-email"
          textScale={textScale}
        />
        <TextField
          label="Password"
          value={password}
          onChangeText={setPassword}
          testID="rider-login-password"
          textScale={textScale}
        />
        <Button
          testID="rider-login-submit"
          label={busy ? 'Signing in…' : 'Sign in as rider'}
          onPress={() => onLogin(email, password)}
          disabled={busy || email.length === 0 || password.length === 0}
          textScale={textScale}
        />
        {notice ? (
          <Text style={{ color: theme.color.fg, fontSize: theme.font.base * textScale }}>
            {notice}
          </Text>
        ) : null}
        <Text style={{ color: theme.color.muted, fontSize: theme.font.base * textScale }}>
          Sign in to book rides and track your driver.
        </Text>
        <View style={{ gap: theme.space[2] }}>
          <Button
            testID="rider-register"
            label="Create account"
            variant="quiet"
            onPress={onRegister}
            textScale={textScale}
          />
          <Button
            testID="rider-forgot-password"
            label="Forgot password?"
            variant="quiet"
            onPress={onForgotPassword}
            textScale={textScale}
          />
        </View>
        {socialProviders.length > 0 && onSocial ? (
          <View testID="rider-social" style={{ gap: theme.space[2] }}>
            <SectionHeader title="Social sign-in" eyebrow="RIDER" textScale={textScale} />
            <View style={{ flexDirection: 'row', gap: theme.space[2], flexWrap: 'wrap' }}>
              {socialProviders.map((provider) => {
                const selected = (socialProviderChoice || socialProviders[0]) === provider;
                return (
                  <Button
                    key={provider}
                    testID={`rider-social-provider-${provider}`}
                    label={socialProviderLabel(provider)}
                    variant={selected ? 'secondary' : 'quiet'}
                    onPress={() => {
                      setSocialProviderChoice(provider);
                      onSocialErrorDismiss?.();
                    }}
                    disabled={socialBusy}
                    textScale={textScale}
                  />
                );
              })}
            </View>
            <TextField
              label="Provider token"
              helperText="Paste a token issued by the selected provider for this build."
              value={socialToken}
              onChangeText={(value) => {
                setSocialToken(value);
                onSocialErrorDismiss?.();
              }}
              testID="rider-social-token"
              autoCapitalize="none"
              autoCorrect={false}
              textScale={textScale}
            />
            {socialError ? (
              <ErrorRow
                testID="rider-social-error"
                message={socialError}
                onRetry={onSocialErrorDismiss}
                retryLabel="Dismiss"
              />
            ) : null}
            <Button
              testID="rider-social-submit"
              label={socialBusy ? 'Signing in…' : 'Sign in with provider token'}
              onPress={() => onSocial(socialProviderChoice || socialProviders[0] || '', socialToken.trim())}
              disabled={socialBusy || socialToken.trim().length === 0}
              textScale={textScale}
            />
          </View>
        ) : null}
        <AppearanceControl value={appearancePreference} onChange={onAppearanceChange} />
      </ScrollView>
      <Toast testID="rider-login-error" message={error} tone="error" onDismiss={onErrorDismiss} />
    </ScreenFrame>
  );
}
