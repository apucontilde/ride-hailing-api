import { SafeAreaView, View } from 'react-native';
import { AppearanceControl, Button, EmptyState, SectionHeader, StatusChip, useTheme } from '@poc/ui';
import type { AppearancePreference } from '@poc/theme';
import type { RouteRenderState } from '@poc/mapkit';
import type { LatLng } from '../../core/model';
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
  readonly pickup?: LatLng;
  readonly dropoff?: LatLng;
  readonly offerActive?: boolean;
  readonly driver?: LatLng;
  readonly nearPickup: boolean;
  readonly onToggle: () => void;
  readonly onRetryRoute: () => void;
  readonly appearancePreference: AppearancePreference;
  readonly onAppearanceChange: (preference: AppearancePreference) => void;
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
  offerActive = false,
  onToggle,
  onRetryRoute,
  appearancePreference,
  onAppearanceChange,
}: OnlineScreenProps) {
  const theme = useTheme();
  const statusLabel = online ? 'Online' : 'Offline';

  return (
    <SafeAreaView testID="driver-online" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <View testID="driver-map" style={{ flex: 1, minHeight: theme.size.touchMin }}>
        <MapView route={route} pickup={pickup} dropoff={dropoff} driver={driver} />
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
              label={busy ? 'Updating…' : online ? 'Go offline' : 'Go online'}
              onPress={onToggle}
              disabled={busy}
              density="comfortable"
            />
          </View>
        </View>
        <AppearanceControl
          value={appearancePreference}
          onChange={onAppearanceChange}
          testID="driver-settings"
          choiceTestIDPrefix="driver-appearance"
        />
        <RouteHonesty
          route={route}
          routeError={routeError}
          etaSeconds={etaSeconds}
          onRetry={onRetryRoute}
          retryable={routeRetryable}
          showEta={etaSeconds !== undefined}
          visible={!offerActive && pickup !== undefined && dropoff !== undefined}
        />
        {nearPickup && online ? <StatusChip label="Near pickup · advisory" tone="quiet" density="compact" /> : null}
        {online ? (
          <EmptyState
            title="Waiting for offers"
            message="Keep the app open. Accept or pass explicitly when an offer arrives."
            variant="compact"
            density="comfortable"
          />
        ) : (
          <EmptyState
            title="You're offline"
            message="Go online to receive ride offers."
            variant="compact"
            density="comfortable"
          />
        )}
      </View>
    </SafeAreaView>
  );
}
