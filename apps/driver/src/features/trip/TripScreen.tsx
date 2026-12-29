import React from 'react';
import { SafeAreaView, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import {
  Button,
  Icon,
  Sheet,
  TripStateRail,
  bodyText,
  useTheme,
  type TripStateRailStage,
} from '@poc/ui';
import type { RouteRenderState } from '@poc/mapkit';
import type { DriverStage, LatLng, RideSnapshot } from '../../core/model';
import { canMarkArrivedManually } from '../../core/stage';
import MapView from './MapView';
import { RouteHonesty } from './RouteHonesty';

interface TripScreenProps {
  readonly stage: Exclude<DriverStage, 'none' | 'completed'>;
  readonly ride: RideSnapshot | null;
  readonly route: RouteRenderState;
  readonly routeError?: string;
  readonly routeRetryable?: boolean;
  readonly etaSeconds?: number;
  readonly driver?: LatLng;
  readonly nearPickup: boolean;
  /** Global GET /api/v1/version features.arrival_geofence.enabled capability. */
  readonly arrivalGeofenceEnabled: boolean;
  readonly busy: boolean;
  readonly onStart: () => void;
  readonly onComplete: () => void;
  readonly onMarkArrived: () => void;
  readonly onLocationStatus: () => void;
  readonly onRetryRoute: () => void;
  /** Present only while the server preview permits driver cancellation in this stage. */
  readonly onOpenCancel?: () => void;
}

/**
 * Glanceable trip card. Arrival is server-owned: when the global geofence
 * capability is on, only server `driver_arrived` advances the stage. When it
 * is off, the explicit manual arrival action calls the server status endpoint
 * (no optimistic stage jump).
 */
export function TripScreen({
  stage,
  ride,
  route,
  routeError,
  routeRetryable,
  etaSeconds,
  driver,
  nearPickup,
  arrivalGeofenceEnabled,
  busy,
  onStart,
  onComplete,
  onMarkArrived,
  onLocationStatus,
  onRetryRoute,
  onOpenCancel,
}: TripScreenProps) {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  const railStage: TripStateRailStage = stage;
  const stageTestID = `driver-trip-stage-${stage === 'in_progress' ? 'in-progress' : stage}`;

  return (
    <SafeAreaView
      testID="driver-trip"
      style={{ flex: 1, backgroundColor: theme.color.bg }}
    >
      <View
        style={{
          flex: 1,
          flexDirection: portrait ? 'column' : 'row',
          backgroundColor: theme.color.bg,
        }}
      >
        <View testID="driver-map" style={{ flex: 58, minHeight: theme.size.touchMin }}>
          <MapView
            route={route}
            pickup={ride?.pickup}
            dropoff={ride?.dropoff}
            driver={driver}
            locatorTestID="driver-map-locator"
          />
        </View>
        <View
          style={{
            flex: 42,
            minWidth: portrait ? undefined : theme.size.touchMin * 6,
            backgroundColor: theme.color.surface,
            borderTopWidth: portrait ? theme.border.width : 0,
            borderLeftWidth: portrait ? 0 : theme.border.width,
            borderColor: theme.color.line,
          }}
        >
          <ScrollView
            style={{ flex: 1 }}
            contentContainerStyle={{
              gap: theme.space[2],
              padding: theme.space[3],
              paddingBottom: 0,
            }}
          >
            <View testID="driver-trip-stage">
              <TripStateRail stage={railStage} testID={stageTestID} mode="driver" />
            </View>
            {arrivalGeofenceEnabled && nearPickup && (stage === 'enroute' || stage === 'arrived') ? (
              <Text
                testID="driver-trip-near-pickup"
                style={{ color: theme.color.muted, ...bodyText(theme) }}
              >
                Near pickup · advisory; arrival is confirmed by the server.
              </Text>
            ) : null}
            <Sheet density="comfortable" variant="flat">
              <View style={{ gap: theme.space[2] }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
                  <Icon name="circle-dot" size={theme.font.heading} color={theme.color.action} />
                  <Text style={{ color: theme.color.muted, ...bodyText(theme), flex: 1 }}>
                    Pickup · {ride?.pickupAddress ?? 'Pickup unavailable'}
                  </Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
                  <Icon name="map-pin" size={theme.font.heading} color={theme.color.muted} />
                  <Text style={{ color: theme.color.muted, ...bodyText(theme), flex: 1 }}>
                    Dropoff · {ride?.dropoffAddress ?? 'Dropoff unavailable'}
                  </Text>
                </View>
              </View>
            </Sheet>
            <RouteHonesty
              route={route}
              routeError={routeError}
              etaSeconds={etaSeconds}
              onRetry={onRetryRoute}
              retryable={routeRetryable}
              visible={ride?.pickup !== undefined && ride?.dropoff !== undefined}
            />
          </ScrollView>

          <View
            style={{
              gap: theme.space[2],
              padding: theme.space[3],
              paddingTop: theme.space[2],
              backgroundColor: theme.color.surface,
              borderTopWidth: theme.border.width,
              borderTopColor: theme.color.line,
            }}
          >
            {stage === 'enroute' ? (
              <>
                <View testID="driver-trip-location-status">
                  <Button
                    label={busy ? 'Refreshing…' : 'Refresh location'}
                    icon="refresh"
                    onPress={onLocationStatus}
                    variant="secondary"
                    disabled={busy}
                    density="comfortable"
                  />
                </View>
                {canMarkArrivedManually(stage, arrivalGeofenceEnabled) ? (
                  <View testID="driver-trip-mark-arrived">
                    <Button
                      label={busy ? 'Marking arrived…' : 'Mark arrived'}
                      icon="check"
                      onPress={onMarkArrived}
                      disabled={busy}
                      density="comfortable"
                    />
                  </View>
                ) : null}
              </>
            ) : null}
            {stage === 'arrived' ? (
              <View testID="driver-trip-start">
                <Button
                  label={busy ? 'Starting…' : 'Start trip'}
                  icon="play"
                  onPress={onStart}
                  disabled={busy}
                  density="comfortable"
                />
              </View>
            ) : null}
            {stage === 'in_progress' ? (
              <View testID="driver-trip-complete">
                <Button
                  label={busy ? 'Completing…' : 'Complete trip'}
                  icon="flag"
                  onPress={onComplete}
                  disabled={busy}
                  density="comfortable"
                />
              </View>
            ) : null}
            {onOpenCancel && (stage === 'enroute' || stage === 'arrived') ? (
              <View testID="driver-cancel-open">
                <Button
                  label="Cancel ride"
                  icon="x"
                  onPress={onOpenCancel}
                  variant="quiet"
                  disabled={busy}
                  density="comfortable"
                />
              </View>
            ) : null}
          </View>
        </View>
      </View>
    </SafeAreaView>
  );
}
