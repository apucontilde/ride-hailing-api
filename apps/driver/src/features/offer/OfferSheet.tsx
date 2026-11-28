import { View } from 'react-native';
import { Button, Sheet, StatusChip, TierRow, useTheme } from '@poc/ui';
import type { RouteRenderState } from '@poc/mapkit';
import { formatCountdown } from '../../core/offer';
import { formatRideAmount } from '../../core/honesty';
import type { OfferDetails } from '../../core/model';
import { RouteHonesty } from '../trip/RouteHonesty';

interface OfferSheetProps {
  readonly offer: OfferDetails;
  readonly secondsRemaining?: number;
  readonly route: RouteRenderState;
  readonly routeError?: string;
  readonly busy: boolean;
  readonly onAccept: () => void;
  readonly onPass: () => void;
  readonly onRetryRoute: () => void;
}

export function OfferSheet({
  offer,
  secondsRemaining,
  route,
  routeError,
  busy,
  onAccept,
  onPass,
  onRetryRoute,
}: OfferSheetProps) {
  const theme = useTheme();
  const total = offer.totalSeconds ?? 0;
  const remaining = secondsRemaining ?? total;
  const ratio = total > 0 ? Math.max(0, Math.min(1, remaining / total)) : 1;

  return (
    <View
      testID="driver-offer"
      style={{
        position: 'absolute',
        left: theme.space[2],
        right: theme.space[2],
        bottom: theme.space[2],
        gap: theme.space[2],
      }}
    >
      <Sheet title="New Ride Offer" eyebrow="OFFER" density="comfortable">
        <View style={{ gap: theme.space[3] }}>
          <View testID="driver-offer-countdown" style={{ gap: theme.space[2] }}>
            <StatusChip
              label={total > 0 ? formatCountdown(remaining) : 'Awaiting API expiry'}
              tone="accent"
              density="compact"
            />
            {total > 0 ? (
              <View style={{ height: theme.space[1], borderRadius: theme.radius.sm, backgroundColor: theme.color.line }}>
                <View
                  style={{
                    height: theme.space[1],
                    width: `${String(ratio * 100)}%` as `${number}%`,
                    backgroundColor: theme.color.action,
                    borderRadius: theme.radius.sm,
                  }}
                />
              </View>
            ) : null}
          </View>
          <TierRow
            label={offer.pickupAddress ?? 'Pickup'}
            total={formatRideAmount(offer.estimateMajor, offer.currency)}
            detail={offer.dropoffAddress ?? 'Dropoff'}
            badge="API estimate"
            variant="static"
            density="comfortable"
          />
          <RouteHonesty
            route={route}
            routeError={routeError}
            etaSeconds={offer.etaSeconds}
            onRetry={onRetryRoute}
            visible={offer.pickup !== undefined && offer.dropoff !== undefined}
          />
          <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
            <View style={{ flex: 1 }} testID="driver-offer-pass">
              <Button label="Pass" onPress={onPass} variant="secondary" disabled={busy} density="comfortable" />
            </View>
            <View style={{ flex: 1 }} testID="driver-offer-accept">
              <Button label={busy ? 'Accepting…' : 'Accept'} onPress={onAccept} disabled={busy} density="comfortable" />
            </View>
          </View>
        </View>
      </Sheet>
    </View>
  );
}
