import type { Meta, StoryObj } from '@storybook/react';
import { ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, metaText, numericText } from '../theme/style';
import { Button } from './Button';
import { ErrorRow } from './ErrorRow';
import { SectionHeader } from './SectionHeader';
import { TierRow } from './TierRow';
import {
  MAP_FLEX,
  SHEET_FLEX,
  StoryAddressRow,
  StoryMapCanvas,
  StoryScreenFrame,
  StoryTopBar,
  type StoryRouteState,
} from './RiderCompositionFixtures';

interface RiderHomeStateProps {
  readonly route?: StoryRouteState;
  readonly etaUnavailable?: boolean;
  readonly textScale?: number;
  readonly quoteFailed?: boolean;
}

function RiderHomeState({
  route = 'ready',
  etaUnavailable = false,
  textScale = 1,
  quoteFailed = false,
}: RiderHomeStateProps) {
  const t = useTheme();
  const failed = quoteFailed || route === 'error';
  return (
    <StoryScreenFrame testID="rider-home">
      <View style={{ flex: 1 }}>
        <StoryTopBar variant="home" textScale={textScale} />
        <View style={{ flex: 1, flexDirection: 'column' }}>
          <View style={{ flex: MAP_FLEX, minHeight: t.size.touchMin * 4 }}>
            <StoryMapCanvas
              testID="rider-home-map"
              routeState={failed ? 'error' : route}
              rider
              riderTestID="rider-home-marker"
              etaUnavailable={etaUnavailable && !failed}
              showEstimateBanner={route === 'estimate'}
              textScale={textScale}
            />
          </View>
          <View
            style={{
              flex: SHEET_FLEX,
              backgroundColor: t.color.surface,
              padding: t.space[3],
              paddingBottom: 0,
              gap: t.space[2],
            }}
          >
            <SectionHeader title="Where to?" eyebrow="LIVE QUOTE" textScale={textScale} />
            <ScrollView
              keyboardShouldPersistTaps="handled"
              style={{ flex: 1 }}
              contentContainerStyle={{ gap: t.space[2], paddingBottom: t.space[2] }}
            >
              <StoryAddressRow
                testID="rider-pickup"
                label="Pickup"
                value="San José Central"
                icon="circle-dot"
                textScale={textScale}
              />
              <StoryAddressRow
                testID="rider-place-search"
                label="Dropoff"
                value="Escazú"
                icon="map-pin"
                trailingIcon="search"
                textScale={textScale}
              />
              <Button
                testID="rider-current-location"
                label="Use current location"
                icon="map-pin"
                variant="secondary"
                density="compact"
                textScale={textScale}
              />
              {failed ? (
                <View style={{ gap: t.space[2] }}>
                  <ErrorRow message="Route unavailable." />
                  <Button
                    testID="rider-route-retry"
                    label="Retry"
                    icon="refresh"
                    variant="secondary"
                    density="compact"
                    textScale={textScale}
                  />
                </View>
              ) : null}
              {!failed ? (
                <View testID="rider-route-summary" style={{ gap: t.space[1] }}>
                  <Text style={{ color: t.color.muted, ...metaText(t) }}>Route summary</Text>
                  <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
                    2.1 km · 6 min
                  </Text>
                </View>
              ) : null}
              <View testID="rider-nearby-drivers" style={{ gap: t.space[1] }}>
                <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
                  2 nearby drivers
                </Text>
              </View>
              <View testID="rider-quote" style={{ gap: t.space[1] }}>
                <Text
                  style={{
                    color: t.color.fg,
                    ...bodyText(t),
                    fontSize: t.font.body * textScale,
                    fontWeight: t.font.strong,
                  }}
                >
                  Choose a price tier
                </Text>
                <TierRow
                  testID="rider-tier-standard"
                  label="Standard"
                  detail="Price tier only"
                  etaLabel={failed || etaUnavailable ? undefined : '6 min'}
                  total="₡ 4,250"
                  selected
                  onPress={() => undefined}
                  textScale={textScale}
                />
                {!failed ? (
                  <View
                    testID="rider-tier-detail-standard"
                    style={{
                      gap: t.space[1],
                      paddingHorizontal: t.space[2],
                      paddingVertical: t.space[2],
                      borderBottomColor: t.color.line,
                      borderBottomWidth: t.border.width,
                    }}
                  >
                    {[
                      ['Base fare', '₡ 3,000'],
                      ['Distance', '₡ 1,250'],
                    ].map(([label, value]) => (
                      <View
                        key={label}
                        style={{
                          flexDirection: 'row',
                          justifyContent: 'space-between',
                          gap: t.space[2],
                        }}
                      >
                        <Text style={{ color: t.color.muted, ...metaText(t) }}>{label}</Text>
                        <Text style={{ color: t.color.fg, ...metaText(t) }}>{value}</Text>
                      </View>
                    ))}
                  </View>
                ) : null}
                <TierRow
                  testID="rider-tier-comfort"
                  label="Comfort"
                  detail="Price tier only"
                  etaLabel={failed || etaUnavailable ? undefined : '6 min'}
                  total="₡ 5,900"
                  onPress={() => undefined}
                  textScale={textScale}
                />
              </View>
              <View style={{ gap: t.space[1] }}>
                <Text style={{ color: t.color.muted, ...metaText(t) }}>Fare</Text>
                <Text
                  style={{
                    color: t.color.fg,
                    fontSize: t.font.base * textScale,
                    ...numericText(t),
                  }}
                >
                  ₡ 4,250
                </Text>
              </View>
            </ScrollView>
            <View style={{ paddingTop: t.space[2], paddingBottom: t.space[3] }}>
              <Button
                testID="rider-request"
                label={failed ? 'Confirm ride' : 'Confirm Standard'}
                icon="check"
                disabled={failed}
                textScale={textScale}
              />
            </View>
          </View>
        </View>
      </View>
    </StoryScreenFrame>
  );
}

const meta = {
  title: 'Compositions/RiderHomeStates',
  component: RiderHomeState,
} satisfies Meta<typeof RiderHomeState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Ready: Story = {
  args: { route: 'ready' },
};

export const Estimated: Story = {
  args: { route: 'estimate' },
};

export const RouteFailed: Story = {
  args: { route: 'error', quoteFailed: true },
};

export const EtaUnavailable: Story = {
  args: { route: 'ready', etaUnavailable: true },
};

export const TextScale200: Story = {
  args: { route: 'ready', textScale: 2 },
};
