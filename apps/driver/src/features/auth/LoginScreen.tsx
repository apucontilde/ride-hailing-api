import { useEffect, useState } from 'react';
import { SafeAreaView, Text, View, useWindowDimensions } from 'react-native';
import {
  AppearanceControl,
  Button,
  MapValueChips,
  SectionHeader,
  TextField,
  Toast,
  useTheme,
} from '@poc/ui';
import type { AppearancePreference } from '@poc/ui';
import type { RouteRenderState } from '@poc/mapkit';
import { loginFailureMessage } from '@poc/core';
import { driverApi, session } from '../../api/client';
import { currentPosition, ensurePermission } from '../../core/location';
import type { PositionFix } from '../../core/model';
import MapView from '../trip/MapView';
import { DRIVER_LOGIN_MAP_CHIPS, DRIVER_LOGIN_MAP_CHIPS_TEST_ID } from './loginChips';

interface LoginScreenProps {
  readonly onAuthenticated: (profile?: unknown) => void;
  readonly appearancePreference: AppearancePreference;
  readonly onAppearanceChange: (preference: AppearancePreference) => void;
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

export function LoginScreen({ onAuthenticated, appearancePreference, onAppearanceChange }: LoginScreenProps) {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [mapCenter, setMapCenter] = useState<PositionFix>(() => pickDefaultCity());
  const [mapKey, setMapKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const granted = await ensurePermission();
      if (!granted || cancelled) return;
      const fix = await currentPosition();
      if (!cancelled && fix) {
        setMapCenter(fix);
        setMapKey((value) => value + 1);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      const tokens = await driverApi.login(email, password);
      if (!tokens.access_token || !tokens.refresh_token) {
        throw new Error('The service returned an incomplete session.');
      }
      await session.save({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token });
      const profile = await driverApi.getDriverMe();
      onAuthenticated(profile);
    } catch (failure) {
      setError(loginFailureMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView
      testID="driver-login"
      style={{ flex: 1, backgroundColor: theme.color.bg, flexDirection: portrait ? 'column' : 'row' }}
    >
      <View
        testID="driver-login-map"
        style={{
          flex: 1,
          minHeight: portrait ? theme.size.touchMin * 6 : undefined,
          position: 'relative',
        }}
      >
        <MapView key={`login-map-${mapKey}`} route={NO_ROUTE} driver={mapCenter} />
        <MapValueChips
          testID={DRIVER_LOGIN_MAP_CHIPS_TEST_ID}
          items={DRIVER_LOGIN_MAP_CHIPS}
        />
      </View>
      <View
        style={{
          flex: portrait ? undefined : 1,
          justifyContent: 'center',
          gap: theme.space[3],
          padding: theme.space[4],
          backgroundColor: theme.color.bg,
          minWidth: portrait ? undefined : theme.size.touchMin * 6,
        }}
      >
        <SectionHeader title="Go online and drive" eyebrow="RIDE HAILING · DRIVER" />
        <TextField
          label="Email"
          testID="driver-login-email"
          value={email}
          onChangeText={setEmail}
          placeholder="driver@example.com"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <TextField
          label="Password"
          testID="driver-login-password"
          value={password}
          onChangeText={setPassword}
          placeholder="password"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
        />
        <View testID="driver-login-submit">
          <Button
            label={busy ? 'Signing in…' : 'Sign in as driver'}
            onPress={() => void submit()}
            disabled={busy || email.length === 0 || password.length === 0}
          />
        </View>
        <Text style={{ color: theme.color.muted, fontSize: theme.font.base }}>
          Sign in to go online and receive ride offers.
        </Text>
        <AppearanceControl value={appearancePreference} onChange={onAppearanceChange} />
      </View>
      <Toast testID="driver-login-error" message={error} tone="error" onDismiss={() => setError(undefined)} />
    </SafeAreaView>
  );
}
