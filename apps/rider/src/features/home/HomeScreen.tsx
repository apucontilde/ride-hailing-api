import {
  useEffect,
  useMemo,
  useRef,
  type ComponentRef,
  type ReactNode,
} from 'react';
import * as ReactNative from 'react-native';
import { Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import type { HandlerEstimate } from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import {
  bodyText,
  metaText,
  numericText,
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
import {
  parseRouteWaypoints,
  resolveRouteDisplayMarkers,
  type RouteWaypoint,
} from '../ride/displayRouteMarkers';
import { routeSummaryText } from '../ride/routeSummary';
import { etaLabel, isUnknownEta } from '../ride/state';
import { itineraryStopKeys, RIDE_MAX_STOPS } from '../ride/itinerary';
import MapView from '../map/MapView';
import {
  AUTO_REQUEST_PAYMENT_SELECTION,
  resolveRequestPayment,
  type RequestPaymentSelection,
  type RiderPaymentMethodView,
} from '../payments/payments';
import { RequestPaymentControl } from './RequestPaymentControl';
import { formatNearbyDriversTimer } from './nearbyDrivers';
import type { NearbyDriversState } from './useNearbyDrivers';

export type RiderLocationStatus = 'idle' | 'loading' | 'ready' | 'denied' | 'error';

export interface HomeScreenProps {
  readonly pickup: ApiPoint | null;
  readonly dropoff: ApiPoint | null;
  readonly stops?: readonly ApiPoint[];
  /** Additive quote route `snapped_waypoints` in pickup → stops → dropoff order. */
  readonly snappedWaypoints?: readonly RouteWaypoint[] | null;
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
  readonly requestError?: string | undefined;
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
  readonly onSelectTier: (tierId: string) => void;
  readonly onRetryQuote: () => void;
  readonly onReview: () => void;
  readonly paymentMethods?: readonly RiderPaymentMethodView[];
  readonly paymentMethodsLoading?: boolean;
  readonly paymentMethodsError?: string | undefined;
  readonly paymentSelection?: RequestPaymentSelection;
  readonly onSelectPayment?: (selection: RequestPaymentSelection) => void;
  readonly onRetryPaymentMethods?: (() => void) | undefined;
  readonly promo?: ReactNode;
  readonly cancelSuccess?: ReactNode;
  readonly driverCancelledNotice?: ReactNode;
  readonly confirmation?: ReactNode;
  readonly itineraryEditorOpen?: boolean;
  readonly itineraryEditor?: ReactNode;
}

const NO_NEARBY_DRIVERS: NearbyDriversState = {
  status: 'idle',
  count: undefined,
  error: undefined,
  refreshInSeconds: 10,
};

export default function HomeScreen({
  pickup,
  dropoff,
  stops = [],
  snappedWaypoints = [],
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
  requestError,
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
  onSelectTier,
  onRetryQuote,
  onReview,
  paymentMethods = [],
  paymentMethodsLoading = false,
  paymentMethodsError,
  paymentSelection = AUTO_REQUEST_PAYMENT_SELECTION,
  onSelectPayment,
  onRetryPaymentMethods,
  promo,
  cancelSuccess,
  driverCancelledNotice,
  confirmation,
  itineraryEditorOpen = false,
  itineraryEditor,
}: HomeScreenProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const addStopFocusRef = useRef<ComponentRef<typeof View> | null>(null);
  const dropoffFocusRef = useRef<ComponentRef<typeof Pressable> | null>(null);
  const editorWasOpenRef = useRef(false);

  useEffect(() => {
    if (itineraryEditorOpen) {
      editorWasOpenRef.current = true;
      return;
    }
    if (!editorWasOpenRef.current) return;
    editorWasOpenRef.current = false;
    const targetTestID = dropoff !== null ? 'rider-stop-add' : 'rider-dropoff';
    if (typeof document !== 'undefined') {
      const element = document.querySelector<HTMLElement>(`[data-testid="${targetTestID}"]`);
      const focusable = element?.closest<HTMLElement>('button, [tabindex]') ?? element;
      focusable?.focus?.();
      return;
    }
    const targetRef = targetTestID === 'rider-stop-add'
      ? addStopFocusRef.current
      : dropoffFocusRef.current;
    const accessibilityInfo = (
      ReactNative as unknown as {
        AccessibilityInfo?: { setAccessibilityFocus?: (tag: number) => void };
      }
    ).AccessibilityInfo;
    const findNodeHandle = (
      ReactNative as unknown as {
        findNodeHandle?: (component: unknown) => number | null;
      }
    ).findNodeHandle;
    if (targetRef && accessibilityInfo?.setAccessibilityFocus && findNodeHandle) {
      const handle = findNodeHandle(targetRef);
      if (handle !== null && handle !== undefined) {
        accessibilityInfo.setAccessibilityFocus(handle);
      }
    }
  }, [itineraryEditorOpen, dropoff]);
  const resolvedRequestPayment = resolveRequestPayment(
    paymentSelection,
    paymentMethods,
    { loading: paymentMethodsLoading, error: paymentMethodsError },
  );
  const paymentBlocked = onSelectPayment !== undefined
    && (paymentMethodsLoading || resolvedRequestPayment === undefined);
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  const estimateEta = etaLabel(etaSeconds);
  const etaKnown = !isUnknownEta(etaSeconds);
  const hasEndpoints = pickup !== null && dropoff !== null;
  const pickupLabel = pickup?.label ?? (pickup ? 'Current location' : 'Choose pickup');
  const dropoffLabel = dropoff?.label ?? 'Where to?';
  // Map markers resolve to the quote route's road-snapped waypoints while the
  // draft labels/addresses and raw request inputs above stay raw. Memoize on
  // the raw/waypoint/route-status contents so unrelated Home renders (nearby
  // timer, loading flags) keep stable MapView marker props.
  const displayKey = JSON.stringify([
    pickup ? [pickup.lat, pickup.lng, pickup.label ?? 'Pickup'] : null,
    dropoff ? [dropoff.lat, dropoff.lng, dropoff.label ?? 'Destination'] : null,
    stops.map((stop) => [stop.lat, stop.lng, stop.label]),
    routeState.status,
    parseRouteWaypoints(snappedWaypoints),
  ]);
  const display = useMemo(() => resolveRouteDisplayMarkers({
    pickup: pickup ? { ...pickup, label: pickup.label ?? 'Pickup' } : undefined,
    dropoff: dropoff ? { ...dropoff, label: dropoff.label ?? 'Destination' } : undefined,
    stops,
    route: routeState,
    waypoints: snappedWaypoints,
  }), [displayKey]);
  const stopKeys = itineraryStopKeys(stops);
  const nearbyNotice = nearbyDrivers.status === 'ready' && nearbyDrivers.count !== undefined
    ? nearbyDrivers.count === 0
      ? 'No nearby drivers'
      : 'Nearby drivers available'
    : nearbyDrivers.status === 'error'
      ? nearbyDrivers.error ?? 'Nearby drivers unavailable'
      : 'Loading nearby drivers…';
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
    || confirmation !== undefined
    || itineraryEditorOpen
    || paymentBlocked;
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
    >
      <View
        importantForAccessibility={itineraryEditorOpen ? 'no-hide-descendants' : 'auto'}
        aria-hidden={itineraryEditorOpen ? true : undefined}
        style={{ flex: 1, flexDirection: portrait ? 'column' : 'row' }}
      >
      <View style={{ flex: 58 }}>
        <MapView
          testID="rider-home-map"
          locatorTestID="rider-map-locator"
          route={routeState}
          pickup={display.pickup}
          dropoff={display.dropoff}
          stops={dropoff !== null ? display.stops : []}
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
          {driverCancelledNotice}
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
              ref={dropoffFocusRef}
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
                  Destination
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
                label="Swap pickup and destination"
                variant="quiet"
                density="compact"
                onPress={onSwap}
                disabled={pickup === null || dropoff === null}
                textScale={textScale}
              />
            </View>
          ) : null}

          {dropoff !== null ? (
            <View testID="rider-stops" style={{ gap: theme.space[1] }}>
              {stops.map((stop, index) => (
                <View
                  key={stopKeys[index]}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
                >
                  <Icon name="map-pin" size={Math.round(theme.font.body * textScale)} color={theme.color.muted} />
                  <Text style={{ flex: 1, color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                    {stop.label ?? `Stop ${index + 1}`}
                  </Text>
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
                <View ref={addStopFocusRef}>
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
                </View>
              ) : null}
            </View>
          ) : null}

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
            <View
              testID="rider-nearby-drivers"
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: theme.space[2],
              }}
            >
              {nearbyDrivers.status === 'error' ? (
                <Text
                  accessibilityLiveRegion="polite"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    color: theme.color.fg,
                    ...bodyText(theme),
                    fontSize: theme.font.body * textScale,
                  }}
                >
                  {nearbyNotice}
                </Text>
              ) : nearbyDrivers.status === 'ready' ? (
                <Text
                  style={{
                    flex: 1,
                    minWidth: 0,
                    color: theme.color.fg,
                    ...bodyText(theme),
                    fontSize: theme.font.body * textScale,
                  }}
                >
                  {nearbyNotice}
                </Text>
              ) : (
                <Text
                  style={{
                    flex: 1,
                    minWidth: 0,
                    color: theme.color.muted,
                    ...metaText(theme),
                    fontSize: theme.font.meta * textScale,
                  }}
                >
                  {nearbyNotice}
                </Text>
              )}
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  flexShrink: 0,
                  gap: theme.space[1],
                }}
              >
                <IconButton
                  testID="rider-nearby-drivers-retry"
                  name="refresh"
                  accessibilityLabel="Refresh nearby drivers"
                  accessibilityHint="Refreshes nearby drivers. Automatic refresh runs every 10 seconds."
                  accessibilityState={{ busy: nearbyDrivers.status === 'loading' }}
                  variant="quiet"
                  density="compact"
                  size={Math.round(theme.size.marker * Math.min(textScale, 1.25))}
                  onPress={onRetryNearbyDrivers}
                  disabled={!onRetryNearbyDrivers}
                  textScale={textScale}
                />
                <Text
                  testID="rider-nearby-drivers-timer"
                  accessibilityElementsHidden
                  importantForAccessibility="no"
                  style={{
                    color: theme.color.muted,
                    ...metaText(theme),
                    fontSize: theme.font.meta * textScale,
                    ...numericText(theme),
                  }}
                >
                  {formatNearbyDriversTimer(nearbyDrivers.refreshInSeconds)}
                </Text>
              </View>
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

          {requestError ? (
            <ErrorRow
              testID="rider-request-error"
              message={requestError}
              variant="banner"
            />
          ) : null}
          {!itineraryEditorOpen && quoteError ? (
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
          {!itineraryEditorOpen && loading ? (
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

          {onSelectPayment ? (
            <RequestPaymentControl
              selection={paymentSelection}
              methods={paymentMethods}
              loading={paymentMethodsLoading}
              error={paymentMethodsError}
              onSelect={onSelectPayment}
              onRetry={onRetryPaymentMethods}
            />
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
      </View>
      {confirmation}
      {itineraryEditor}
    </ScreenFrame>
  );
}
