import { useState } from 'react';
import { View } from 'react-native';
import { Button, ErrorRow, SectionHeader, Sheet, StatusChip, TierRow, useTheme } from '@poc/ui';
import type { EarningsSnapshot, ReceiptSnapshot } from '../../core/receipt';
import { formatEarningAmount, formatRideAmount } from '../../core/honesty';

interface ReceiptScreenProps {
  readonly receipt: ReceiptSnapshot | null;
  readonly earnings: EarningsSnapshot | null;
  readonly error?: string;
  readonly busy: boolean;
  readonly onRetry: () => void;
  readonly onSubmitRating: (score: number) => void;
}

const SCORES = [1, 2, 3, 4, 5] as const;

/** Fare breakdown first, ledger second, rating last; amounts keep their API units. */
export function ReceiptScreen({
  receipt,
  earnings,
  error,
  busy,
  onRetry,
  onSubmitRating,
}: ReceiptScreenProps) {
  const theme = useTheme();
  const [ratingOpen, setRatingOpen] = useState(false);
  const [score, setScore] = useState<number>(5);
  const currency = receipt?.currency ?? earnings?.currency;
  const total = formatRideAmount(receipt?.totalMajor, currency);
  const available = formatEarningAmount(earnings?.availableCents, earnings?.currency);

  return (
    <View
      testID="driver-receipt"
      style={{
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        gap: theme.space[3],
        padding: theme.space[3],
        backgroundColor: theme.color.bg,
      }}
    >
      <SectionHeader title="Trip complete" eyebrow="FARE BREAKDOWN" density="comfortable" />
      <Sheet title="Final fare" eyebrow="RECEIPT" density="comfortable">
        <View style={{ gap: theme.space[2] }}>
          <TierRow
            label="Total"
            total={total}
            badge="Final charge"
            variant="static"
            density="comfortable"
          />
          <TierRow
            label="Base fare"
            total={formatRideAmount(receipt?.baseMajor, currency)}
            variant="static"
            density="compact"
          />
          <TierRow
            label="Distance"
            total={formatRideAmount(receipt?.distanceMajor, currency)}
            variant="static"
            density="compact"
          />
          <TierRow
            label="Time"
            total={formatRideAmount(receipt?.timeMajor, currency)}
            variant="static"
            density="compact"
          />
          <StatusChip testID="driver-receipt-total" label={total} tone="accent" density="comfortable" />
        </View>
      </Sheet>

      <Sheet title="Earnings" eyebrow="LEDGER · INTEGER CENTS" density="comfortable" variant="flat">
        <View style={{ gap: theme.space[2] }}>
          <StatusChip testID="driver-earnings" label={available} tone="accent" density="comfortable" />
          <StatusChip
            label={`Month: ${formatEarningAmount(earnings?.monthTotalCents, earnings?.currency)}`}
            tone="quiet"
            density="compact"
          />
        </View>
      </Sheet>

      {error ? (
        <ErrorRow message={error} onRetry={onRetry} retryLabel="Retry" variant="banner" density="comfortable" />
      ) : null}

      <View style={{ gap: theme.space[2] }}>
        <Button
          testID="driver-rate-rider"
          label={ratingOpen ? 'Rate the rider' : 'Rate rider'}
          onPress={() => setRatingOpen(true)}
          variant="secondary"
          disabled={busy}
          density="comfortable"
        />
        {ratingOpen ? (
          <View style={{ gap: theme.space[2] }}>
            <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
              {SCORES.map((value) => (
                <View key={value} testID={`driver-rate-score-${String(value)}`} style={{ flex: 1 }}>
                  <Button
                    label={String(value)}
                    onPress={() => setScore(value)}
                    variant={value === score ? 'primary' : 'quiet'}
                    density="compact"
                  />
                </View>
              ))}
            </View>
            <Button
              testID="driver-rate-submit"
              label={busy ? 'Submitting…' : 'Submit rating'}
              onPress={() => onSubmitRating(score)}
              disabled={busy}
              density="comfortable"
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}
