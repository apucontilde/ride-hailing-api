import { ScrollView, View, useWindowDimensions } from 'react-native';
import type { RouteRenderState } from '@poc/mapkit';
import {
  Button,
  MapOverlay,
  SectionHeader,
  StatusChip,
  useTheme,
} from '@poc/ui';
import type { ApiPoint } from '../../services/api';
import MapView from '../map/MapView';
import { CancelRideControl } from './CancelRideControl';
import { RidePaymentSection, type RidePaymentSectionProps } from '../payments/RidePaymentSection';
import { isUnknownEta, riderStatusCopy } from './state';

export interface MatchingScreenProps {
  readonly pickup: ApiPoint;
  readonly dropoff: ApiPoint;
  readonly routeState: RouteRenderState;
  readonly status: string | undefined;
  readonly etaSeconds: number | undefined;
  readonly error: string | undefined;
  readonly cancelBusy: boolean;
  readonly cancelError: string | undefined;
  readonly onCancel: () => void;
  readonly onRetryRoute: () => void;
  readonly payment?: RidePaymentSectionProps;
}

export default function MatchingScreen({
  pickup,
  dropoff,
  routeState,
  status,
  etaSeconds,
  error,
  cancelBusy,
  cancelError,
  onCancel,
  onRetryRoute,
  payment,
}: MatchingScreenProps) {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  const statusCopy = riderStatusCopy(status, { error, etaSeconds });

  return (
    <View
      testID="rider-matching"
      style={{ flex: 1, flexDirection: portrait ? 'column' : 'row', backgroundColor: theme.color.bg }}
    >
      <View style={{ flex: 58 }}>
        <MapView
          testID="rider-matching-map"
          locatorTestID="rider-map-locator"
          route={routeState}
          pickup={{ ...pickup, label: pickup.label ?? 'Pickup' }}
          dropoff={{ ...dropoff, label: dropoff.label ?? 'Dropoff' }}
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
          backgroundColor: theme.color.surface,
          gap: theme.space[2],
        }}
      >
        <View testID="rider-matching-status">
          <SectionHeader title={statusCopy.primary} eyebrow={statusCopy.eyebrow} />
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: theme.space[2] }}>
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
      </View>
    </View>
  );
}
