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
import MapView from '../map/MapView';
import { isUnknownEta, statusLabel } from './state';

export interface MatchingScreenProps {
  readonly pickup: ApiPoint;
  readonly dropoff: ApiPoint;
  readonly routeState: RouteRenderState;
  readonly status: string | undefined;
  readonly etaSeconds: number | undefined;
  readonly error: string | undefined;
  readonly onRetryRoute: () => void;
}

export default function MatchingScreen({
  pickup,
  dropoff,
  routeState,
  status,
  etaSeconds,
  error,
  onRetryRoute,
}: MatchingScreenProps) {
  const theme = useTheme();

  return (
    <View testID="rider-matching" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <View style={{ flex: 3 }}>
        <MapView
          testID="rider-matching-map"
          route={routeState}
          pickup={{ ...pickup, label: pickup.label ?? 'Pickup' }}
          dropoff={{ ...dropoff, label: dropoff.label ?? 'Dropoff' }}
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
        <SectionHeader title="Scanning nearby drivers…" eyebrow="FINDING A DRIVER" />
        <View testID="rider-matching-status">
          <Text style={{ color: theme.color.fg, fontSize: theme.font.base }}>{statusLabel(status)}</Text>
        </View>
        {error ? (
          <View style={{ gap: theme.space[2] }}>
            <ErrorRow message={error} />
            <Button testID="rider-route-retry" label="Retry" variant="secondary" onPress={onRetryRoute} />
          </View>
        ) : null}
      </View>
    </View>
  );
}
