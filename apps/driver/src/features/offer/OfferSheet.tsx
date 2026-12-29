import { SafeAreaView, ScrollView } from 'react-native';
import { OfferCard, useTheme } from '@poc/ui';
import {
  DEFAULT_PAYOUT_LABEL,
  formatAreaLabel,
  formatCountdown,
  formatDistanceKm,
  formatEtaMinutes,
  formatOfferPayout,
  formatStopsLabel,
  pickupDistanceLabel,
} from '../../core/offer';
import type { OfferDetails } from '../../core/model';

interface OfferSheetProps {
  readonly offer: OfferDetails;
  readonly secondsRemaining?: number;
  readonly busy: boolean;
  readonly loading?: boolean;
  readonly onAccept: () => void;
  readonly onPass: () => void;
  readonly onDismiss: () => void;
}

export function OfferSheet({
  offer,
  secondsRemaining,
  busy,
  loading = false,
  onAccept,
  onPass,
  onDismiss,
}: OfferSheetProps) {
  const theme = useTheme();
  const total = offer.totalSeconds ?? 0;
  const remaining = secondsRemaining ?? total;
  const expired = total > 0 && remaining <= 0;
  const payout = formatOfferPayout(offer.payoutAmountMinor, offer.currency, offer.minorUnitExponent);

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
          pickupArea={formatAreaLabel(offer.pickupAreaLabel)}
          pickupDistance={pickupDistanceLabel(offer.pickupDistanceM)}
          pickupEta={formatEtaMinutes(offer.pickupEtaSeconds)}
          dropoffArea={formatAreaLabel(offer.dropoffAreaLabel)}
          tripDistance={formatDistanceKm(offer.tripDistanceM)}
          tripEta={formatEtaMinutes(offer.tripEtaSeconds)}
          stopsLabel={formatStopsLabel(offer.stopsCount)}
          payoutLabel={DEFAULT_PAYOUT_LABEL}
          payout={payout}
          loading={loading}
          secondsRemaining={secondsRemaining}
          totalSeconds={offer.totalSeconds}
          countdownLabel={total > 0 ? formatCountdown(remaining) : undefined}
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
          expiryTestID="driver-offer-expiry"
          pickupAreaTestID="driver-offer-pickup-area"
          pickupDistanceTestID="driver-offer-pickup-distance"
          pickupEtaTestID="driver-offer-pickup-eta"
          dropoffAreaTestID="driver-offer-dropoff-area"
          tripDistanceTestID="driver-offer-trip-distance"
          tripEtaTestID="driver-offer-trip-eta"
          stopsTestID="driver-offer-stops"
          payoutTestID="driver-offer-payout"
          passTestID="driver-offer-pass"
          acceptTestID="driver-offer-accept"
          dismissTestID="driver-offer-dismiss"
        />
      </ScrollView>
    </SafeAreaView>
  );
}
