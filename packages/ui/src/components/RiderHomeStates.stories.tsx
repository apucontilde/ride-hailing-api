import type { Meta, StoryObj } from '@storybook/react';
import { useRef, type ComponentRef } from 'react';
import { Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, headingText, metaText, numericText } from '../theme/style';
import { Icon } from '../icons/Icon';
import { Button } from './Button';
import { ErrorRow } from './ErrorRow';
import { IconButton } from './IconButton';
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

type NearbyStoryState = 'ready' | 'loading' | 'error';
type PaymentStoryState = 'cash' | 'saved' | 'open' | 'loading' | 'error';

interface RiderHomeStateProps {
  readonly route?: StoryRouteState;
  readonly etaUnavailable?: boolean;
  readonly textScale?: number;
  readonly quoteFailed?: boolean;
  readonly nearby?: NearbyStoryState;
  readonly nearbyError?: string;
  readonly payment?: PaymentStoryState;
  readonly scrollToPayment?: boolean;
}

function StoryPaymentOption({
  testID,
  label,
  detail,
  badge,
  selected = false,
  textScale = 1,
}: {
  readonly testID: string;
  readonly label: string;
  readonly detail?: string;
  readonly badge?: string;
  readonly selected?: boolean;
  readonly textScale?: number;
}) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={badge ? `${label}, ${badge}` : label}
      accessibilityState={{ selected, disabled: false }}
      disabled={false}
      onPress={() => undefined}
      style={{
        minHeight: t.size.touchMin,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: t.space[2],
        paddingHorizontal: t.space[2],
        paddingVertical: t.space[2],
        backgroundColor: t.color.surface,
        borderColor: t.color.line,
        borderWidth: t.border.width,
        borderRadius: t.radius.md,
      }}
    >
      <View style={{ flex: 1, gap: t.space[1] }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.space[2] }}>
          <Text style={{ color: selected ? t.color.action : t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
            {label}
          </Text>
          {badge ? (
            <Text style={{ color: t.color.action, ...metaText(t), fontSize: t.font.meta * textScale, fontWeight: t.font.strong }}>
              {badge}
            </Text>
          ) : null}
        </View>
        {detail ? (
          <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>
            {detail}
          </Text>
        ) : null}
      </View>
      {selected ? (
        <View accessibilityLabel="Selected" accessibilityRole="image">
          <Icon
            name="check"
            size={Math.round(t.font.body * textScale)}
            color={t.color.action}
          />
        </View>
      ) : null}
    </Pressable>
  );
}

function RiderHomeState({
  route = 'ready',
  etaUnavailable = false,
  textScale = 1,
  quoteFailed = false,
  nearby = 'ready',
  nearbyError = 'Nearby drivers unavailable.',
  payment,
  scrollToPayment = false,
}: RiderHomeStateProps) {
  const t = useTheme();
  const { height } = useWindowDimensions();
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const paymentOffsetRef = useRef<number | null>(null);
  const scrolledToPaymentRef = useRef(false);
  const menuMaxHeight = Math.max(
    t.size.touchMin * 4,
    Math.min(height * 0.4, t.size.touchMin * 7),
  ) * textScale;
  const failed = quoteFailed || route === 'error';
  const scrollToPaymentNow = (): void => {
    if (!scrollToPayment || scrolledToPaymentRef.current) return;
    const y = paymentOffsetRef.current;
    if (y === null) return;
    scrolledToPaymentRef.current = true;
    scrollRef.current?.scrollTo({ y: Math.max(0, y - t.space[2]), animated: false });
  };
  return (
    <StoryScreenFrame testID="rider-home" constrainHeight={scrollToPayment}>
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
              ref={scrollRef}
              onContentSizeChange={scrollToPayment ? scrollToPaymentNow : undefined}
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
                innerTestID="rider-dropoff"
                label="Destination"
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
              <View
                testID="rider-nearby-drivers"
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: t.space[2],
                }}
              >
                <Text
                  accessibilityLiveRegion={nearby === 'error' ? 'polite' : undefined}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    color: nearby === 'loading' ? t.color.muted : t.color.fg,
                    ...(nearby === 'loading' ? metaText(t) : bodyText(t)),
                    fontSize: (nearby === 'loading' ? t.font.meta : t.font.body) * textScale,
                  }}
                >
                  {nearby === 'loading'
                    ? 'Loading nearby drivers…'
                    : nearby === 'error'
                      ? nearbyError
                      : 'Nearby drivers available'}
                </Text>
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    flexShrink: 0,
                    gap: t.space[1],
                  }}
                >
                  <IconButton
                    testID="rider-nearby-drivers-retry"
                    name="refresh"
                    accessibilityLabel="Refresh nearby drivers"
                    accessibilityHint="Refreshes nearby drivers. Automatic refresh runs every 10 seconds."
                    accessibilityState={{ busy: nearby === 'loading' }}
                    variant="quiet"
                    density="compact"
                    size={Math.round(t.size.marker * Math.min(textScale, 1.25))}
                    textScale={textScale}
                  />
                  <Text
                    testID="rider-nearby-drivers-timer"
                    accessibilityElementsHidden
                    importantForAccessibility="no"
                    style={{
                      color: t.color.muted,
                      ...metaText(t),
                      fontSize: t.font.meta * textScale,
                      ...numericText(t),
                    }}
                  >
                    {nearby === 'loading' ? '10s' : '08s'}
                  </Text>
                </View>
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
              {payment ? (
                <View
                  testID="rider-request-payment"
                  onLayout={scrollToPayment
                    ? (event) => {
                      paymentOffsetRef.current = event.nativeEvent.layout.y;
                      scrollToPaymentNow();
                    }
                    : undefined}
                  style={{ gap: t.space[1] }}
                >
                  <Text
                    style={{
                      color: t.color.fg,
                      ...headingText(t),
                      fontSize: t.font.body * textScale,
                    }}
                  >
                    Payment method
                  </Text>
                  <Pressable
                    testID="rider-request-payment-selected"
                    accessibilityRole="button"
                    accessibilityLabel={
                      payment === 'loading'
                        ? 'Payment method, loading'
                        : payment === 'error'
                          ? 'Payment method unavailable'
                          : payment === 'cash'
                            ? 'Cash, Default'
                            : 'Visa ending in 4242, Default'
                    }
                    accessibilityState={{
                      expanded: payment === 'open',
                      disabled: payment === 'loading' || payment === 'error',
                    }}
                    disabled={payment === 'loading' || payment === 'error'}
                    onPress={() => undefined}
                    style={{
                      minHeight: t.size.touchMin,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: t.space[2],
                      paddingHorizontal: t.space[2],
                      paddingVertical: t.space[2],
                      backgroundColor: t.color.surface,
                      borderColor: t.color.line,
                      borderWidth: t.border.width,
                      borderRadius: t.radius.md,
                    }}
                  >
                    <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.space[2] }}>
                      <Text
                        style={{
                          color: payment === 'loading' || payment === 'error' ? t.color.muted : t.color.fg,
                          ...bodyText(t),
                          fontSize: t.font.body * textScale,
                        }}
                      >
                        {payment === 'loading'
                          ? 'Loading payment methods…'
                          : payment === 'error'
                            ? 'Payment method unavailable'
                            : payment === 'cash'
                              ? 'Cash'
                              : 'Visa ending in 4242'}
                      </Text>
                      {payment === 'cash' || payment === 'saved' || payment === 'open' ? (
                        <Text style={{ color: t.color.action, ...metaText(t), fontSize: t.font.meta * textScale }}>
                          Default
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                  {payment === 'error' ? (
                    <ErrorRow
                      testID="rider-request-payment-error"
                      message="Payment methods unavailable."
                      onRetry={() => undefined}
                      variant="inline"
                      density="compact"
                    />
                  ) : null}
                  {payment === 'open' ? (
                    <ScrollView
                      testID="rider-request-payment-menu"
                      nestedScrollEnabled
                      keyboardShouldPersistTaps="handled"
                      style={{ maxHeight: menuMaxHeight }}
                      contentContainerStyle={{ gap: t.space[1] }}
                    >
                      <StoryPaymentOption
                        testID="rider-request-payment-option-cash"
                        label="Cash"
                        detail="Pay the driver directly. The app only records that payment was received."
                        textScale={textScale}
                      />
                      <StoryPaymentOption
                        testID="rider-request-payment-option-pm1"
                        label="Visa ending in 4242"
                        detail="Card · Expires 12/2030"
                        badge="Default"
                        selected
                        textScale={textScale}
                      />
                      <StoryPaymentOption
                        testID="rider-request-payment-option-pm2"
                        label="Visa ending in 1881"
                        detail="Card · Expires 06/2029"
                        textScale={textScale}
                      />
                    </ScrollView>
                  ) : null}
                </View>
              ) : null}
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
  args: { route: 'ready', textScale: 2, payment: 'open' },
};

export const PaymentCashDefault: Story = {
  args: { route: 'ready', payment: 'cash' },
};

export const PaymentSavedDefault: Story = {
  args: { route: 'ready', payment: 'saved' },
};

export const PaymentMenuOpen: Story = {
  args: { route: 'ready', payment: 'open', scrollToPayment: true },
};

export const PaymentLoading: Story = {
  args: { route: 'ready', payment: 'loading' },
};

export const PaymentError: Story = {
  args: { route: 'ready', payment: 'error' },
};

export const NearbyRefreshing: Story = {
  args: { route: 'ready', nearby: 'loading' },
};

export const NearbyError: Story = {
  args: { route: 'ready', nearby: 'error', nearbyError: 'Nearby drivers unavailable.' },
};
