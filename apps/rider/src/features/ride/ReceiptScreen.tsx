import React from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { HandlerRideReceiptResponse } from '@ride-hailing/api-client';
import {
  Button,
  ErrorRow,
  RatingSheet,
  TierRow,
  metaText,
  numericText,
  useTheme,
} from '@poc/ui';
import { LiveStatusHeader } from '../a11y/LiveStatusHeader';
import { ScreenFrame } from '../a11y/ScreenFrame';
import { useTextScale } from '../a11y/textScale';
import { CancellationReceiptSection } from './CancellationReceiptSection';
import { receiptBreakdown } from './receiptBreakdown';
import { riderStatusCopy } from './state';
import { RidePaymentSection, type RidePaymentSectionProps } from '../payments/RidePaymentSection';
import { CASH_CONFIRM_MANUAL_LABEL } from '../payments/cashPaymentConfirmation';
import TipSection from '../tips/TipSection';

export interface ReceiptScreenProps {
  readonly rideId?: string;
  readonly receipt?: HandlerRideReceiptResponse;
  readonly receiptError: string | undefined;
  readonly ratingOpen: boolean;
  readonly ratingBusy: boolean;
  readonly ratingError: string | undefined;
  readonly ratedScore: number | undefined;
  readonly onRate: () => void;
  readonly onSubmitRating: (score: number, comment?: string) => Promise<boolean>;
  readonly onDone: () => void;
  readonly onRetryReceipt?: () => void;
  readonly onRefreshPayment?: (() => void) | undefined;
  readonly paymentRefreshing?: boolean | undefined;
  readonly payment?: RidePaymentSectionProps;
  /** Manual `Did you pay the driver?` action, only while completed Cash pending. */
  readonly onOpenCashPaymentConfirmation?: (() => void) | undefined;
  readonly canOpenCashPaymentConfirmation?: boolean | undefined;
}

export default function ReceiptScreen({
  rideId,
  receipt,
  receiptError,
  ratingOpen,
  ratingBusy,
  ratingError,
  ratedScore,
  onRate,
  onSubmitRating,
  onDone,
  onRetryReceipt,
  onRefreshPayment,
  paymentRefreshing = false,
  payment,
  onOpenCashPaymentConfirmation,
  canOpenCashPaymentConfirmation = false,
}: ReceiptScreenProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const breakdown = receiptBreakdown(receipt?.receipt);
  const statusCopy = riderStatusCopy('completed');
  const hasContext = breakdown.context !== undefined;

  return (
    <ScreenFrame
      testID="rider-receipt"
      style={{ padding: theme.space[4], gap: theme.space[3] }}
    >
      <LiveStatusHeader copy={statusCopy} textScale={textScale} />
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: theme.space[3] }}
      >
        <View style={{ gap: theme.space[1] }}>
          <Text style={{ color: theme.color.muted, fontSize: theme.font.base * textScale }}>
            Final charge
          </Text>
          <View testID="rider-receipt-total">
            <Text
              style={{
                color: theme.color.fg,
                fontSize: theme.font.title * textScale,
                ...numericText(theme),
              }}
            >
              {breakdown.total}
            </Text>
          </View>
        </View>
        {breakdown.rows.length > 0 || hasContext ? (
          <View style={{ gap: theme.space[2] }}>
            {breakdown.rows.length > 0 ? (
              <View
                style={{
                  backgroundColor: theme.color.surface,
                  borderColor: theme.color.line,
                  borderWidth: theme.border.width,
                  borderRadius: theme.radius.md,
                }}
              >
                {breakdown.rows.map((row) => (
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
            ) : null}
            {breakdown.context ? (
              <Text style={{ color: theme.color.muted, fontSize: theme.font.meta * textScale }}>
                {breakdown.context}
              </Text>
            ) : null}
          </View>
        ) : null}
        {breakdown.payment ? (
          <View
            testID="rider-receipt-payment-summary"
            style={{
              backgroundColor: theme.color.surface,
              borderColor: theme.color.line,
              borderWidth: theme.border.width,
              borderRadius: theme.radius.md,
              paddingTop: theme.space[2],
            }}
          >
            <Text
              style={{
                color: theme.color.muted,
                ...metaText(theme),
                fontSize: theme.font.meta * textScale,
                paddingHorizontal: theme.space[2],
              }}
            >
              Payment summary
            </Text>
            <TierRow
              testID="rider-receipt-payment-method"
              label="Method"
              total={breakdown.payment.methodLabel}
              variant="static"
              density="compact"
              textScale={textScale}
            />
            <TierRow
              testID="rider-receipt-payment-status"
              label="Status"
              total={breakdown.payment.statusLabel}
              variant="static"
              density="compact"
              textScale={textScale}
            />
            {breakdown.payment.rows.map((row) => (
              <TierRow
                key={row.testID}
                testID={row.testID}
                label={row.label}
                total={row.value}
                variant="static"
                density="compact"
                textScale={textScale}
              />
            ))}
            {onRefreshPayment ? (
              <View style={{ padding: theme.space[2], paddingTop: theme.space[1] }}>
                <Button
                  testID="rider-receipt-payment-refresh"
                  label={paymentRefreshing ? 'Refreshing…' : 'Refresh'}
                  icon="refresh"
                  variant="secondary"
                  density="compact"
                  onPress={onRefreshPayment}
                  disabled={paymentRefreshing}
                  textScale={textScale}
                />
              </View>
            ) : null}
          </View>
        ) : null}
        {canOpenCashPaymentConfirmation && onOpenCashPaymentConfirmation ? (
          <Button
            testID="rider-cash-payment-confirm"
            label={CASH_CONFIRM_MANUAL_LABEL}
            icon="card"
            variant="secondary"
            density="compact"
            onPress={onOpenCashPaymentConfirmation}
            textScale={textScale}
          />
        ) : null}
        {breakdown.cancellation ? (
          <CancellationReceiptSection
            rideId={rideId}
            cancellation={breakdown.cancellation}
          />
        ) : null}
        {payment ? <RidePaymentSection {...payment} /> : null}
        {receiptError ? (
          <View style={{ gap: theme.space[2] }}>
            <ErrorRow testID="rider-receipt-error" message={receiptError} />
            {onRetryReceipt ? (
              <Button
                testID="rider-receipt-retry"
                label="Retry"
                icon="refresh"
                variant="secondary"
                density="compact"
                onPress={onRetryReceipt}
                textScale={textScale}
              />
            ) : null}
          </View>
        ) : null}
        <TipSection
          key={rideId}
          rideId={rideId}
          receipt={receipt?.receipt}
          receiptResolved={receipt?.receipt !== undefined || receiptError !== undefined}
        />
        {ratingOpen ? (
          <RatingSheet
            title="Rate your driver"
            commentPlaceholder="What should we know about the ride?"
            testIDPrefix="rider-rating"
            busy={ratingBusy}
            error={ratingError}
            submitted={ratedScore !== undefined}
            onSubmit={onSubmitRating}
            textScale={textScale}
          />
        ) : null}
      </ScrollView>
      <View style={{ gap: theme.space[2] }}>
        <Button
          testID="rider-receipt-rate"
          label={
            ratedScore !== undefined
              ? `Rated ${ratedScore} of 5`
              : ratingOpen
                ? 'Close rating'
                : 'Rate driver'
          }
          icon={ratedScore !== undefined ? 'check' : ratingOpen ? 'x' : 'star'}
          iconFilled={ratedScore !== undefined}
          variant="secondary"
          onPress={onRate}
          disabled={ratedScore !== undefined}
          textScale={textScale}
        />
        <Button
          testID="rider-receipt-done"
          label="Done"
          icon="check"
          onPress={onDone}
          textScale={textScale}
        />
      </View>
    </ScreenFrame>
  );
}
