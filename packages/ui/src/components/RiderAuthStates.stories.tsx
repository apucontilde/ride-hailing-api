import type { Meta, StoryObj } from '@storybook/react';
import { ScrollView, Text, View } from 'react-native';
import type { AppearancePreference } from '../theme/types';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, metaText } from '../theme/style';
import { AppearanceControl } from './AppearanceControl';
import { Button } from './Button';
import { MapValueChips } from './MapValueChips';
import { SectionHeader } from './SectionHeader';
import { TextField } from './TextField';
import { Toast } from './Toast';
import {
  StoryMapCanvas,
  StoryScreenFrame,
} from './RiderCompositionFixtures';

const AUTH_MAP_CHIPS = [
  'Upfront price estimate',
  'Request in a few taps',
  'Track every trip',
] as const;

interface RiderAuthStateProps {
  readonly error?: string;
  readonly notice?: string;
  readonly busy?: boolean;
  readonly appearance?: AppearancePreference;
  readonly textScale?: number;
  readonly keyboardOpen?: boolean;
  readonly safeArea?: boolean;
}

function RiderAuthState({
  error,
  notice,
  busy = false,
  appearance = 'system',
  textScale = 1,
  keyboardOpen = false,
  safeArea = true,
}: RiderAuthStateProps) {
  const t = useTheme();
  return (
    <StoryScreenFrame
      testID="rider-login"
      safeArea={safeArea}
      keyboardOpen={keyboardOpen}
    >
      <View style={{ flex: 1 }}>
        <View style={{ flex: 1, minHeight: t.size.touchMin * 3, position: 'relative' }}>
          <StoryMapCanvas
            testID="rider-login-map"
            routeState="ready"
            rider
            riderTestID="rider-login-marker"
            showEstimateBanner={false}
            textScale={textScale}
          />
          <MapValueChips
            testID="rider-login-map-chips"
            items={AUTH_MAP_CHIPS}
            animate={false}
            textScale={textScale}
          />
        </View>
        <ScrollView
          keyboardShouldPersistTaps="handled"
          style={{ flex: 1 }}
          contentContainerStyle={{
            padding: t.space[4],
            gap: t.space[3],
            backgroundColor: t.color.bg,
          }}
        >
          <SectionHeader title="Request a ride" eyebrow="RIDE HAILING · RIDER" textScale={textScale} />
          <TextField
            label="Email"
            placeholder="rider@example.com"
            value="rider@example.com"
            testID="rider-login-email"
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            textScale={textScale}
          />
          <TextField
            label="Password"
            value="SecurePass1"
            testID="rider-login-password"
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            textScale={textScale}
          />
          <Button
            testID="rider-login-submit"
            label={busy ? 'Signing in…' : 'Sign in as rider'}
            textScale={textScale}
          />
          {notice ? (
            <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.base * textScale }}>
              {notice}
            </Text>
          ) : null}
          <Text
            style={{
              color: t.color.muted,
              ...bodyText(t),
              fontSize: t.font.base * textScale,
            }}
          >
            Sign in to book rides and track your driver.
          </Text>
          <View style={{ gap: t.space[2] }}>
            <Button
              testID="rider-register"
              label="Create account"
              variant="quiet"
              textScale={textScale}
            />
            <Button
              testID="rider-forgot-password"
              label="Forgot password?"
              variant="quiet"
              textScale={textScale}
            />
          </View>
          <AppearanceControl value={appearance} onChange={() => undefined} />
          <Text style={{ color: t.color.muted, ...metaText(t) }}>
            {keyboardOpen ? 'Safe area and keyboard inset applied.' : 'Safe area applied.'}
          </Text>
        </ScrollView>
        <Toast
          testID="rider-login-error"
          message={error}
          tone="error"
          durationMs={0}
          onDismiss={() => undefined}
        />
      </View>
    </StoryScreenFrame>
  );
}

const meta = {
  title: 'Compositions/RiderAuthStates',
  component: RiderAuthState,
} satisfies Meta<typeof RiderAuthState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Login: Story = {
  args: { appearance: 'system', safeArea: true },
};

export const LoginError: Story = {
  args: {
    error: 'Incorrect email or password.',
    notice: 'Account created. Sign in to continue.',
    appearance: 'dark',
    safeArea: true,
  },
};

export const TextScale200: Story = {
  args: {
    appearance: 'system',
    textScale: 2,
    keyboardOpen: true,
    safeArea: true,
  },
};
