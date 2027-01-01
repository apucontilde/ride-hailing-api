import type { Meta, StoryObj } from '@storybook/react';
import { ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, metaText } from '../theme/style';
import { Button } from './Button';
import { ErrorRow } from './ErrorRow';
import { StatusChip } from './StatusChip';
import {
  MAP_FLEX,
  SHEET_FLEX,
  StoryCard,
  StoryLabel,
  StoryLiveStatus,
  StoryMapCanvas,
  StoryScreenFrame,
  StoryTopBar,
  storyTripStatusCopy,
  type StoryRouteState,
  type StoryTripStage,
} from './RiderCompositionFixtures';

interface RiderActiveTripStateProps {
  readonly stage?: Exclude<StoryTripStage, 'completed'>;
  readonly route?: StoryRouteState;
  readonly etaUnavailable?: boolean;
  readonly textScale?: number;
  readonly paymentError?: string;
  readonly paymentMethod?: 'card' | 'cash';
}

function RiderActiveTripState({
  stage = 'matching',
  route = 'ready',
  etaUnavailable = false,
  textScale = 1,
  paymentError,
  paymentMethod = 'card',
}: RiderActiveTripStateProps) {
  const t = useTheme();
  const matching = stage === 'matching';
  const failed = route === 'error';
  const cancellable = stage === 'matching' || stage === 'accepted' || stage === 'arrived';
  const copy = failed
    ? { primary: 'Route unavailable.', eyebrow: 'RIDE ERROR' as const }
    : storyTripStatusCopy(stage, {
        etaLabel: etaUnavailable ? undefined : '4 min',
        destination: 'Escazú',
      });
  return (
    <StoryScreenFrame testID={matching ? 'rider-matching' : 'rider-trip'}>
      <View style={{ flex: 1 }}>
        <StoryTopBar variant="home" textScale={textScale} />
        <View style={{ flex: 1, flexDirection: 'column' }}>
          <View style={{ flex: MAP_FLEX, minHeight: t.size.touchMin * 4 }}>
            <StoryMapCanvas
              testID={matching ? 'rider-matching-map' : 'rider-trip-map'}
              routeState={failed ? 'error' : route}
              driver={!matching}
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
              paddingBottom: failed ? t.space[3] : 0,
              gap: t.space[2],
            }}
          >
            <StoryLiveStatus
              testID={matching ? 'rider-matching-status' : 'rider-trip-status'}
              title={copy.primary}
              eyebrow={copy.eyebrow}
              supporting={copy.supporting}
              textScale={textScale}
            />
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={{ gap: t.space[2], paddingBottom: t.space[2] }}
            >
              {failed ? (
                <View style={{ gap: t.space[2] }}>
                  <ErrorRow message="Route unavailable." />
                  <Button
                    testID="rider-route-retry"
                    label="Retry"
                    icon="refresh"
                    density="compact"
                    textScale={textScale}
                  />
                </View>
              ) : null}
              {matching && !failed ? (
                <Text style={{ color: t.color.muted, ...bodyText(t), fontSize: t.font.body * textScale }}>
                  Matching you with a nearby driver.
                </Text>
              ) : null}
              <StoryCard>
                <View testID="rider-ride-payment-summary" style={{ gap: t.space[1] }}>
                  <View
                    style={{
                      flexDirection: 'row',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: t.space[2],
                    }}
                  >
                    <View testID="rider-ride-payment-method">
                      <StoryLabel textScale={textScale}>
                        {paymentMethod === 'cash' ? 'Cash' : 'Visa ···· 4242'}
                      </StoryLabel>
                    </View>
                    <Text
                      accessibilityElementsHidden
                      importantForAccessibility="no"
                      style={{ color: t.color.muted, ...bodyText(t), fontSize: t.font.body * textScale }}
                    >
                      ·
                    </Text>
                    <StatusChip
                      testID="rider-ride-payment-status"
                      label={paymentError ? 'Payment failed' : 'Payment pending'}
                      tone="neutral"
                      density="compact"
                      textScale={textScale}
                    />
                  </View>
                  {paymentMethod === 'cash' ? null : (
                    <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>
                      Expires 12/2030
                    </Text>
                  )}
                </View>
                {paymentError ? (
                  <ErrorRow
                    testID="rider-ride-payment-error"
                    message={paymentError}
                    variant="inline"
                    density="compact"
                  />
                ) : null}
                <Button
                  testID="rider-ride-payment-refresh"
                  label="Refresh"
                  icon="refresh"
                  variant="secondary"
                  density="compact"
                  textScale={textScale}
                />
                <Button
                  testID="rider-ride-payment-change"
                  label="Change payment method"
                  icon="card"
                  variant="secondary"
                  density="compact"
                  textScale={textScale}
                />
              </StoryCard>
              {!failed ? (
                <View style={{ gap: t.space[1] }}>
                  <Text style={{ color: t.color.muted, ...metaText(t) }}>Pickup · San José Central</Text>
                  <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
                    Destination · Escazú
                  </Text>
                </View>
              ) : null}
              {cancellable ? (
                <Button
                  testID="rider-cancel-ride"
                  label="Cancel ride"
                  icon="x"
                  variant="quiet"
                  density="compact"
                  textScale={textScale}
                />
              ) : null}
            </ScrollView>
            {!matching && !failed ? (
              <View style={{ paddingTop: t.space[2], paddingBottom: t.space[3] }}>
                <Button
                  testID="rider-change-destination"
                  label="Change destination"
                  icon="route"
                  variant="secondary"
                  textScale={textScale}
                />
              </View>
            ) : null}
          </View>
        </View>
      </View>
    </StoryScreenFrame>
  );
}

const meta = {
  title: 'Compositions/RiderActiveTripStates',
  component: RiderActiveTripState,
} satisfies Meta<typeof RiderActiveTripState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Matching: Story = {
  args: { stage: 'matching', route: 'ready' },
};

export const Accepted: Story = {
  args: { stage: 'accepted', route: 'ready' },
};

export const Arrived: Story = {
  args: { stage: 'arrived', route: 'ready' },
};

export const InProgress: Story = {
  args: { stage: 'in_progress', route: 'ready' },
};

export const RouteFailed: Story = {
  args: { stage: 'accepted', route: 'error' },
};

export const PaymentError: Story = {
  args: {
    stage: 'accepted',
    route: 'ready',
    paymentError: 'Payment could not be updated. Please try again.',
  },
};

export const CashPending: Story = {
  args: { stage: 'accepted', route: 'ready', paymentMethod: 'cash' },
};

export const TextScale200: Story = {
  args: { stage: 'accepted', route: 'ready', textScale: 2 },
};
