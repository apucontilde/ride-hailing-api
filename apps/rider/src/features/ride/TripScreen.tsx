import { ScrollView, Text, View, useWindowDimensions } from 'react-native';
import type { RouteRenderState } from '@poc/mapkit';
import {
  Button,
  MapOverlay,
  SectionHeader,
  StatusChip,
  bodyText,
  useTheme,
} from '@poc/ui';
import type { ApiPoint } from '../../services/api';
import type { MapPoint } from '../map/types';
import MapView from '../map/MapView';
import { CancelRideControl } from './CancelRideControl';
import { RidePaymentSection, type RidePaymentSectionProps } from '../payments/RidePaymentSection';
import { isUnknownEta, riderStatusCopy } from './state';

export interface TripScreenProps {
  readonly pickup: ApiPoint;
  readonly dropoff: ApiPoint;
  readonly stops: readonly MapPoint[];
  readonly driver?: MapPoint;
  readonly routeState: RouteRenderState;
  readonly status: string | undefined;
  readonly etaSeconds: number | undefined;
  readonly error: string | undefined;
  readonly cancelBusy: boolean;
  readonly cancelError: string | undefined;
  readonly onCancel: () => void;
  readonly onChangeDestination: () => void;
  readonly onRetryRoute: () => void;
  readonly payment?: RidePaymentSectionProps;
}

export default function TripScreen({
  pickup,
  dropoff,
  stops,
  driver,
  routeState,
  status,
  etaSeconds,
  error,
  cancelBusy,
  cancelError,
  onCancel,
  onChangeDestination,
  onRetryRoute,
  payment,
}: TripScreenProps) {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  const destinationLabel = dropoff.label ?? 'Destination';
  const statusCopy = riderStatusCopy(status, { error, etaSeconds, destinationLabel });

  return (
    <View
      testID="rider-trip"
      style={{ flex: 1, flexDirection: portrait ? 'column' : 'row', backgroundColor: theme.color.bg }}
    >
      <View style={{ flex: 58 }}>
        <MapView
          testID="rider-trip-map"
          locatorTestID="rider-map-locator"
          route={routeState}
          pickup={{ ...pickup, label: pickup.label ?? 'Pickup' }}
          dropoff={{ ...dropoff, label: dropoff.label ?? 'Dropoff' }}
          driver={driver}
          stops={stops}
          driverMarkerTestID={driver ? 'rider-driver-marker' : undefined}
        />
        {routeState.status === 'estimate' ? (
          <View testID="rider-route-banner">
            <MapOverlay tone="estimate" caption="Estimated · not fully road-routed" density="compact" floating={false} />
          </View>
        ) : null}
        {!error && isUnknownEta(etaSeconds) ? (
          <StatusChip testID="rider-eta-unavailable" label="ETA unavailable" tone="neutral" density="compact" />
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
        <View testID="rider-trip-status">
          <SectionHeader title={statusCopy.primary} eyebrow={statusCopy.eyebrow} />
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: theme.space[2] }}>
          {!error && statusCopy.supporting ? (
            <Text style={{ color: theme.color.muted, ...bodyText(theme) }}>{statusCopy.supporting}</Text>
          ) : null}
          {error ? (
            <View style={{ gap: theme.space[2] }}>
              <Button testID="rider-route-retry" label="Retry" icon="refresh" onPress={onRetryRoute} />
            </View>
          ) : null}
          {payment ? <RidePaymentSection {...payment} /> : null}
          <CancelRideControl
            status={status}
            busy={cancelBusy}
            error={cancelError}
            onCancel={onCancel}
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
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}
