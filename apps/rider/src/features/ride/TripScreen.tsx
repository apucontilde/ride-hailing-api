import { Text, View } from 'react-native';
import type { RouteRenderState } from '@poc/mapkit';
import {
  Button,
  ErrorRow,
  MapOverlay,
  SectionHeader,
  StatusChip,
  useTheme,
} from '@poc/ui';
import type { ApiPoint } from '../../services/api';
import type { MapPoint } from '../map/types';
import MapView from '../map/MapView';
import { isUnknownEta, statusLabel } from './state';

export interface TripScreenProps {
  readonly pickup: ApiPoint;
  readonly dropoff: ApiPoint;
  readonly stops: readonly MapPoint[];
  readonly driver?: MapPoint;
  readonly routeState: RouteRenderState;
  readonly status: string | undefined;
  readonly etaSeconds: number | undefined;
  readonly error: string | undefined;
  readonly onChangeDestination: () => void;
  readonly onRetryRoute: () => void;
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
  onChangeDestination,
  onRetryRoute,
}: TripScreenProps) {
  const theme = useTheme();

  return (
    <View testID="rider-trip" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <View style={{ flex: 3 }}>
        <MapView
          testID="rider-trip-map"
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
        {isUnknownEta(etaSeconds) ? (
          <StatusChip testID="rider-eta-unavailable" label="ETA unavailable" tone="neutral" density="compact" />
        ) : null}
      </View>

      <View style={{ flex: 2, padding: theme.space[3], gap: theme.space[2] }}>
        <SectionHeader title="Active trip" eyebrow="ON THE WAY" />
        <View testID="rider-trip-status">
          <Text style={{ color: theme.color.fg, fontSize: theme.font.base }}>{statusLabel(status)}</Text>
        </View>
        {error ? (
          <View style={{ gap: theme.space[2] }}>
            <ErrorRow message={error} />
            <Button testID="rider-route-retry" label="Retry" variant="secondary" onPress={onRetryRoute} />
          </View>
        ) : null}
        <Button
          testID="rider-change-destination"
          label="Change destination"
          variant="secondary"
          onPress={onChangeDestination}
        />
      </View>
    </View>
  );
}
