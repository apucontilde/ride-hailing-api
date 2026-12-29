import type { ReactNode } from 'react';
import { ScrollView, View, useWindowDimensions } from 'react-native';
import type { RouteRenderState } from '@poc/mapkit';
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
import MapView from '../map/MapView';
import { CancelRideControl, type CancelRideConfirmInput } from './CancelRideControl';
import type { CancellationSubmitOutcome } from './cancelFlow';
import { RidePaymentSection, type RidePaymentSectionProps } from '../payments/RidePaymentSection';
import { isUnknownEta, riderStatusCopy } from './state';

export interface MatchingScreenProps {
  readonly pickup: ApiPoint;
  readonly dropoff: ApiPoint;
  readonly routeState: RouteRenderState;
  readonly rideId?: string | undefined;
  readonly status: string | undefined;
  readonly etaSeconds: number | undefined;
  readonly error: string | undefined;
  readonly cancelBusy: boolean;
  readonly cancelError: string | undefined;
  readonly onConfirmCancel: (input: CancelRideConfirmInput) => Promise<CancellationSubmitOutcome>;
  readonly onRefreshRide?: (() => void) | undefined;
  readonly onRetryRoute: () => void;
  readonly payment?: RidePaymentSectionProps;
  readonly promo?: ReactNode;
}

export default function MatchingScreen({
  pickup,
  dropoff,
  routeState,
  rideId,
  status,
  etaSeconds,
  error,
  cancelBusy,
  cancelError,
  onConfirmCancel,
  onRefreshRide,
  onRetryRoute,
  payment,
  promo,
}: MatchingScreenProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  const statusCopy = riderStatusCopy(status, { error, etaSeconds });

  return (
    <ScreenFrame
      testID="rider-matching"
      keyboard={false}
      style={{ flexDirection: portrait ? 'column' : 'row' }}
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
          backgroundColor: theme.color.surface,
          gap: theme.space[2],
        }}
      >
        <LiveStatusHeader testID="rider-matching-status" copy={statusCopy} textScale={textScale} />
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
      </View>
    </ScreenFrame>
  );
}
