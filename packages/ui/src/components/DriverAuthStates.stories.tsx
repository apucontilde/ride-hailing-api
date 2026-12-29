import type { Meta, StoryObj } from '@storybook/react';
import { ScrollView, Text, View, useWindowDimensions } from 'react-native';
import type { AppearancePreference } from '../theme/types';
import { useTheme } from '../theme/TokenProvider';
import { bodyText } from '../theme/style';
import { Icon, carIconWidthForHeight } from '../icons/Icon';
import { AppearanceControl } from './AppearanceControl';
import { Button } from './Button';
import { MapValueChips } from './MapValueChips';
import { SectionHeader } from './SectionHeader';
import { TextField } from './TextField';
import { Toast } from './Toast';
import { StoryScreenFrame } from './RiderCompositionFixtures';

const DRIVER_AUTH_MAP_CHIPS = [
  'Ride offers near you',
  'See earnings at a glance',
  'Go online in one tap',
] as const;

interface DriverAuthStateProps {
  readonly error?: string;
  readonly busy?: boolean;
  readonly appearance?: AppearancePreference;
  readonly textScale?: number;
  readonly safeArea?: boolean;
}

function DriverAuthMap({ textScale }: { readonly textScale: number }) {
  const t = useTheme();
  const vehicleWidth = carIconWidthForHeight(t.size.vehicle);
  return (
    <View
      testID="driver-login-map"
      style={{
        flex: 1,
        minHeight: t.size.touchMin * 6,
        backgroundColor: t.color.mapBg,
        position: 'relative',
      }}
    >
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel="Vehicle"
          style={{
            width: vehicleWidth,
            height: t.size.vehicle,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon
            name="car"
            width={vehicleWidth}
            height={t.size.vehicle}
            color={t.color.action}
          />
        </View>
      </View>
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          bottom: t.space[1],
          left: t.space[1],
          right: t.space[1],
          alignItems: 'center',
        }}
      >
        <Text
          style={{
            color: t.color.fg,
            fontSize: t.font.meta,
            backgroundColor: t.color.surface,
            paddingHorizontal: t.space[1],
          }}
        >
          © OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors
        </Text>
      </View>
      <MapValueChips
        testID="driver-login-map-chips"
        items={DRIVER_AUTH_MAP_CHIPS}
        animate={false}
        textScale={textScale}
      />
    </View>
  );
}

function DriverAuthState({
  error,
  busy = false,
  appearance = 'system',
  textScale = 1,
  safeArea = true,
}: DriverAuthStateProps) {
  const t = useTheme();
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  return (
    <StoryScreenFrame testID="driver-login" safeArea={safeArea}>
      <View style={{ flex: 1, flexDirection: portrait ? 'column' : 'row' }}>
        <DriverAuthMap textScale={textScale} />
        <ScrollView
          keyboardShouldPersistTaps="handled"
          style={{
            ...(portrait ? { flexShrink: 1 } : { flex: 1 }),
            minWidth: portrait ? undefined : t.size.touchMin * 6,
          }}
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: 'center',
            gap: t.space[3],
            padding: t.space[4],
            backgroundColor: t.color.bg,
          }}
        >
          <SectionHeader
            title="Go online and drive"
            eyebrow="RIDE HAILING · DRIVER"
            textScale={textScale}
          />
          <TextField
            label="Email"
            testID="driver-login-email"
            value="driver@example.com"
            placeholder="driver@example.com"
            keyboardType="email-address"
            autoCapitalize="none"
            autoCorrect={false}
            textScale={textScale}
          />
          <TextField
            label="Password"
            testID="driver-login-password"
            value="SecurePass1"
            placeholder="password"
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            textScale={textScale}
          />
          <View testID="driver-login-submit">
            <Button
              label={busy ? 'Signing in…' : 'Sign in as driver'}
              textScale={textScale}
            />
          </View>
          <Text
            style={{
              color: t.color.muted,
              ...bodyText(t),
              fontSize: t.font.base * textScale,
            }}
          >
            Sign in to go online and receive ride offers.
          </Text>
          <AppearanceControl value={appearance} onChange={() => undefined} />
        </ScrollView>
      </View>
      <Toast
        testID="driver-login-error"
        message={error}
        tone="error"
        durationMs={0}
        onDismiss={() => undefined}
      />
    </StoryScreenFrame>
  );
}

const meta = {
  title: 'Compositions/DriverAuthStates',
  component: DriverAuthState,
} satisfies Meta<typeof DriverAuthState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Login: Story = {
  args: { appearance: 'system', safeArea: true },
};

export const LoginError: Story = {
  args: {
    error: 'Incorrect email or password.',
    appearance: 'dark',
    safeArea: true,
  },
};

export const TextScale200: Story = {
  args: {
    appearance: 'system',
    textScale: 2,
    safeArea: true,
  },
};
