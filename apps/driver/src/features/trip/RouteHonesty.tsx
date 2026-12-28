import { View } from 'react-native';
import { ErrorRow, MapOverlay, StatusChip, useTheme } from '@poc/ui';
import type { RouteRenderState } from '@poc/mapkit';
import { ESTIMATE_ROUTE_CAPTION, etaLabel, isUnknownEta } from '../../core/honesty';

interface RouteHonestyProps {
  readonly route: RouteRenderState;
  readonly routeError?: string;
  readonly etaSeconds?: number;
  readonly onRetry: () => void;
  /** No endpoints yet means nothing to be honest about: render no route UI. */
  readonly visible?: boolean;
  readonly showEta?: boolean;
  readonly retryable?: boolean;
}

export function RouteHonesty({ route, routeError, etaSeconds, onRetry, visible = true, showEta = true, retryable = true }: RouteHonestyProps) {
  const theme = useTheme();
  if (!visible) return null;
  return (
    <View style={{ gap: theme.space[2] }}>
      {route.status === 'estimate' ? (
        <View testID="driver-route-banner">
          <MapOverlay tone="estimate" caption={ESTIMATE_ROUTE_CAPTION} floating={false} density="compact" />
        </View>
      ) : null}
      {route.status === 'error' ? (
        <View testID="driver-route-retry">
          <ErrorRow
            message={routeError ?? 'Route unavailable.'}
            onRetry={retryable ? onRetry : undefined}
            retryLabel="Retry"
            density="compact"
          />
        </View>
      ) : null}
      {showEta ? (
        isUnknownEta(etaSeconds) ? (
          <View testID="driver-eta-unavailable">
            <StatusChip label={etaLabel(etaSeconds)} tone="quiet" density="compact" />
          </View>
        ) : (
          <StatusChip label={etaLabel(etaSeconds)} tone="accent" density="compact" />
        )
      ) : null}
    </View>
  );
}
