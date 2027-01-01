import { useState } from 'react';
import { Text, View } from 'react-native';
import type { ModelRide } from '@ride-hailing/api-client';
import {
  Button,
  ErrorRow,
  StatusChip,
  bodyText,
  metaText,
  useTheme,
} from '@poc/ui';
import { useTextScale } from '../a11y/textScale';
import {
  CASH_PAYMENT_LABEL,
  CASH_PAYMENT_SUPPORTING_COPY,
  UNKNOWN_PAYMENT_METHOD_LABEL,
  canChangeRidePayment,
  canRetryRidePayment,
  paymentMethodDetail,
  paymentMethodLabel,
  paymentMethodTypeDisplayLabel,
  paymentMethodTypeFromSnapshot,
  paymentStatusFromRide,
  ridePaymentCopy,
  savedPaymentMethodLabel,
  type RidePaymentChangeTarget,
  type RiderPaymentMethodView,
} from './payments';
import { PaymentMethodOptionRow } from './PaymentMethodOptionRow';
import { CASH_CONFIRM_REPORTED_LINE, cashPaymentReportedAt } from './cashPaymentConfirmation';

export interface RidePaymentSectionProps {
  readonly ride: ModelRide | null | undefined;
  readonly status: string | undefined;
  readonly methods: readonly RiderPaymentMethodView[];
  readonly methodsLoading: boolean;
  readonly methodsError: string | undefined;
  readonly onRetryMethods?: (() => void) | undefined;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly errorKind: 'change' | 'retry' | undefined;
  readonly retryNonRetryable: boolean;
  readonly refreshing?: boolean;
  readonly onRefresh?: (() => void) | undefined;
  readonly initialPickerOpen?: boolean | undefined;
  readonly onChangePaymentMethod: (target: RidePaymentChangeTarget) => void;
  readonly onRetryPayment: () => void;
  readonly onRetryChangePaymentMethod?: (() => void) | undefined;
}

/**
 * Active-trip / receipt payment section. Current method and status come only
 * from ride API data; a failed payment never hides completion or fakes paid.
 */
export function RidePaymentSection({
  ride,
  status,
  methods,
  methodsLoading,
  methodsError,
  onRetryMethods,
  busy,
  error,
  errorKind,
  retryNonRetryable,
  refreshing = false,
  onRefresh,
  initialPickerOpen = false,
  onChangePaymentMethod,
  onRetryPayment,
  onRetryChangePaymentMethod,
}: RidePaymentSectionProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const [pickerOpen, setPickerOpen] = useState(initialPickerOpen);
  const snapshot = paymentStatusFromRide(ride);
  const copy = ridePaymentCopy(snapshot, status);
  const methodType = paymentMethodTypeFromSnapshot(snapshot);
  const cashMethod = methodType === 'cash';
  const currentMethodId = snapshot.methodId;
  const currentMethod = currentMethodId
    ? methods.find((method) => method.id === currentMethodId)
    : undefined;
  const methodLabel = cashMethod
    ? CASH_PAYMENT_LABEL
    : currentMethod
      ? paymentMethodLabel(currentMethod)
      : currentMethodId
        ? savedPaymentMethodLabel(undefined)
        : methodType === 'card' || methodType === 'wallet'
          ? paymentMethodTypeDisplayLabel(methodType)
          : UNKNOWN_PAYMENT_METHOD_LABEL;
  const methodDetail = cashMethod
    ? undefined
    : currentMethod
      ? paymentMethodDetail(currentMethod)
      : undefined;
  const canChange = canChangeRidePayment(status, snapshot.status);
  const canRetry = canRetryRidePayment(status, snapshot);
  const completedNonPaid = status === 'completed' && snapshot.status !== 'paid';
  const cashReportedPending = cashMethod
    && snapshot.status === 'pending'
    && cashPaymentReportedAt(ride) !== undefined;
  const activeRide = canChange;

  return (
    <View style={{ gap: theme.space[2] }}>
      {activeRide ? (
        <View testID="rider-ride-payment-summary" style={{ gap: theme.space[1] }}>
          <View
            style={{
              flexDirection: 'row',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: theme.space[2],
            }}
          >
            <Text
              testID="rider-ride-payment-method"
              accessibilityLabel={`Payment method: ${methodLabel}`}
              style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}
            >
              {methodLabel}
            </Text>
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no"
              style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}
            >
              ·
            </Text>
            <StatusChip
              testID="rider-ride-payment-status"
              accessibilityLabel={`Payment status: ${copy.statusLabel}`}
              label={copy.statusLabel}
              tone={snapshot.status === 'paid' ? 'accent' : 'neutral'}
              density="compact"
              textScale={textScale}
            />
          </View>
          {methodDetail ? (
            <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
              {methodDetail}
            </Text>
          ) : null}
        </View>
      ) : (
        <>
          <View testID="rider-ride-payment-method" style={{ gap: theme.space[1] }}>
            <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
              Payment method
            </Text>
            <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
              {methodLabel}
            </Text>
            {methodDetail ? (
              <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                {methodDetail}
              </Text>
            ) : null}
          </View>

          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space[2] }}>
            <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
              Payment status
            </Text>
            <StatusChip
              testID="rider-ride-payment-status"
              label={copy.statusLabel}
              tone={snapshot.status === 'paid' ? 'accent' : 'neutral'}
              density="compact"
              textScale={textScale}
            />
          </View>
        </>
      )}

      {copy.detail && !activeRide ? (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}
        >
          {copy.detail}
        </Text>
      ) : null}

      {cashReportedPending ? (
        <Text
          testID="rider-ride-payment-reported"
          accessibilityLiveRegion="polite"
          style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}
        >
          {CASH_CONFIRM_REPORTED_LINE}
        </Text>
      ) : null}

      {onRefresh ? (
        <Button
          testID="rider-ride-payment-refresh"
          label={refreshing ? 'Refreshing…' : 'Refresh'}
          icon="refresh"
          variant="secondary"
          density="compact"
          onPress={onRefresh}
          disabled={busy || refreshing}
          textScale={textScale}
        />
      ) : null}

      {copy.failed ? (
        <View
          testID="rider-ride-payment-failed"
          style={{
            backgroundColor: theme.color.surface,
            borderColor: theme.color.line,
            borderWidth: theme.border.width,
            borderRadius: theme.radius.md,
            padding: theme.space[2],
            gap: theme.space[1],
          }}
        >
          <Text
            style={{
              color: theme.color.fg,
              ...bodyText(theme),
              fontSize: theme.font.body * textScale,
              fontWeight: theme.font.strong,
            }}
          >
            Payment failed
          </Text>
          <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
            {copy.failureLabel}
          </Text>
        </View>
      ) : null}

      {error && !(cashMethod && errorKind === 'retry') ? (
        <ErrorRow
          testID="rider-ride-payment-error"
          message={error}
          variant="banner"
          density="compact"
        />
      ) : null}
      {!cashMethod && errorKind === 'retry' && retryNonRetryable ? (
        <Text
          testID="rider-ride-payment-unavailable"
          accessibilityLiveRegion="polite"
          style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}
        >
          Retrying is not available.
        </Text>
      ) : null}
      {canChange && errorKind === 'change' && onRetryChangePaymentMethod ? (
        <Button
          testID="rider-ride-payment-change-retry"
          label={busy ? 'Saving…' : 'Retry payment method change'}
          icon="refresh"
          variant="secondary"
          density="compact"
          onPress={onRetryChangePaymentMethod}
          disabled={busy}
          textScale={textScale}
        />
      ) : null}

      {canChange ? (
        <Button
          testID="rider-ride-payment-change"
          label={pickerOpen ? 'Close payment options' : 'Change payment method'}
          icon="card"
          variant="secondary"
          density="compact"
          onPress={() => setPickerOpen((open) => !open)}
          disabled={busy}
          textScale={textScale}
        />
      ) : null}

      {canChange && pickerOpen ? (
        <View style={{ gap: theme.space[1] }}>
          <PaymentMethodOptionRow
            testID="rider-ride-payment-option-cash"
            label={CASH_PAYMENT_LABEL}
            detail={CASH_PAYMENT_SUPPORTING_COPY}
            selected={cashMethod}
            disabled={busy || cashMethod}
            onPress={() => onChangePaymentMethod({ kind: 'cash' })}
          />
          {methodsLoading ? (
            <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
              Loading payment methods…
            </Text>
          ) : null}
          {!methodsLoading && methodsError ? (
            <ErrorRow
              message={methodsError}
              onRetry={onRetryMethods}
              variant="inline"
              density="compact"
            />
          ) : null}
          {!methodsLoading && !methodsError ? (
            <>
              {methods.map((method) => (
                <PaymentMethodOptionRow
                  key={method.id}
                  testID={`rider-ride-payment-option-${method.id}`}
                  label={paymentMethodLabel(method)}
                  detail={paymentMethodDetail(method)}
                  selected={!cashMethod && currentMethodId === method.id}
                  disabled={busy || (!cashMethod && currentMethodId === method.id)}
                  onPress={() => onChangePaymentMethod({ kind: 'method', id: method.id })}
                />
              ))}
              {methods.length === 0 ? (
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  No saved payment methods.
                </Text>
              ) : null}
            </>
          ) : null}
        </View>
      ) : null}

      {completedNonPaid && !cashMethod ? (
        canRetry ? (
          <Button
            testID="rider-ride-payment-retry"
            label={
              busy
                ? 'Processing…'
                : snapshot.status === 'failed'
                  ? 'Retry payment'
                  : 'Attempt payment'
            }
            icon="refresh"
            variant="secondary"
            density="compact"
            onPress={onRetryPayment}
            disabled={busy || (errorKind === 'retry' && retryNonRetryable)}
            textScale={textScale}
          />
        ) : (
          <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
            Choose a payment method to continue payment.
          </Text>
        )
      ) : null}
    </View>
  );
}
