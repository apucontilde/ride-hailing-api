import { View } from 'react-native';
import { Button, SectionHeader, Sheet, StatusChip, useTheme } from '@poc/ui';
import type { RouteRenderState } from '@poc/mapkit';
import type { DriverStage, LatLng, RideSnapshot } from '../../core/model';
import MapView from './MapView';
import { RouteHonesty } from './RouteHonesty';

interface TripScreenProps {
  readonly stage: Exclude<DriverStage, 'none'>;
  readonly ride: RideSnapshot | null;
  readonly route: RouteRenderState;
  readonly routeError?: string;
  readonly etaSeconds?: number;
  readonly driver?: LatLng;
  readonly busy: boolean;
  readonly onStart: () => void;
  readonly onComplete: () => void;
  readonly onRetryRoute: () => void;
}

function stageText(stage: Exclude<DriverStage, 'none'>): string {
  switch (stage) {
    case 'enroute': return 'ACCEPTED · EN ROUTE TO PICKUP';
    case 'arrived': return 'DRIVER ARRIVED';
    case 'in_progress': return 'IN PROGRESS';
    case 'completed': return 'COMPLETED';
  }
}

/** Glanceable trip card; arrival is never a button — the server geofence owns it. */
export function TripScreen({
  stage,
  ride,
  route,
  routeError,
  etaSeconds,
  driver,
  busy,
  onStart,
  onComplete,
  onRetryRoute,
}: TripScreenProps) {
  const theme = useTheme();
  return (
    <View
      testID="driver-trip"
      style={{ flex: 1, backgroundColor: theme.color.bg }}
    >
      <View testID="driver-map" style={{ flex: 1 }}>
        <MapView route={route} pickup={ride?.pickup} dropoff={ride?.dropoff} driver={driver} />
      </View>
      <View
        style={{
          gap: theme.space[3],
          padding: theme.space[3],
          backgroundColor: theme.color.bg,
          borderTopWidth: theme.border.width,
          borderTopColor: theme.color.line,
        }}
      >
        <SectionHeader
          title={stageText(stage)}
          eyebrow="TRIP"
          trailing={<StatusChip label={stage === 'arrived' ? 'Server geofence' : ride?.status ?? 'active'} tone="accent" density="compact" />}
          density="comfortable"
        />
        <View testID="driver-trip-stage">
          <StatusChip label={stageText(stage)} tone="accent" density="comfortable" />
        </View>
        <Sheet title={ride?.pickupAddress ?? 'Pickup'} eyebrow="PICKUP" density="comfortable" variant="flat">
          <StatusChip label={ride?.dropoffAddress ?? 'Dropoff'} tone="neutral" density="compact" />
        </Sheet>
        <RouteHonesty
          route={route}
          routeError={routeError}
          etaSeconds={etaSeconds}
          onRetry={onRetryRoute}
          visible={ride?.pickup !== undefined && ride?.dropoff !== undefined}
        />
        {stage === 'arrived' ? (
          <View testID="driver-trip-start">
            <Button label={busy ? 'Starting…' : 'Start trip'} onPress={onStart} disabled={busy} density="comfortable" />
          </View>
        ) : null}
        {stage === 'in_progress' ? (
          <View testID="driver-trip-complete">
            <Button label={busy ? 'Completing…' : 'Complete trip'} onPress={onComplete} disabled={busy} density="comfortable" />
          </View>
        ) : null}
      </View>
    </View>
  );
}
