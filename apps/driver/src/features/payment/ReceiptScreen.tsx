import React, { useState } from 'react';
import { KeyboardAvoidingView, PixelRatio, Platform, SafeAreaView, ScrollView, Text, View } from 'react-native';
import { Button, ErrorRow, Sheet, TierRow, TripStateRail, useTheme } from '@poc/ui';
import type { EarningsSnapshot, ReceiptSnapshot, RidePaymentSnapshot } from '../../core/receipt';
import { PAYMENT_RECEIVED_LABEL, receiptPaymentView } from '../../core/receipt';
import { driverReceiptRows, formatEarningAmount, formatRideMinor } from '../../core/honesty';
import { isCompletedTripExitDisabled } from '../../core/tripExit';
import { CancellationSummary } from '../cancel/CancellationSummary';
import { DriverRating } from './DriverRating';
import {
  driverRatingEntryHint,
  driverRatingEntryIcon,
  driverRatingEntryLabel,
  isDriverRatingEntryDisabled,
} from './rating';

export interface ReceiptScreenProps {
  readonly receipt: ReceiptSnapshot | null;
  readonly earnings: EarningsSnapshot | null;
  readonly paymentStatus?: RidePaymentSnapshot | null;
  /**
   * Authoritative ride status for payment-state gating; ReceiptScreen is only
   * mounted for the completed stage, so it defaults to `completed`.
   */
  readonly rideStatus?: string;
  readonly error?: string;
  readonly ratingError?: string;
  readonly busy: boolean;
  readonly ratingBusy: boolean;
  readonly onRetry: () => void;
  readonly onOpenPaymentReceived?: () => void;
  /** Disables the manual reopen without hiding completed pending Cash state. */
  readonly paymentActionDisabled?: boolean;
  readonly onClearRatingError?: () => void;
  readonly onSubmitRating: (score: number, comment?: string) => Promise<boolean>;
  readonly onDone: () => void;
}

/** Fare breakdown first, ledger second, rating last; receipt money is integer minor units. */
export function ReceiptScreen({
  receipt,
  earnings,
  paymentStatus,
  rideStatus = 'completed',
  error,
  ratingError,
  busy,
  ratingBusy,
  onRetry,
  onOpenPaymentReceived,
  paymentActionDisabled = false,
  onClearRatingError,
  onSubmitRating,
  onDone,
}: ReceiptScreenProps) {
  const theme = useTheme();
  const textScale = Math.max(1, PixelRatio.getFontScale());
  const [ratingOpen, setRatingOpen] = useState(false);
  const [ratingSubmitted, setRatingSubmitted] = useState(false);
  const currency = receipt?.currency ?? earnings?.currency;
  const total = formatRideMinor(receipt?.totalMinor, currency, receipt?.minorUnitExponent);
  const breakdownRows = driverReceiptRows(receipt, earnings?.currency);
  const today = earnings?.todayCents !== undefined
    ? formatEarningAmount(earnings.todayCents, earnings.currency)
    : 'Not reported';
  const available = formatEarningAmount(earnings?.availableCents, earnings?.currency);
  const monthTotal = formatEarningAmount(earnings?.monthTotalCents, earnings?.currency);
  const monthDetail = earnings?.monthTrips !== undefined ? `${earnings.monthTrips} trips` : undefined;
  const monthAccessibility = earnings?.monthTrips !== undefined
    ? `This month earnings: ${monthTotal}, ${earnings.monthTrips} trips`
    : `This month earnings: ${monthTotal}`;
  const payment = receiptPaymentView({ rideStatus, payment: paymentStatus });

  const submitRating = async (score: number, comment?: string): Promise<boolean> => {
    const submitted = await onSubmitRating(score, comment);
    if (submitted) setRatingSubmitted(true);
    return submitted;
  };

  const toggleRating = (): void => {
    if (ratingSubmitted) return;
    if (ratingOpen) onClearRatingError?.();
    setRatingOpen((open) => !open);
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
            {breakdownRows.map((row) => (
              <TierRow
                key={row.testID}
                testID={row.testID}
                label={row.label}
                detail={row.detail}
                total={row.value}
                variant="static"
                density="compact"
                textScale={textScale}
              />
            ))}
          </View>
        </Sheet>

        {receipt?.cancellation ? (
          <CancellationSummary
            snapshot={receipt.cancellation}
            currency={receipt.currency}
            exponent={receipt.minorUnitExponent}
            testID="driver-receipt-cancellation"
            feeTestID="driver-receipt-cancel-fee"
          />
        ) : null}

        {payment.visible ? (
          <Sheet title="Rider payment" density="comfortable" variant="flat">
            <View style={{ gap: theme.space[2] }}>
              {payment.methodLabel ? (
                <View
                  testID="driver-receipt-payment-method"
                  accessibilityLabel={`Payment method: ${payment.methodLabel}`}
                  style={{ gap: theme.space[1] }}
                >
                  <Text
                    style={{
                      color: theme.color.muted,
                      fontSize: theme.font.micro * textScale,
                    }}
                  >
                    Payment method
                  </Text>
                  <Text
                    style={{
                      color: theme.color.fg,
                      fontSize: theme.font.base * textScale,
                      fontWeight: theme.font.strong,
                    }}
                  >
                    {payment.methodLabel}
                  </Text>
                </View>
              ) : null}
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
              {payment.supportingCopy ? (
                <Text
                  style={{ color: theme.color.muted, fontSize: theme.font.micro * textScale }}
                >
                  {payment.supportingCopy}
                </Text>
              ) : null}
              {payment.canConfirm ? (
                <Button
                  testID="driver-receipt-payment-received"
                  label={PAYMENT_RECEIVED_LABEL}
                  icon="check"
                  onPress={onOpenPaymentReceived}
                  variant="primary"
                  disabled={!onOpenPaymentReceived || paymentActionDisabled}
                  density="comfortable"
                  textScale={textScale}
                />
              ) : null}
            </View>
          </Sheet>
        ) : null}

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
          <Button
            testID="driver-rate-rider"
            label={driverRatingEntryLabel(ratingSubmitted, ratingOpen)}
            icon={driverRatingEntryIcon(ratingSubmitted, ratingOpen)}
            onPress={toggleRating}
            variant="primary"
            disabled={isDriverRatingEntryDisabled(busy, ratingSubmitted)}
            density="comfortable"
            textScale={textScale}
            accessibilityHint={driverRatingEntryHint(ratingSubmitted)}
          />
          {ratingOpen ? (
            <ScrollView
              style={{ maxHeight: theme.font.base * 20 * textScale }}
              contentContainerStyle={{ gap: theme.space[2] }}
              keyboardShouldPersistTaps="handled"
            >
              <DriverRating
                busy={ratingBusy}
                error={ratingError}
                submitted={ratingSubmitted}
                onSubmit={submitRating}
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
