import type { ReactNode } from 'react';
import { Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import type { HandlerEstimate } from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import {
  bodyText,
  metaText,
  Button,
  ErrorRow,
  Icon,
  IconButton,
  MapOverlay,
  SectionHeader,
  StatusChip,
  TierRow,
  useTheme,
} from '@poc/ui';
import type { ApiPoint } from '../../services/api';
import {
  pushNotificationCopy,
  pushNotificationIsError,
  type PushRegistrationState,
} from '../../services/pushCore';
import { ScreenFrame } from '../a11y/ScreenFrame';
import { useTextScale } from '../a11y/textScale';
import { formatApiMoney, tierIdFor, tierLabelFor } from '../ride/format';
import { estimateBreakdownRows } from '../ride/estimateBreakdown';
import { routeSummaryText } from '../ride/routeSummary';
import { etaLabel, isUnknownEta } from '../ride/state';
import { RIDE_MAX_STOPS } from '../ride/itinerary';
import MapView from '../map/MapView';
import { PaymentMethodOptionRow } from '../payments/PaymentMethodOptionRow';
import {
  paymentMethodDetail,
  paymentMethodLabel,
  resolveSelectedPaymentMethodId,
  type RiderPaymentMethodView,
} from '../payments/payments';
import type { NearbyDriversState } from './useNearbyDrivers';

export type RiderLocationStatus = 'idle' | 'loading' | 'ready' | 'denied' | 'error';

export interface HomeScreenProps {
  readonly pickup: ApiPoint | null;
  readonly dropoff: ApiPoint | null;
  readonly stops?: readonly ApiPoint[];
  /** The rider's own current-location fix for the Home person marker. */
  readonly riderLocation?: { readonly lat: number; readonly lng: number } | null;
  readonly routeState: RouteRenderState;
  readonly totalDistanceM?: number | undefined;
  readonly totalDurationS?: number | undefined;
  readonly estimates: readonly HandlerEstimate[];
  readonly currency: string | undefined;
  readonly etaSeconds: number | undefined;
  readonly selectedTier: string | undefined;
  readonly loading: boolean;
  readonly quoteError: string | undefined;
  readonly requestBusy: boolean;
  readonly nearbyDrivers?: NearbyDriversState;
  readonly notifications?: PushRegistrationState;
  readonly locationStatus?: RiderLocationStatus;
  readonly locationAddressStatus?: 'idle' | 'loading' | 'ready' | 'empty' | 'error';
  readonly locationAddressError?: string | undefined;
  readonly onRetryLocationAddress?: (() => void) | undefined;
  readonly onRetryNearbyDrivers?: () => void;
  readonly onUseCurrentLocation?: () => void;
  readonly onPickupPress: () => void;
  readonly onDropoffPress: () => void;
  readonly onClearDropoff?: () => void;
  readonly onSwap?: () => void;
  readonly onAddStop?: () => void;
  readonly onRemoveStop?: (index: number) => void;
  readonly onReorderStop?: (index: number) => void;
  readonly onSelectTier: (tierId: string) => void;
  readonly onRetryQuote: () => void;
  readonly onReview: () => void;
  readonly paymentMethods?: readonly RiderPaymentMethodView[];
  readonly paymentMethodsLoading?: boolean;
  readonly paymentMethodsError?: string | undefined;
  readonly selectedPaymentMethodId?: string | undefined;
  readonly onSelectPaymentMethod?: (paymentMethodId: string | undefined) => void;
  readonly onRetryPaymentMethods?: (() => void) | undefined;
  readonly promo?: ReactNode;
  readonly cancelSuccess?: ReactNode;
  readonly confirmation?: ReactNode;
}

const NO_NEARBY_DRIVERS: NearbyDriversState = {
  status: 'idle',
  count: undefined,
  error: undefined,
};

export default function HomeScreen({
  pickup,
  dropoff,
  stops = [],
  riderLocation,
  routeState,
  totalDistanceM,
  totalDurationS,
  estimates,
  currency,
  etaSeconds,
  selectedTier,
  loading,
  quoteError,
  requestBusy,
  nearbyDrivers = NO_NEARBY_DRIVERS,
  notifications,
  locationStatus = 'idle',
  locationAddressStatus = 'idle',
  locationAddressError,
  onRetryLocationAddress,
  onRetryNearbyDrivers,
  onUseCurrentLocation,
  onPickupPress,
  onDropoffPress,
  onClearDropoff,
  onSwap,
  onAddStop,
  onRemoveStop,
  onReorderStop,
  onSelectTier,
  onRetryQuote,
  onReview,
  paymentMethods = [],
  paymentMethodsLoading = false,
  paymentMethodsError,
  selectedPaymentMethodId,
  onSelectPaymentMethod,
  onRetryPaymentMethods,
  promo,
  cancelSuccess,
  confirmation,
}: HomeScreenProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const effectivePaymentMethodId = resolveSelectedPaymentMethodId(
    paymentMethods,
    selectedPaymentMethodId,
  );
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  const estimateEta = etaLabel(etaSeconds);
  const etaKnown = !isUnknownEta(etaSeconds);
  const hasEndpoints = pickup !== null && dropoff !== null;
  const pickupLabel = pickup?.label ?? (pickup ? 'Current location' : 'Choose pickup');
  const dropoffLabel = dropoff?.label ?? 'Where to?';
  const selectedIndex = selectedTier === undefined
    ? -1
    : estimates.findIndex(
        (estimate, estimateIndex) => tierIdFor(estimate.vehicle_type, estimateIndex) === selectedTier,
      );
  const selectedEstimate = selectedIndex >= 0 ? estimates[selectedIndex] : undefined;
  const confirmDisabled = requestBusy
    || loading
    || pickup === null
    || dropoff === null
    || selectedEstimate === undefined
    || estimates.length === 0
    || quoteError !== undefined
    || confirmation !== undefined;
  const routeSummary = hasEndpoints && routeState.status !== 'error'
    ? routeSummaryText(totalDistanceM, totalDurationS)
    : undefined;
  const showEtaUnavailable = hasEndpoints && routeState.status !== 'error' && !etaKnown;
  const notificationCopy = notifications ? pushNotificationCopy(notifications) : undefined;
  const notificationError = notifications ? pushNotificationIsError(notifications) : false;

  return (
    <ScreenFrame
      testID="rider-home"
      keyboard={false}
      style={{ flexDirection: portrait ? 'column' : 'row' }}
    >
      <View style={{ flex: 58 }}>
        <MapView
          testID="rider-home-map"
          locatorTestID="rider-map-locator"
          route={routeState}
          pickup={pickup ? { ...pickup, label: pickup.label ?? 'Pickup' } : undefined}
          dropoff={dropoff ? { ...dropoff, label: dropoff.label ?? 'Dropoff' } : undefined}
          stops={stops}
          currentLocation={riderLocation ?? undefined}
          rider={riderLocation ? { ...riderLocation, label: 'You' } : undefined}
          riderMarkerTestID={riderLocation ? 'rider-home-marker' : undefined}
        />
        {routeState.status === 'estimate' ? (
          <View testID="rider-route-banner">
            <MapOverlay
              tone="estimate"
              caption="Estimated · not fully road-routed"
              density="compact"
              floating={false}
              textScale={textScale}
            />
          </View>
        ) : null}
        {showEtaUnavailable ? (
          <StatusChip
            testID="rider-eta-unavailable"
            label="ETA unavailable"
            tone="neutral"
            density="compact"
            textScale={textScale}
          />
        ) : null}
      </View>

      <View
        style={{
          flex: 42,
          minWidth: portrait ? undefined : theme.size.touchMin * 6,
          padding: theme.space[3],
          paddingBottom: 0,
          backgroundColor: theme.color.surface,
          gap: theme.space[2],
        }}
      >
        <SectionHeader title="Where to?" eyebrow="LIVE QUOTE" textScale={textScale} />
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: theme.space[2], paddingBottom: theme.space[2] }}>
          <Pressable
            testID="rider-pickup"
            accessibilityRole="button"
            accessibilityLabel="Choose pickup"
            onPress={onPickupPress}
            style={{
              minHeight: theme.size.touchMin,
              flexDirection: 'row',
              alignItems: 'center',
              gap: theme.space[2],
              paddingVertical: theme.space[2],
              borderBottomColor: theme.color.line,
              borderBottomWidth: theme.border.width,
            }}
          >
            <Icon name="circle-dot" size={Math.round(theme.font.heading * textScale)} color={theme.color.action} />
            <View style={{ flex: 1, gap: theme.space[1] }}>
              <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                Pickup
              </Text>
              <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                {pickupLabel}
              </Text>
            </View>
          </Pressable>

          {onUseCurrentLocation ? (
            <View style={{ gap: theme.space[1] }}>
              <Button
                testID="rider-current-location"
                label="Use current location"
                icon="map-pin"
                variant="secondary"
                density="compact"
                onPress={onUseCurrentLocation}
                disabled={locationStatus === 'loading'}
                textScale={textScale}
              />
              {locationStatus === 'loading' ? (
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  Locating…
                </Text>
              ) : null}
              {locationStatus === 'denied' || locationStatus === 'error' ? (
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  {locationStatus === 'denied'
                    ? 'Location permission denied. Choose pickup manually.'
                    : 'Could not determine your location. Try again.'}
                </Text>
              ) : null}
              {locationAddressStatus === 'loading' ? (
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  Resolving address…
                </Text>
              ) : null}
              {locationAddressStatus === 'empty' ? (
                <Text
                  testID="rider-location-address-empty"
                  style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}
                >
                  Address unavailable for this location.
                </Text>
              ) : null}
              {locationAddressStatus === 'error' && locationAddressError ? (
                <View style={{ gap: theme.space[2] }}>
                  <ErrorRow
                    testID="rider-location-address-error"
                    message={locationAddressError}
                    variant="inline"
                    density="compact"
                  />
                  {onRetryLocationAddress ? (
                    <Button
                      testID="rider-location-address-retry"
                      label="Retry"
                      icon="refresh"
                      variant="secondary"
                      density="compact"
                      onPress={onRetryLocationAddress}
                      textScale={textScale}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}

          <View
            style={{
              minHeight: theme.size.touchMin,
              flexDirection: 'row',
              alignItems: 'center',
              borderBottomColor: theme.color.line,
              borderBottomWidth: theme.border.width,
            }}
          >
            <Pressable
              testID="rider-place-search"
              accessibilityRole="button"
              accessibilityLabel="Search places"
              onPress={onDropoffPress}
              style={{
                flex: 1,
                minHeight: theme.size.touchMin,
                flexDirection: 'row',
                alignItems: 'center',
                gap: theme.space[2],
                paddingVertical: theme.space[2],
              }}
            >
              <Icon name="map-pin" size={Math.round(theme.font.heading * textScale)} color={theme.color.fg} />
              <View testID="rider-dropoff" style={{ flex: 1, gap: theme.space[1] }}>
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  Dropoff
                </Text>
                <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                  {dropoffLabel}
                </Text>
              </View>
              <Icon name="search" size={Math.round(theme.font.body * textScale)} color={theme.color.muted} />
            </Pressable>
            {dropoff && onClearDropoff ? (
              <IconButton
                testID="rider-dropoff-clear"
                name="x"
                accessibilityLabel="Clear destination"
                variant="quiet"
                density="compact"
                onPress={onClearDropoff}
                textScale={textScale}
              />
            ) : null}
          </View>

          {onSwap ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
              <Button
                testID="rider-swap"
                label="Swap pickup and dropoff"
                variant="quiet"
                density="compact"
                onPress={onSwap}
                disabled={pickup === null || dropoff === null}
                textScale={textScale}
              />
            </View>
          ) : null}

          <View testID="rider-stops" style={{ gap: theme.space[1] }}>
            {stops.map((stop, index) => (
              <View
                key={`${index}-${stop.lat}-${stop.lng}`}
                style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
              >
                <Icon name="map-pin" size={Math.round(theme.font.body * textScale)} color={theme.color.muted} />
                <Text style={{ flex: 1, color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                  {stop.label ?? `Stop ${index + 1}`}
                </Text>
                {onReorderStop ? (
                  <IconButton
                    testID={`rider-stop-reorder-${index}`}
                    name="refresh"
                    accessibilityLabel={`Reorder stop ${index + 1}`}
                    variant="quiet"
                    density="compact"
                    onPress={() => onReorderStop(index)}
                    disabled={stops.length < 2}
                    textScale={textScale}
                  />
                ) : null}
                {onRemoveStop ? (
                  <IconButton
                    testID={`rider-stop-remove-${index}`}
                    name="x"
                    accessibilityLabel={`Remove stop ${index + 1}`}
                    variant="quiet"
                    density="compact"
                    onPress={() => onRemoveStop(index)}
                    textScale={textScale}
                  />
                ) : null}
              </View>
            ))}
            {onAddStop ? (
              <Button
                testID="rider-stop-add"
                label="Add stop"
                icon="map-pin"
                variant="secondary"
                density="compact"
                onPress={onAddStop}
                disabled={stops.length >= RIDE_MAX_STOPS}
                textScale={textScale}
              />
            ) : null}
          </View>

          {routeSummary ? (
            <View testID="rider-route-summary" style={{ gap: theme.space[1] }}>
              <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                Route summary
              </Text>
              <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                {routeSummary}
              </Text>
            </View>
          ) : null}

          {pickup ? (
            <View testID="rider-nearby-drivers" style={{ gap: theme.space[1] }}>
              {nearbyDrivers.status === 'ready' && nearbyDrivers.count !== undefined ? (
                <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                  {nearbyDrivers.count === 0
                    ? 'No nearby drivers'
                    : `${nearbyDrivers.count} nearby ${nearbyDrivers.count === 1 ? 'driver' : 'drivers'}`}
                </Text>
              ) : nearbyDrivers.status === 'error' ? (
                <View style={{ gap: theme.space[1] }}>
                  <ErrorRow message={nearbyDrivers.error ?? 'Nearby drivers unavailable'} />
                  {onRetryNearbyDrivers ? (
                    <Button
                      testID="rider-nearby-drivers-retry"
                      label="Retry"
                      variant="secondary"
                      density="compact"
                      onPress={onRetryNearbyDrivers}
                      textScale={textScale}
                    />
                  ) : null}
                </View>
              ) : (
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  Loading nearby drivers…
                </Text>
              )}
            </View>
          ) : null}

          {notifications && notificationCopy ? (
            <View testID="rider-notifications" style={{ gap: theme.space[1] }}>
              {notificationError ? (
                <ErrorRow
                  message={notificationCopy}
                  testID="rider-notifications-error"
                  variant="inline"
                  density="compact"
                />
              ) : (
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  {notificationCopy}
                </Text>
              )}
            </View>
          ) : null}

          {quoteError ? (
            <View style={{ gap: theme.space[2] }}>
              <ErrorRow message={quoteError} />
              <Button
                testID="rider-route-retry"
                label="Retry"
                icon="refresh"
                variant="secondary"
                onPress={onRetryQuote}
                textScale={textScale}
              />
            </View>
          ) : null}
          {loading ? (
            <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
              Updating quote…
            </Text>
          ) : null}

          <View testID="rider-quote" style={{ gap: theme.space[1] }}>
            <Text
              style={{
                color: theme.color.fg,
                ...bodyText(theme),
                fontSize: theme.font.body * textScale,
                fontWeight: theme.font.strong,
              }}
            >
              Choose a price tier
            </Text>
            {pickup === null ? (
              <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                Choose a pickup to see prices.
              </Text>
            ) : dropoff === null ? (
              <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                Choose a destination to see prices.
              </Text>
            ) : estimates.length === 0 && !quoteError && !loading ? (
              <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                No prices available
              </Text>
            ) : null}
            {estimates.map((estimate, index) => {
              const id = tierIdFor(estimate.vehicle_type, index);
              const selected = selectedTier === id;
              return (
                <View key={id} style={{ gap: theme.space[1] }}>
                  <TierRow
                    testID={`rider-tier-${id}`}
                    label={tierLabelFor(estimate.vehicle_type, index)}
                    detail="Price tier only"
                    etaLabel={etaKnown ? estimateEta : undefined}
                    total={formatApiMoney(estimate.total, estimate.currency ?? currency)}
                    selected={selected}
                    onPress={() => onSelectTier(id)}
                    textScale={textScale}
                  />
                  {selected && selectedEstimate ? (
                    <View
                      testID={`rider-tier-detail-${id}`}
                      style={{
                        gap: theme.space[1],
                        paddingHorizontal: theme.space[2],
                        paddingVertical: theme.space[2],
                        borderBottomColor: theme.color.line,
                        borderBottomWidth: theme.border.width,
                      }}
                    >
                      {estimateBreakdownRows(selectedEstimate, currency).map((row) => (
                        <View
                          key={row.label}
                          style={{
                            flexDirection: 'row',
                            justifyContent: 'space-between',
                            gap: theme.space[2],
                          }}
                        >
                          <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                            {row.label}
                          </Text>
                          <Text style={{ color: theme.color.fg, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                            {row.value}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>

          {onSelectPaymentMethod ? (
            <View testID="rider-request-payment" style={{ gap: theme.space[1] }}>
              <Text
                style={{
                  color: theme.color.fg,
                  ...bodyText(theme),
                  fontSize: theme.font.body * textScale,
                  fontWeight: theme.font.strong,
                }}
              >
                Payment method
              </Text>
              {paymentMethodsLoading ? (
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  Loading payment methods…
                </Text>
              ) : null}
              {!paymentMethodsLoading && paymentMethodsError ? (
                <ErrorRow
                  testID="rider-request-payment-error"
                  message={paymentMethodsError}
                  onRetry={onRetryPaymentMethods}
                  variant="inline"
                  density="compact"
                />
              ) : null}
              {!paymentMethodsLoading && !paymentMethodsError ? (
                <>
                  <PaymentMethodOptionRow
                    testID="rider-request-payment-none"
                    label="No payment method"
                    detail="Request without a saved method"
                    selected={effectivePaymentMethodId === undefined}
                    onPress={() => onSelectPaymentMethod(undefined)}
                  />
                  {paymentMethods.map((method) => (
                    <PaymentMethodOptionRow
                      key={method.id}
                      testID={`rider-request-payment-option-${method.id}`}
                      label={paymentMethodLabel(method)}
                      detail={paymentMethodDetail(method)}
                      badge={method.isDefault ? 'Default' : undefined}
                      selected={effectivePaymentMethodId === method.id}
                      onPress={() => onSelectPaymentMethod(method.id)}
                    />
                  ))}
                  {paymentMethods.length === 0 ? (
                    <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                      No saved payment methods. You can still request a ride.
                    </Text>
                  ) : null}
                </>
              ) : null}
            </View>
          ) : null}

          {promo}
        </ScrollView>

        <View style={{ paddingTop: theme.space[2], paddingBottom: theme.space[3] }}>
          {cancelSuccess ?? (
            <Button
              testID="rider-request"
              label="Confirm ride"
              icon="check"
              onPress={onReview}
              disabled={confirmDisabled}
              textScale={textScale}
            />
          )}
        </View>
      </View>
      {confirmation}
    </ScreenFrame>
  );
}
