import React from 'react';
import { SafeAreaView, Text, View } from 'react-native';
import { Button, EmptyState, SectionHeader, StatusChip, useTheme } from '@poc/ui';
import { displayPointForRoute, type RouteRenderState } from '@poc/mapkit';
import type { BackgroundNotice } from '../../core/backgroundTracking';
import { onlineWaitingMessage } from '../../core/backgroundTracking';
import type { LatLng, SnappedPoint } from '../../core/model';
import type { RiderCancelledNotice } from '../../core/riderCancelledNotice';
import { DriverRiderCancelledNotice } from '../cancel/CancellationSummary';
import MapView from '../trip/MapView';
import { RouteHonesty } from '../trip/RouteHonesty';

interface OnlineScreenProps {
  readonly online: boolean;
  readonly busy: boolean;
  readonly connection: string;
  readonly route: RouteRenderState;
  readonly routeError?: string;
  readonly routeRetryable?: boolean;
  readonly etaSeconds?: number;
  readonly pickup?: SnappedPoint;
  readonly dropoff?: SnappedPoint;
  readonly offerActive?: boolean;
  readonly driver?: LatLng;
  readonly nearPickup: boolean;
  /** Global arrival-geofence capability; missing/false hides near-pickup copy. */
  readonly arrivalGeofenceEnabled?: boolean;
  readonly backgroundActive?: boolean;
  readonly backgroundNotice?: BackgroundNotice;
  readonly onBackgroundNoticeAction?: () => void;
  readonly riderCancelledNotice?: RiderCancelledNotice;
  readonly onContinueAfterRiderCancelled?: () => void;
  readonly onToggle: () => void;
  readonly onRetryRoute: () => void;
}

export function OnlineScreen({
  online,
  busy,
  connection,
  route,
  routeError,
  routeRetryable,
  etaSeconds,
  pickup,
  dropoff,
  driver,
  nearPickup,
  arrivalGeofenceEnabled = false,
  offerActive = false,
  backgroundActive = false,
  backgroundNotice,
  onBackgroundNoticeAction,
  riderCancelledNotice,
  onContinueAfterRiderCancelled,
  onToggle,
  onRetryRoute,
}: OnlineScreenProps) {
  const theme = useTheme();
  const routeStatus = route.status;
  const displayPickup = React.useMemo(
    () => (pickup ? displayPointForRoute(pickup, pickup, { status: routeStatus }) : undefined),
    [pickup, routeStatus],
  );
  const displayDropoff = React.useMemo(
    () => (dropoff ? displayPointForRoute(dropoff, dropoff, { status: routeStatus }) : undefined),
    [dropoff, routeStatus],
  );
  const statusLabel = online ? 'Online' : 'Offline';
  const toggleLabel = busy ? 'Updating…' : online ? 'Go offline' : 'Go online';
  const toggleIcon = online ? 'power' : 'play';
  const toggleVariant = online ? 'danger' : 'primary';

  return (
    <SafeAreaView testID="driver-online" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <View testID="driver-map" style={{ flex: 1, minHeight: theme.size.touchMin }}>
        <MapView
          route={route}
          pickup={displayPickup}
          dropoff={displayDropoff}
          driver={driver}
          locatorTestID="driver-map-locator"
        />
      </View>
      <View style={{ gap: theme.space[3], padding: theme.space[3], backgroundColor: theme.color.bg }}>
        <View style={{ gap: theme.space[2] }}>
          <SectionHeader
            title={statusLabel}
            eyebrow="ONLINE · OFFERS"
            trailing={<StatusChip label={connection} tone="quiet" density="compact" />}
            density="comfortable"
          />
          <View testID="driver-online-toggle">
            <Button
              label={toggleLabel}
              icon={toggleIcon}
              variant={toggleVariant}
              onPress={onToggle}
              disabled={busy}
              density="comfortable"
            />
          </View>
          {riderCancelledNotice && onContinueAfterRiderCancelled ? (
            <DriverRiderCancelledNotice
              notice={riderCancelledNotice}
              onContinue={onContinueAfterRiderCancelled}
            />
          ) : null}
          {online && backgroundNotice ? (
            <View
              accessible
              accessibilityLiveRegion="polite"
              style={{
                gap: theme.space[2],
                padding: theme.space[3],
                borderRadius: theme.radius.md,
                borderWidth: theme.border.width,
                borderColor: theme.color.line,
                backgroundColor: theme.color.surface,
              }}
            >
              <Text style={{ color: theme.color.fg, fontSize: theme.font.body, fontWeight: theme.font.strong }}>
                {backgroundNotice.title}
              </Text>
              <Text style={{ color: theme.color.muted, fontSize: theme.font.meta }}>
                {backgroundNotice.message}
              </Text>
              {backgroundNotice.actionLabel && onBackgroundNoticeAction ? (
                <Button
                  label={backgroundNotice.actionLabel}
                  onPress={onBackgroundNoticeAction}
                  variant="secondary"
                  density="compact"
                />
              ) : null}
            </View>
          ) : null}
        </View>
        <RouteHonesty
          route={route}
          routeError={routeError}
          etaSeconds={etaSeconds}
          onRetry={onRetryRoute}
          retryable={routeRetryable}
          showEta={etaSeconds !== undefined}
          visible={!offerActive && pickup !== undefined && dropoff !== undefined}
        />
        {arrivalGeofenceEnabled && nearPickup && online ? (
          <StatusChip label="Near pickup · advisory" tone="quiet" density="compact" />
        ) : null}
        {online ? (
          <EmptyState
            title="Waiting for offers"
            message={onlineWaitingMessage(backgroundActive)}
            icon="inbox"
            variant="compact"
            density="comfortable"
          />
        ) : (
          <EmptyState
            title="You're offline"
            message="Go online to receive ride offers."
            icon="power"
            variant="compact"
            density="comfortable"
          />
        )}
      </View>
    </SafeAreaView>
  );
}
