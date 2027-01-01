import { Text, View } from 'react-native';
import { Button, ErrorRow, ModalWindow, TierRow, useTheme } from '@poc/ui';
import {
  CASH_CONFIRM_ACTION_LABEL,
  CASH_CONFIRM_BUSY_LABEL,
  CASH_CONFIRM_CONTEXT,
  CASH_CONFIRM_LOADING_TOTAL_LABEL,
  CASH_CONFIRM_NOT_NOW_LABEL,
  CASH_CONFIRM_RETRY_LABEL,
  CASH_CONFIRM_TITLE,
  CASH_CONFIRM_TRIP_TOTAL_LABEL,
} from './cashPaymentConfirmation';

/** Contract selectors for the rider Cash payment confirmation window. */
export const CASH_PAYMENT_CONFIRM_WINDOW_TEST_IDS = {
  root: 'rider-cash-payment-window',
  total: 'rider-cash-payment-window-total',
  confirm: 'rider-cash-payment-window-confirm',
  notNow: 'rider-cash-payment-window-not-now',
  error: 'rider-cash-payment-window-error',
  loadingTotal: 'rider-cash-payment-window-loading-total',
  retryTotal: 'rider-cash-payment-window-retry-total',
} as const;

export interface CashPaymentConfirmationWindowProps {
  /** Rendered only while open/eligible. */
  readonly visible: boolean;
  /** API-currency formatted trip total from the receipt; never fabricated. */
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
  /** Disables confirm without fabricating a reported/paid state. */
  readonly confirmDisabled?: boolean;
  readonly textScale?: number;
}

/**
 * Rider composition over the shared role-agnostic ModalWindow. Owns the
 * approved rider copy/selectors; transport/idempotency live in the controller
 * and App callbacks. Never claims payment settled — Cash `paid` comes only
 * from the driver's confirmation.
 */
export function CashPaymentConfirmationWindow({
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
}: CashPaymentConfirmationWindowProps) {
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
      title={CASH_CONFIRM_TITLE}
      scrimLabel={CASH_CONFIRM_NOT_NOW_LABEL}
      liveMessage={shownError}
      testID={CASH_PAYMENT_CONFIRM_WINDOW_TEST_IDS.root}
      textScale={textScale}
      density="comfortable"
    >
      <Text
        style={{
          color: theme.color.fg,
          fontSize: theme.font.body * textScale,
          fontWeight: theme.font.strong,
        }}
      >
        {CASH_CONFIRM_CONTEXT}
      </Text>

      {showTotalLoading ? (
        <Text
          testID={CASH_PAYMENT_CONFIRM_WINDOW_TEST_IDS.loadingTotal}
          accessibilityLiveRegion="polite"
          style={{ color: theme.color.muted, fontSize: theme.font.body * textScale }}
        >
          {CASH_CONFIRM_LOADING_TOTAL_LABEL}
        </Text>
      ) : null}

      {!showTotalLoading && totalError !== undefined ? (
        <>
          <View
            testID={CASH_PAYMENT_CONFIRM_WINDOW_TEST_IDS.error}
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
              testID={CASH_PAYMENT_CONFIRM_WINDOW_TEST_IDS.retryTotal}
              label={CASH_CONFIRM_RETRY_LABEL}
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
          testID={CASH_PAYMENT_CONFIRM_WINDOW_TEST_IDS.total}
          label={CASH_CONFIRM_TRIP_TOTAL_LABEL}
          total={normalizedTotal}
          variant="static"
          density="comfortable"
          textScale={textScale}
          accessibilityLabel={`${CASH_CONFIRM_TRIP_TOTAL_LABEL}: ${normalizedTotal}`}
        />
      ) : null}

      {totalError === undefined && error !== undefined ? (
        <View
          testID={CASH_PAYMENT_CONFIRM_WINDOW_TEST_IDS.error}
          accessibilityLiveRegion="polite"
        >
          <ErrorRow
            message={error}
            onRetry={errorRetryable && onRetryConfirm ? onRetryConfirm : undefined}
            retryLabel={CASH_CONFIRM_RETRY_LABEL}
            variant="banner"
            density="comfortable"
          />
        </View>
      ) : null}

      <Button
        testID={CASH_PAYMENT_CONFIRM_WINDOW_TEST_IDS.confirm}
        label={busy ? CASH_CONFIRM_BUSY_LABEL : CASH_CONFIRM_ACTION_LABEL}
        icon="check"
        variant="primary"
        density="comfortable"
        onPress={onConfirm}
        disabled={confirmDisabledEffective}
        textScale={textScale}
        accessibilityState={{ busy, disabled: confirmDisabledEffective }}
      />
      <Button
        testID={CASH_PAYMENT_CONFIRM_WINDOW_TEST_IDS.notNow}
        label={CASH_CONFIRM_NOT_NOW_LABEL}
        variant="secondary"
        density="comfortable"
        onPress={onDismiss}
        disabled={dismissDisabled}
        textScale={textScale}
      />
    </ModalWindow>
  );
}
