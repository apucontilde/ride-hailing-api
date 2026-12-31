import { useMemo, type ReactNode } from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import type { ModelRide } from '@ride-hailing/api-client';
import type { RouteRenderState, SnapPair } from '@poc/mapkit';
import {
  Button,
  MapOverlay,
  StatusChip,
  useTheme,
} from '@poc/ui';
import type { ApiPoint } from '../../services/api';
import { LiveStatusHeader } from '../a11y/LiveStatusHeader';
import { ScreenFrame } from '../a11y/ScreenFrame';
import { useTextScale } from '../a11y/textScale';
import type { MapPoint } from '../map/types';
import MapView from '../map/MapView';
import { CancelRideControl, type CancelRideConfirmInput } from './CancelRideControl';
import type { CancellationSubmitOutcome } from './cancelFlow';
import { RidePaymentSection, type RidePaymentSectionProps } from '../payments/RidePaymentSection';
import { resolveTripDisplayMarkers } from './displayRouteMarkers';
import { isUnknownEta, riderStatusCopy } from './state';
import {
  parseRiderRideEndpointSnaps,
  parseRiderStops,
  type RideStopInput,
} from './stops';
import { useArrivalGeofenceCapability } from './useArrivalGeofenceCapability';

export interface TripScreenProps {
  readonly pickup: ApiPoint;
  readonly dropoff: ApiPoint;
  /** Pending intermediate stop markers only; the destination renders once as dropoff. */
  readonly markerStops: readonly MapPoint[];
  /** Authoritative ride snapshot carrying additive endpoint snapped fields. */
  readonly ride?: ModelRide | null;
  /** Authoritative ride stop rows carrying additive snapped fields. */
  readonly rideStops?: readonly RideStopInput[] | null;
  /** Optional flat snapped endpoint pairs when no full ride snapshot is supplied. */
  readonly pickupSnap?: SnapPair | null;
  readonly dropoffSnap?: SnapPair | null;
  readonly driver?: MapPoint;
  readonly routeState: RouteRenderState;
  readonly rideId?: string | undefined;
  readonly status: string | undefined;
  readonly etaSeconds: number | undefined;
  readonly error: string | undefined;
  readonly cancelBusy: boolean;
  readonly cancelError: string | undefined;
  readonly onConfirmCancel: (input: CancelRideConfirmInput) => Promise<CancellationSubmitOutcome>;
  readonly onRefreshRide?: (() => void) | undefined;
  readonly onChangeDestination: () => void;
  readonly onRetryRoute: () => void;
  readonly payment?: RidePaymentSectionProps;
  readonly promo?: ReactNode;
}

function snapSource(
  ride: ModelRide | null | undefined,
  pickupSnap: SnapPair | null | undefined,
  dropoffSnap: SnapPair | null | undefined,
): unknown {
  if (!pickupSnap && !dropoffSnap) return ride ?? undefined;
  const base = typeof ride === 'object' && ride !== null
    ? { ...(ride as unknown as Record<string, unknown>) }
    : {};
  if (pickupSnap) {
    base.pickup_snapped_lat = pickupSnap.snappedLat;
    base.pickup_snapped_lng = pickupSnap.snappedLng;
  }
  if (dropoffSnap) {
    base.dropoff_snapped_lat = dropoffSnap.snappedLat;
    base.dropoff_snapped_lng = dropoffSnap.snappedLng;
  }
  return base;
}

export default function TripScreen({
  pickup,
  dropoff,
  markerStops,
  ride,
  rideStops,
  pickupSnap,
  dropoffSnap,
  driver,
  routeState,
  rideId,
  status,
  etaSeconds,
  error,
  cancelBusy,
  cancelError,
  onConfirmCancel,
  onRefreshRide,
  onChangeDestination,
  onRetryRoute,
  payment,
  promo,
}: TripScreenProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  const destinationLabel = dropoff.label ?? 'Destination';
  const arrivalGeofenceEnabled = useArrivalGeofenceCapability();
  const statusCopy = riderStatusCopy(status, {
    error,
    etaSeconds,
    destinationLabel,
    arrivalGeofenceEnabled,
  });
  const rideSource = snapSource(ride, pickupSnap, dropoffSnap);
  // Memoize on the resolved raw/snap/stop/route contents so unrelated parent
  // re-renders keep stable MapView marker props.
  const displayKey = JSON.stringify([
    pickup.lat,
    pickup.lng,
    pickup.label ?? 'Pickup',
    dropoff.lat,
    dropoff.lng,
    dropoff.label ?? 'Destination',
    routeState.status,
    parseRiderRideEndpointSnaps(rideSource),
    parseRiderStops(rideStops),
  ]);
  const display = useMemo(() => resolveTripDisplayMarkers({
    pickup: { ...pickup, label: pickup.label ?? 'Pickup' },
    dropoff: { ...dropoff, label: dropoff.label ?? 'Destination' },
    ride: rideSource,
    stops: rideStops,
    route: routeState,
  }), [displayKey]);
  const displayStops = rideStops !== undefined ? display.stops : markerStops;

  return (
    <ScreenFrame
      testID="rider-trip"
      keyboard={false}
      style={{ flexDirection: portrait ? 'column' : 'row' }}
    >
      <View style={{ flex: 58 }}>
        <MapView
          testID="rider-trip-map"
          locatorTestID="rider-map-locator"
          route={routeState}
          pickup={display.pickup}
          dropoff={display.dropoff}
          driver={driver}
          stops={displayStops}
          driverMarkerTestID={driver ? 'rider-driver-marker' : undefined}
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
        {!error && isUnknownEta(etaSeconds) ? (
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
        <LiveStatusHeader testID="rider-trip-status" copy={statusCopy} textScale={textScale} />
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: theme.space[2] }}>
          {error ? (
            <View style={{ gap: theme.space[2] }}>
              <Button
                testID="rider-route-retry"
                label="Retry"
                icon="refresh"
                onPress={onRetryRoute}
                textScale={textScale}
              />
            </View>
          ) : null}
          {payment ? <RidePaymentSection {...payment} /> : null}
          {promo}
          <CancelRideControl
            rideId={rideId}
            status={status}
            busy={cancelBusy}
            error={cancelError}
            onConfirmCancel={onConfirmCancel}
            onRefreshRide={onRefreshRide}
          />
        </ScrollView>
        {!error ? (
          <View style={{ paddingTop: theme.space[2], paddingBottom: theme.space[3] }}>
            <Button
              testID="rider-change-destination"
              label="Change destination"
              icon="route"
              variant="secondary"
              onPress={onChangeDestination}
              textScale={textScale}
            />
          </View>
        ) : null}
      </View>
    </ScreenFrame>
  );
}
