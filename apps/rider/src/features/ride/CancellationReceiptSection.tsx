import React, { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { toApiFailure } from '@poc/core';
import {
  Button,
  ErrorRow,
  TierRow,
  bodyText,
  metaText,
  useTheme,
} from '@poc/ui';
import { riderApi } from '../../services/api';
import { newIdempotencyKey } from '../../services/idempotency';
import { useTextScale } from '../a11y/textScale';
import {
  cancellationFeeRetryErrorState,
  receiptCancellationFromFeeAttemptResponse,
  type ReceiptCancellationSummary,
} from './receiptBreakdown';

export interface CancellationReceiptSectionProps {
  readonly rideId: string | undefined;
  readonly cancellation: ReceiptCancellationSummary;
  readonly hasPaymentMethod?: boolean;
  readonly onOpenPaymentMethods?: (() => void) | undefined;
  readonly onCancellationUpdated?: (summary: ReceiptCancellationSummary) => void;
}

function cancellationSignature(cancellation: ReceiptCancellationSummary): string {
  return [
    cancellation.reasonCode ?? '',
    cancellation.reasonLabel ?? '',
    cancellation.feeCents ?? '',
    cancellation.currency ?? '',
    cancellation.waiverReason ?? '',
    cancellation.note ?? '',
    cancellation.payment?.statusKey ?? '',
    cancellation.paymentAmountLabel ?? '',
  ].join('|');
}

/**
 * Owner-rider cancellation receipt section. Fee payment retry is independent
 * from the ride-fare receipt Retry/error and never claims paid before the API
 * returns a paid ledger status.
 */
export function CancellationReceiptSection({
  rideId,
  cancellation,
  hasPaymentMethod,
  onOpenPaymentMethods,
  onCancellationUpdated,
}: CancellationReceiptSectionProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const [override, setOverride] = useState<ReceiptCancellationSummary | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [nonRetryable, setNonRetryable] = useState(false);
  const busyRef = useRef(false);
  const signature = cancellationSignature(cancellation);

  useEffect(() => {
    setOverride(undefined);
    setError(undefined);
    setNonRetryable(false);
  }, [signature]);

  const summary = override ?? cancellation;

  const retry = async (): Promise<void> => {
    if (!rideId || busyRef.current || !summary.canRetryPayment) return;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    setNonRetryable(false);
    try {
      const response = await riderApi.retryCancellationFee(rideId, newIdempotencyKey());
      const updated = receiptCancellationFromFeeAttemptResponse(response);
      if (updated === undefined) {
        setError('The server did not return an updated cancellation fee.');
        return;
      }
      setOverride(updated);
      onCancellationUpdated?.(updated);
    } catch (cause) {
      const state = cancellationFeeRetryErrorState(toApiFailure(cause));
      setError(state.message);
      setNonRetryable(state.nonRetryable);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <View
      testID="rider-receipt-cancellation"
      style={{
        gap: theme.space[1],
        paddingTop: theme.space[2],
        backgroundColor: theme.color.surface,
        borderColor: theme.color.line,
        borderWidth: theme.border.width,
        borderRadius: theme.radius.md,
        paddingHorizontal: theme.space[2],
        paddingBottom: theme.space[2],
      }}
    >
      <Text
        style={{
          color: theme.color.muted,
          ...metaText(theme),
          fontSize: theme.font.meta * textScale,
        }}
      >
        Cancellation
      </Text>
      {summary.reasonLabel ? (
        <TierRow
          label="Reason"
          total={summary.reasonLabel}
          variant="static"
          density="compact"
          textScale={textScale}
        />
      ) : summary.reasonCode ? (
        <TierRow
          label="Reason"
          total={summary.reasonCode}
          variant="static"
          density="compact"
          textScale={textScale}
        />
      ) : null}
      {summary.cancelledByLabel ? (
        <Text
          style={{
            color: theme.color.muted,
            ...metaText(theme),
            fontSize: theme.font.meta * textScale,
          }}
        >
          {summary.cancelledByLabel}
        </Text>
      ) : null}
      {summary.note ? (
        <Text
          style={{
            color: theme.color.fg,
            ...bodyText(theme),
            fontSize: theme.font.body * textScale,
          }}
        >
          {summary.note}
        </Text>
      ) : null}
      <TierRow
        label="Cancellation fee"
        total={summary.feeLabel}
        variant="static"
        density="compact"
        textScale={textScale}
      />
      {summary.free && summary.waiverLabel ? (
        <Text
          style={{
            color: theme.color.muted,
            ...metaText(theme),
            fontSize: theme.font.meta * textScale,
          }}
        >
          {summary.waiverLabel}
        </Text>
      ) : null}
      {summary.payment ? (
        <View style={{ gap: theme.space[1], paddingTop: theme.space[1] }}>
          <Text
            style={{
              color: theme.color.muted,
              ...metaText(theme),
              fontSize: theme.font.meta * textScale,
            }}
          >
            Cancellation fee payment
          </Text>
          <TierRow
            label="Status"
            total={summary.payment.statusLabel}
            variant="static"
            density="compact"
            textScale={textScale}
          />
          {summary.payment.rows.map((row) => (
            <TierRow
              key={row.testID}
              label={row.label}
              total={row.value}
              variant="static"
              density="compact"
              textScale={textScale}
            />
          ))}
        </View>
      ) : null}
      {summary.canRetryPayment && hasPaymentMethod === false ? (
        <View style={{ gap: theme.space[1] }}>
          <Text
            accessibilityLiveRegion="polite"
            style={{
              color: theme.color.muted,
              ...bodyText(theme),
              fontSize: theme.font.meta * textScale,
            }}
          >
            Add a payment method to retry this cancellation fee.
          </Text>
          {onOpenPaymentMethods ? (
            <Button
              testID="rider-cancel-fee-add-method"
              label="Payment methods"
              icon="card"
              variant="secondary"
              density="compact"
              onPress={onOpenPaymentMethods}
              textScale={textScale}
            />
          ) : null}
        </View>
      ) : summary.canRetryPayment ? (
        <Button
          testID="rider-cancel-fee-retry"
          label={busy ? 'Retrying…' : 'Retry cancellation fee'}
          icon="refresh"
          variant="secondary"
          density="compact"
          onPress={() => void retry()}
          disabled={busy || nonRetryable}
          textScale={textScale}
        />
      ) : null}
      {error ? <ErrorRow message={error} variant="banner" density="compact" /> : null}
      {error && nonRetryable ? (
        <Text
          accessibilityLiveRegion="polite"
          style={{
            color: theme.color.muted,
            ...metaText(theme),
            fontSize: theme.font.meta * textScale,
          }}
        >
          Retrying is not available.
        </Text>
      ) : null}
    </View>
  );
}
