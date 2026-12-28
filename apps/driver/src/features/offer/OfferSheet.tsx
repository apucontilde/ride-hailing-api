import { SafeAreaView, ScrollView } from 'react-native';
import { OfferCard, useTheme } from '@poc/ui';
import type { RouteRenderState } from '@poc/mapkit';
import { formatCountdown } from '../../core/offer';
import { etaLabel, etaSecondsWithFallback, formatRideAmount, isUnknownEta } from '../../core/honesty';
import type { OfferDetails } from '../../core/model';
import { RouteHonesty } from '../trip/RouteHonesty';

interface OfferSheetProps {
  readonly offer: OfferDetails;
  readonly secondsRemaining?: number;
  readonly route: RouteRenderState;
  readonly routeError?: string;
  readonly routeRetryable?: boolean;
  readonly routeEtaSeconds?: number;
  readonly busy: boolean;
  readonly onAccept: () => void;
  readonly onPass: () => void;
  readonly onDismiss: () => void;
  readonly onRetryRoute: () => void;
}

export function OfferSheet({
  offer,
  secondsRemaining,
  route,
  routeError,
  routeRetryable,
  routeEtaSeconds,
  busy,
  onAccept,
  onPass,
  onDismiss,
  onRetryRoute,
}: OfferSheetProps) {
  const theme = useTheme();
  const total = offer.totalSeconds ?? 0;
  const remaining = secondsRemaining ?? total;
  const expired = total > 0 && remaining <= 0;
  const etaSeconds = etaSecondsWithFallback(offer.etaSeconds, routeEtaSeconds);

  return (
    <SafeAreaView
      testID="driver-offer"
      style={{
        position: 'absolute',
        left: theme.space[2],
        right: theme.space[2],
        bottom: theme.space[2],
        maxWidth: 412,
        maxHeight: '78%',
        alignSelf: 'center',
      }}
    >
      <ScrollView showsVerticalScrollIndicator={false}>
        <OfferCard
          pickup={offer.pickupAddress ?? 'Pickup details unavailable'}
          dropoff={offer.dropoffAddress ?? 'Dropoff details unavailable'}
          estimate={formatRideAmount(offer.estimateMajor, offer.currency)}
          etaLabel={etaLabel(etaSeconds)}
          secondsRemaining={secondsRemaining}
          totalSeconds={offer.totalSeconds}
          countdownLabel={total > 0 ? formatCountdown(remaining) : 'Awaiting API expiry'}
          onAccept={onAccept}
          onPass={onPass}
          onDismiss={onDismiss}
          acceptLabel={busy ? 'Accepting…' : 'Accept'}
          passLabel="Pass"
          disabled={busy || expired}
          variant="full"
          density="comfortable"
          mode="driver"
          countdownTestID="driver-offer-countdown"
          passTestID="driver-offer-pass"
          acceptTestID="driver-offer-accept"
          dismissTestID="driver-offer-dismiss"
          etaTestID={isUnknownEta(etaSeconds) ? 'driver-eta-unavailable' : undefined}
          honestyContent={
            <RouteHonesty
              route={route}
              routeError={routeError}
              onRetry={onRetryRoute}
              showEta={false}
              retryable={routeRetryable}
              visible={offer.pickup !== undefined && offer.dropoff !== undefined}
            />
          }
        />
      </ScrollView>
    </SafeAreaView>
  );
}
