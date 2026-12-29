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
  canChangeRidePayment,
  canRetryRidePayment,
  paymentMethodDetail,
  paymentMethodLabel,
  paymentStatusFromRide,
  ridePaymentCopy,
  type RiderPaymentMethodView,
} from './payments';
import { PaymentMethodOptionRow } from './PaymentMethodOptionRow';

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
  readonly onChangePaymentMethod: (paymentMethodId: string | null) => void;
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
  onChangePaymentMethod,
  onRetryPayment,
  onRetryChangePaymentMethod,
}: RidePaymentSectionProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const [pickerOpen, setPickerOpen] = useState(false);
  const snapshot = paymentStatusFromRide(ride);
  const copy = ridePaymentCopy(snapshot);
  const currentMethodId = snapshot.methodId;
  const currentMethod = currentMethodId
    ? methods.find((method) => method.id === currentMethodId)
    : undefined;
  const methodLabel = currentMethod
    ? paymentMethodLabel(currentMethod)
    : currentMethodId
      ? 'Saved payment method selected'
      : 'No payment method selected';
  const methodDetail = currentMethod ? paymentMethodDetail(currentMethod) : undefined;
  const canChange = canChangeRidePayment(status, snapshot.status);
  const canRetry = canRetryRidePayment(status, snapshot);
  const completedNonPaid = status === 'completed' && snapshot.status !== 'paid';

  return (
    <View style={{ gap: theme.space[2] }}>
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

      {error ? (
        <ErrorRow
          testID="rider-ride-payment-error"
          message={error}
          variant="banner"
          density="compact"
        />
      ) : null}
      {errorKind === 'retry' && retryNonRetryable ? (
        <Text
          testID="rider-ride-payment-unavailable"
          accessibilityLiveRegion="polite"
          style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}
        >
          Retrying is not available.
        </Text>
      ) : null}
      {errorKind === 'change' && onRetryChangePaymentMethod ? (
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
              <PaymentMethodOptionRow
                testID="rider-ride-payment-option-none"
                label="No payment method"
                selected={currentMethodId === undefined}
                disabled={busy || currentMethodId === undefined}
                onPress={() => onChangePaymentMethod(null)}
              />
              {methods.length === 0 ? (
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  No saved payment methods.
                </Text>
              ) : null}
              {methods.map((method) => (
                <PaymentMethodOptionRow
                  key={method.id}
                  testID={`rider-ride-payment-option-${method.id}`}
                  label={paymentMethodLabel(method)}
                  detail={paymentMethodDetail(method)}
                  selected={currentMethodId === method.id}
                  disabled={busy || currentMethodId === method.id}
                  onPress={() => onChangePaymentMethod(method.id)}
                />
              ))}
            </>
          ) : null}
        </View>
      ) : null}

      {completedNonPaid ? (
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
