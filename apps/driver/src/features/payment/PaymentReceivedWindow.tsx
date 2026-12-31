import { Text, View } from 'react-native';
import { Button, ErrorRow, ModalWindow, TierRow, useTheme } from '@poc/ui';
import {
  CASH_LABEL,
  CASH_SUPPORTING_COPY,
  PAYMENT_LOADING_TOTAL_LABEL,
  PAYMENT_NOT_NOW_LABEL,
  PAYMENT_RECEIVED_BUSY_LABEL,
  PAYMENT_RECEIVED_TITLE,
  PAYMENT_RETRY_LABEL,
  PAYMENT_TRIP_TOTAL_LABEL,
} from '../../core/receipt';

/** Contract selectors for the driver Payment received window. */
export const PAYMENT_RECEIVED_TEST_IDS = {
  root: 'driver-payment-received',
  total: 'driver-payment-received-total',
  confirm: 'driver-payment-received-confirm',
  notNow: 'driver-payment-received-not-now',
  error: 'driver-payment-received-error',
  loadingTotal: 'driver-payment-received-loading-total',
  retryTotal: 'driver-payment-received-retry-total',
} as const;

export interface PaymentReceivedWindowProps {
  /** Rendered only while open/eligible (completed + Cash + pending). */
  readonly visible: boolean;
  /** API-currency formatted trip total; never fabricated when undefined. */
  readonly total?: string | undefined;
  readonly totalLoading?: boolean;
  readonly totalError?: string | undefined;
  readonly onRetryTotal?: (() => void) | undefined;
  readonly busy?: boolean;
  /** Public API error message rendered verbatim; Retry only for retryable errors. */
  readonly error?: string | undefined;
  readonly errorRetryable?: boolean;
  readonly onConfirm: () => void;
  readonly onRetryConfirm?: (() => void) | undefined;
  readonly onDismiss: () => void;
  /** Disables confirm without fabricating a confirmed state (e.g. reconciled conflict). */
  readonly confirmDisabled?: boolean;
  readonly textScale?: number;
}

/**
 * Driver composition over the shared role-agnostic ModalWindow. Owns the
 * approved driver copy/selectors; transport/idempotency live in the controller
 * and App callbacks.
 */
export function PaymentReceivedWindow({
  visible,
  total,
  totalLoading = false,
  totalError,
  onRetryTotal,
  busy = false,
  error,
  errorRetryable = false,
  onConfirm,
  onRetryConfirm,
  onDismiss,
  confirmDisabled = false,
  textScale = 1,
}: PaymentReceivedWindowProps) {
  const theme = useTheme();
  if (!visible) return null;

  const normalizedTotal = typeof total === 'string' && total.trim().length > 0
    ? total.trim()
    : undefined;
  const showTotalLoading = totalLoading || (totalError === undefined && normalizedTotal === undefined);
  const totalReady = !showTotalLoading && totalError === undefined && normalizedTotal !== undefined;
  const confirmDisabledEffective = busy || confirmDisabled || !totalReady;
  const shownError = totalError ?? error;
  const dismissDisabled = busy;

  return (
    <ModalWindow
      open
      onDismiss={onDismiss}
      dismissDisabled={dismissDisabled}
      title={PAYMENT_RECEIVED_TITLE}
      scrimLabel={PAYMENT_NOT_NOW_LABEL}
      liveMessage={shownError}
      testID={PAYMENT_RECEIVED_TEST_IDS.root}
      textScale={textScale}
      density="comfortable"
    >
      <View style={{ gap: theme.space[1] }}>
        <Text
          style={{
            color: theme.color.fg,
            fontSize: theme.font.body * textScale,
            fontWeight: theme.font.strong,
          }}
        >
          {CASH_LABEL}
        </Text>
        <Text
          style={{
            color: theme.color.muted,
            fontSize: theme.font.meta * textScale,
          }}
        >
          {CASH_SUPPORTING_COPY}
        </Text>
      </View>

      {showTotalLoading ? (
        <Text
          testID={PAYMENT_RECEIVED_TEST_IDS.loadingTotal}
          accessibilityLiveRegion="polite"
          style={{ color: theme.color.muted, fontSize: theme.font.body * textScale }}
        >
          {PAYMENT_LOADING_TOTAL_LABEL}
        </Text>
      ) : null}

      {!showTotalLoading && totalError !== undefined ? (
        <>
          <View
            testID={PAYMENT_RECEIVED_TEST_IDS.error}
            accessibilityLiveRegion="polite"
          >
            <ErrorRow
              message={totalError}
              variant="banner"
              density="comfortable"
            />
          </View>
          {onRetryTotal ? (
            <Button
              testID={PAYMENT_RECEIVED_TEST_IDS.retryTotal}
              label={PAYMENT_RETRY_LABEL}
              icon="refresh"
              variant="secondary"
              density="comfortable"
              onPress={onRetryTotal}
              disabled={busy}
              textScale={textScale}
            />
          ) : null}
        </>
      ) : null}

      {totalReady ? (
        <TierRow
          testID={PAYMENT_RECEIVED_TEST_IDS.total}
          label={PAYMENT_TRIP_TOTAL_LABEL}
          total={normalizedTotal}
          variant="static"
          density="comfortable"
          textScale={textScale}
          accessibilityLabel={`${PAYMENT_TRIP_TOTAL_LABEL}: ${normalizedTotal}`}
        />
      ) : null}

      {totalError === undefined && error !== undefined ? (
        <View
          testID={PAYMENT_RECEIVED_TEST_IDS.error}
          accessibilityLiveRegion="polite"
        >
          <ErrorRow
            message={error}
            onRetry={errorRetryable && onRetryConfirm ? onRetryConfirm : undefined}
            retryLabel={PAYMENT_RETRY_LABEL}
            variant="banner"
            density="comfortable"
          />
        </View>
      ) : null}

      <Button
        testID={PAYMENT_RECEIVED_TEST_IDS.confirm}
        label={busy ? PAYMENT_RECEIVED_BUSY_LABEL : PAYMENT_RECEIVED_TITLE}
        icon="check"
        variant="primary"
        density="comfortable"
        onPress={onConfirm}
        disabled={confirmDisabledEffective}
        textScale={textScale}
        accessibilityState={{ busy, disabled: confirmDisabledEffective }}
      />
      <Button
        testID={PAYMENT_RECEIVED_TEST_IDS.notNow}
        label={PAYMENT_NOT_NOW_LABEL}
        variant="secondary"
        density="comfortable"
        onPress={onDismiss}
        disabled={dismissDisabled}
        textScale={textScale}
      />
    </ModalWindow>
  );
}
