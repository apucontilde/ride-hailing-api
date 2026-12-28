import { useState } from 'react';
import { KeyboardAvoidingView, PixelRatio, Platform, SafeAreaView, ScrollView, Text, View } from 'react-native';
import { Button, ErrorRow, IconButton, Sheet, TextField, TierRow, TripStateRail, useTheme } from '@poc/ui';
import type { EarningsSnapshot, ReceiptSnapshot, RidePaymentSnapshot } from '../../core/receipt';
import { paymentStatusCopy } from '../../core/receipt';
import { formatEarningAmount, formatRideAmount } from '../../core/honesty';
import { isCompletedTripExitDisabled } from '../../core/tripExit';

interface ReceiptScreenProps {
  readonly receipt: ReceiptSnapshot | null;
  readonly earnings: EarningsSnapshot | null;
  readonly paymentStatus?: RidePaymentSnapshot | null;
  readonly error?: string;
  readonly busy: boolean;
  readonly ratingBusy: boolean;
  readonly onRetry: () => void;
  readonly onSubmitRating: (score: number, comment?: string) => Promise<boolean>;
  readonly onDone: () => void;
}

const SCORES = [1, 2, 3, 4, 5] as const;

/** Fare breakdown first, ledger second, rating last; amounts keep their API units. */
export function ReceiptScreen({
  receipt,
  earnings,
  paymentStatus,
  error,
  busy,
  ratingBusy,
  onRetry,
  onSubmitRating,
  onDone,
}: ReceiptScreenProps) {
  const theme = useTheme();
  const textScale = Math.max(1, PixelRatio.getFontScale());
  const [ratingOpen, setRatingOpen] = useState(false);
  const [score, setScore] = useState<number>(5);
  const [comment, setComment] = useState('');
  const [ratingSubmitted, setRatingSubmitted] = useState(false);
  const currency = receipt?.currency ?? earnings?.currency;
  const total = formatRideAmount(receipt?.totalMajor, currency);
  const today = earnings?.todayCents !== undefined
    ? formatEarningAmount(earnings.todayCents, earnings.currency)
    : 'Not reported';
  const available = formatEarningAmount(earnings?.availableCents, earnings?.currency);
  const monthTotal = formatEarningAmount(earnings?.monthTotalCents, earnings?.currency);
  const monthDetail = earnings?.monthTrips !== undefined ? `${earnings.monthTrips} trips` : undefined;
  const monthAccessibility = earnings?.monthTrips !== undefined
    ? `This month earnings: ${monthTotal}, ${earnings.monthTrips} trips`
    : `This month earnings: ${monthTotal}`;
  const payment = paymentStatusCopy(paymentStatus);

  const submitRating = async (): Promise<void> => {
    if (ratingSubmitted || busy) return;
    const submitted = await onSubmitRating(score, comment.trim() || undefined);
    if (submitted) {
      setRatingSubmitted(true);
      setRatingOpen(false);
    }
  };

  return (
    <SafeAreaView
      testID="driver-receipt"
      style={{ flex: 1, backgroundColor: theme.color.bg }}
    >
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          gap: theme.space[3],
          padding: theme.space[3],
          paddingBottom: theme.space[3],
        }}
        keyboardShouldPersistTaps="handled"
      >
        <View testID="driver-trip-stage">
          <TripStateRail stage="completed" testID="driver-trip-stage-completed" mode="driver" />
        </View>
        <Sheet title="Final fare" density="comfortable">
          <View style={{ gap: theme.space[2] }}>
            <TierRow
              label="Total"
              total={total}
              variant="static"
              density="comfortable"
              testID="driver-receipt-total"
              accessibilityLabel={`Final fare: ${total}`}
              textScale={textScale}
            />
            <TierRow
              label="Base fare"
              total={formatRideAmount(receipt?.baseMajor, currency)}
              variant="static"
              density="compact"
              textScale={textScale}
            />
            <TierRow
              label="Distance"
              total={formatRideAmount(receipt?.distanceMajor, currency)}
              variant="static"
              density="compact"
              textScale={textScale}
            />
            <TierRow
              label="Time"
              total={formatRideAmount(receipt?.timeMajor, currency)}
              variant="static"
              density="compact"
              textScale={textScale}
            />
          </View>
        </Sheet>

        <Sheet title="Rider payment" density="comfortable" variant="flat">
          <View style={{ gap: theme.space[2] }}>
            <TierRow
              label="Status"
              total={payment.status}
              variant="static"
              density="compact"
              testID="driver-receipt-payment-status"
              accessibilityLabel={`Rider payment: ${payment.status}`}
              textScale={textScale}
            />
            {payment.failed && payment.failure ? (
              <Text
                testID="driver-receipt-payment-failed"
                style={{ color: theme.color.muted, fontSize: theme.font.micro * textScale }}
              >
                {payment.failure}
              </Text>
            ) : null}
          </View>
        </Sheet>

        <Sheet title="Earnings" density="comfortable" variant="flat">
          <View style={{ gap: theme.space[2] }}>
            <TierRow
              label="Today"
              total={today}
              variant="static"
              density="compact"
              testID="driver-earnings-today"
              accessibilityLabel={`Today earnings: ${today}`}
              textScale={textScale}
            />
            <TierRow
              label="Available"
              total={available}
              variant="static"
              density="compact"
              testID="driver-earnings"
              accessibilityLabel={`Available earnings: ${available}`}
              textScale={textScale}
            />
            <TierRow
              label="This month"
              detail={monthDetail}
              total={monthTotal}
              variant="static"
              density="compact"
              testID="driver-earnings-month"
              accessibilityLabel={monthAccessibility}
              textScale={textScale}
            />
          </View>
        </Sheet>

        {error ? (
          <ErrorRow message={error} onRetry={onRetry} retryLabel="Retry" variant="banner" density="comfortable" />
        ) : null}
      </ScrollView>

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={{ maxHeight: '55%', backgroundColor: theme.color.bg }}
      >
        <View
          testID="driver-trip-completed-action"
          style={{
            gap: theme.space[2],
            padding: theme.space[3],
            paddingTop: theme.space[2],
            backgroundColor: theme.color.bg,
            borderTopWidth: theme.border.width,
            borderTopColor: theme.color.line,
          }}
        >
          {ratingSubmitted ? (
            <Text
              testID="driver-rating-submitted"
              accessibilityLiveRegion="polite"
              style={{ color: theme.color.fg, fontSize: theme.font.base }}
            >
              Rating submitted
            </Text>
          ) : null}
          <Button
            testID="driver-rate-rider"
            label={ratingSubmitted ? 'Rating submitted' : ratingOpen ? 'Close rating' : 'Rate rider'}
            icon={ratingSubmitted ? 'check' : ratingOpen ? 'x' : 'star'}
            onPress={() => {
              if (!ratingSubmitted) setRatingOpen((open) => !open);
            }}
            variant="primary"
            disabled={busy || ratingSubmitted}
            density="comfortable"
            textScale={textScale}
            accessibilityHint={ratingSubmitted ? 'The rider rating was submitted' : 'Opens a 1 to 5 star rating'}
          />
          {ratingOpen ? (
            <ScrollView
              style={{ maxHeight: theme.font.base * 12 }}
              contentContainerStyle={{ gap: theme.space[2] }}
              keyboardShouldPersistTaps="handled"
            >
              <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
                {SCORES.map((value) => (
                  <View key={value} style={{ flex: 1 }}>
                    <IconButton
                      testID={`driver-rate-score-${String(value)}`}
                      name="star"
                      accessibilityLabel={`${String(value)} of 5 stars`}
                      filled={value <= score}
                      selected={value === score}
                      onPress={() => setScore(value)}
                      variant={value === score ? 'primary' : 'quiet'}
                      density="compact"
                      textScale={textScale}
                    />
                  </View>
                ))}
              </View>
              <TextField
                label="Optional comment"
                testID="driver-rate-comment"
                value={comment}
                onChangeText={setComment}
                placeholder="What should the rider know?"
                density="comfortable"
                textScale={textScale}
              />
              <Button
                testID="driver-rate-submit"
                label={busy ? 'Submitting…' : 'Submit rating'}
                icon="check"
                onPress={() => void submitRating()}
                disabled={busy}
                density="comfortable"
                textScale={textScale}
              />
            </ScrollView>
          ) : null}
          <Button
            testID="driver-receipt-done"
            label="Done"
            icon="check"
            onPress={onDone}
            variant="secondary"
            disabled={isCompletedTripExitDisabled(ratingBusy)}
            density="comfortable"
            textScale={textScale}
            accessibilityLabel="Done"
            accessibilityHint="Closes this receipt and returns to online and offers"
          />
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
