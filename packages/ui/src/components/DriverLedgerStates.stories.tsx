import type { Meta, StoryObj } from '@storybook/react';
import { SafeAreaView, ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, metaText } from '../theme/style';
import { Button } from './Button';
import { ErrorRow } from './ErrorRow';
import { ModalWindow } from './ModalWindow';
import { RatingSheet } from './RatingSheet';
import { Sheet } from './Sheet';
import { TierRow } from './TierRow';
import { TripStateRail } from './TripStateRail';

const CASH_SUPPORTING_COPY =
  'Pay the driver directly. The app only records that payment was received.';
const CASH_DRIVER_PENDING_COPY =
  'Pay the driver directly. The driver confirms receipt in their app.';
const CASH_EARNINGS_PAID_NOTE = 'Paid directly — not part of Available/withdrawable.';

interface DriverLedgerStateProps {
  readonly state?:
    | 'receipt'
    | 'earnings'
    | 'rating'
    | 'cashReceipt'
    | 'cashEarnings'
    | 'cashHistory'
    | 'paymentReceived'
    | 'paymentError';
  readonly textScale?: number;
  readonly safeArea?: boolean;
}

function DriverPaymentReceivedState({
  error,
  textScale = 1,
}: {
  readonly error?: string;
  readonly textScale?: number;
}) {
  const theme = useTheme();
  return (
    <View style={{ flex: 1, minHeight: 520, backgroundColor: theme.color.bg }}>
      <ModalWindow
        open
        onDismiss={() => undefined}
        title="Payment received"
        scrimLabel="Not now"
        testID="driver-payment-received"
        textScale={textScale}
        density="comfortable"
        mode="driver"
      >
        <View style={{ gap: theme.space[1] }}>
          <Text
            style={{
              color: theme.color.fg,
              ...bodyText(theme),
              fontSize: theme.font.body * textScale,
              fontWeight: theme.font.strong,
            }}
          >
            Cash
          </Text>
          <Text
            style={{
              color: theme.color.muted,
              ...metaText(theme),
              fontSize: theme.font.meta * textScale,
            }}
          >
            {CASH_SUPPORTING_COPY}
          </Text>
        </View>
        <TierRow
          testID="driver-payment-received-total"
          label="Trip total"
          total="$19.50"
          variant="static"
          density="comfortable"
          mode="driver"
          textScale={textScale}
          accessibilityLabel="Trip total: $19.50"
        />
        {error ? (
          <View testID="driver-payment-received-error" accessibilityLiveRegion="polite">
            <ErrorRow
              message={error}
              onRetry={() => undefined}
              retryLabel="Retry"
              variant="banner"
              density="comfortable"
              mode="driver"
            />
          </View>
        ) : null}
        <Button
          testID="driver-payment-received-confirm"
          label="Payment received"
          icon="check"
          variant="primary"
          density="comfortable"
          mode="driver"
          textScale={textScale}
        />
        <Button
          testID="driver-payment-received-not-now"
          label="Not now"
          variant="secondary"
          density="comfortable"
          mode="driver"
          textScale={textScale}
        />
      </ModalWindow>
    </View>
  );
}

function DriverCashReceiptState({ textScale = 1 }: { readonly textScale?: number }) {
  const theme = useTheme();
  return (
    <SafeAreaView
      testID="driver-receipt"
      style={{ flex: 1, minHeight: 520, backgroundColor: theme.color.bg }}
    >
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: theme.space[3], padding: theme.space[3] }}
        keyboardShouldPersistTaps="handled"
      >
        <TripStateRail stage="completed" mode="driver" />
        <Sheet title="Final fare" density="comfortable" mode="driver">
          <TierRow
            testID="driver-receipt-total"
            label="Total"
            total="$19.50"
            variant="static"
            density="comfortable"
            mode="driver"
            textScale={textScale}
            accessibilityLabel="Final fare: $19.50"
          />
          <TierRow
            testID="driver-receipt-base"
            label="Base fare"
            total="$12.00"
            variant="static"
            density="compact"
            mode="driver"
            textScale={textScale}
          />
        </Sheet>
        <Sheet title="Rider payment" density="comfortable" variant="flat" mode="driver">
          <View testID="driver-receipt-payment-method" style={{ gap: theme.space[1] }}>
            <Text
              style={{
                color: theme.color.muted,
                ...metaText(theme),
                fontSize: theme.font.meta * textScale,
              }}
            >
              Payment method
            </Text>
            <Text
              style={{
                color: theme.color.fg,
                ...bodyText(theme),
                fontSize: theme.font.body * textScale,
              }}
            >
              Cash
            </Text>
          </View>
          <TierRow
            testID="driver-receipt-payment-status"
            label="Status"
            total="Payment pending"
            variant="static"
            density="compact"
            mode="driver"
            textScale={textScale}
            accessibilityLabel="Rider payment: Payment pending"
          />
          <Text
            style={{
              color: theme.color.muted,
              ...metaText(theme),
              fontSize: theme.font.meta * textScale,
            }}
          >
            {CASH_DRIVER_PENDING_COPY}
          </Text>
          <Button
            testID="driver-receipt-payment-received"
            label="Payment received"
            icon="check"
            variant="primary"
            density="comfortable"
            mode="driver"
            textScale={textScale}
          />
        </Sheet>
        <Sheet title="Earnings" density="comfortable" variant="flat" mode="driver">
          <TierRow
            testID="driver-earnings"
            label="Available"
            total="$45.00"
            variant="static"
            density="compact"
            mode="driver"
            textScale={textScale}
            accessibilityLabel="Available earnings: $45.00"
          />
        </Sheet>
      </ScrollView>
    </SafeAreaView>
  );
}

function DriverCashEarningsState({ textScale = 1 }: { readonly textScale?: number }) {
  const theme = useTheme();
  return (
    <SafeAreaView
      testID="driver-earnings-screen"
      style={{ flex: 1, minHeight: 520, backgroundColor: theme.color.bg }}
    >
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: theme.space[3], padding: theme.space[3] }}
        keyboardShouldPersistTaps="handled"
      >
        <Sheet title="Ledger" density="comfortable" mode="driver">
          <TierRow
            testID="driver-earnings-today"
            label="Today"
            total="$18.40"
            variant="static"
            density="compact"
            mode="driver"
            textScale={textScale}
            accessibilityLabel="Today earnings: $18.40"
          />
          <TierRow
            testID="driver-earnings"
            label="Available"
            total="$45.00"
            variant="static"
            density="compact"
            mode="driver"
            textScale={textScale}
            accessibilityLabel="Available earnings: $45.00"
          />
          <TierRow
            testID="driver-earnings-month"
            label="This month"
            detail="3 trips"
            total="$81.00"
            variant="static"
            density="compact"
            mode="driver"
            textScale={textScale}
            accessibilityLabel="This month earnings: $81.00, 3 trips"
          />
        </Sheet>
        <Sheet title="Earnings" density="comfortable" variant="flat" mode="driver">
          <View
            testID="driver-earnings-cash-section"
            accessibilityLabel="Cash"
            style={{ gap: theme.space[2] }}
          >
            <Text
              style={{
                color: theme.color.fg,
                ...bodyText(theme),
                fontSize: theme.font.body * textScale,
                fontWeight: theme.font.strong,
              }}
            >
              Cash
            </Text>
            <Text
              style={{
                color: theme.color.muted,
                ...metaText(theme),
                fontSize: theme.font.meta * textScale,
              }}
            >
              {CASH_SUPPORTING_COPY}
            </Text>
            <Text
              style={{
                color: theme.color.muted,
                ...metaText(theme),
                fontSize: theme.font.meta * textScale,
              }}
            >
              {CASH_EARNINGS_PAID_NOTE}
            </Text>
            <TierRow
              testID="driver-earnings-cash-total"
              label="Cash total"
              total="$20.00"
              variant="static"
              density="compact"
              mode="driver"
              textScale={textScale}
              accessibilityLabel="Cash total: $20.00"
            />
            <TierRow
              testID="driver-earnings-cash-pending"
              label="Pending"
              total="$12.50"
              variant="static"
              density="compact"
              mode="driver"
              textScale={textScale}
              accessibilityLabel="Cash pending: $12.50"
            />
            <TierRow
              testID="driver-earnings-cash-confirmed"
              label="Confirmed"
              total="$7.50"
              variant="static"
              density="compact"
              mode="driver"
              textScale={textScale}
              accessibilityLabel="Cash confirmed: $7.50"
            />
          </View>
        </Sheet>
      </ScrollView>
    </SafeAreaView>
  );
}

function DriverCashHistoryState({ textScale = 1 }: { readonly textScale?: number }) {
  const theme = useTheme();
  return (
    <SafeAreaView
      testID="driver-history"
      style={{ flex: 1, minHeight: 520, backgroundColor: theme.color.bg }}
    >
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: theme.space[3], padding: theme.space[3] }}
        keyboardShouldPersistTaps="handled"
      >
        <Sheet title="Past trips" density="comfortable" mode="driver">
          <View style={{ gap: theme.space[2] }}>
            <View
              accessibilityRole="button"
              accessibilityLabel="completed, 1 E2E Way to E2E Destination Plaza, $18.40, Cash · Payment pending"
              style={{ minHeight: theme.size.touchMin, padding: theme.space[2] }}
            >
              <Text
                style={{
                  color: theme.color.fg,
                  ...bodyText(theme),
                  fontSize: theme.font.body * textScale,
                  fontWeight: theme.font.strong,
                }}
              >
                completed
              </Text>
              <Text
                style={{
                  color: theme.color.muted,
                  ...metaText(theme),
                  fontSize: theme.font.meta * textScale,
                }}
              >
                1 E2E Way → E2E Destination Plaza
              </Text>
            </View>
            <Text
              testID="driver-history-payment-status-ride-1"
              style={{
                color: theme.color.fg,
                ...metaText(theme),
                fontSize: theme.font.meta * textScale,
              }}
            >
              Cash · Payment pending
            </Text>
            <Button
              testID="driver-history-payment-received-ride-1"
              label="Payment received"
              icon="check"
              variant="primary"
              density="comfortable"
              mode="driver"
              textScale={textScale}
            />
          </View>
        </Sheet>
        <Sheet title="Fare breakdown" density="comfortable" variant="flat" mode="driver">
          <View testID="driver-history-detail-payment-method" style={{ gap: theme.space[1] }}>
            <Text
              style={{
                color: theme.color.muted,
                ...metaText(theme),
                fontSize: theme.font.meta * textScale,
              }}
            >
              Payment method
            </Text>
            <Text
              style={{
                color: theme.color.fg,
                ...bodyText(theme),
                fontSize: theme.font.body * textScale,
              }}
            >
              Cash
            </Text>
          </View>
          <TierRow
            testID="driver-history-detail-payment-status"
            label="Status"
            total="Payment pending"
            variant="static"
            density="compact"
            mode="driver"
            textScale={textScale}
            accessibilityLabel="Payment status: Payment pending"
          />
          <Text
            style={{
              color: theme.color.muted,
              ...metaText(theme),
              fontSize: theme.font.meta * textScale,
            }}
          >
            {CASH_DRIVER_PENDING_COPY}
          </Text>
          <Button
            testID="driver-history-detail-payment-received"
            label="Payment received"
            icon="check"
            variant="primary"
            density="comfortable"
            mode="driver"
            textScale={textScale}
          />
        </Sheet>
      </ScrollView>
    </SafeAreaView>
  );
}

function DriverLedgerState({
  state = 'receipt',
  textScale = 1,
  safeArea = true,
}: DriverLedgerStateProps) {
  const theme = useTheme();

  if (state === 'paymentReceived') {
    return <DriverPaymentReceivedState textScale={textScale} />;
  }
  if (state === 'paymentError') {
    return (
      <DriverPaymentReceivedState
        textScale={textScale}
        error="Payment service unavailable. Please try again."
      />
    );
  }
  if (state === 'cashReceipt') {
    return <DriverCashReceiptState textScale={textScale} />;
  }
  if (state === 'cashEarnings') {
    return <DriverCashEarningsState textScale={textScale} />;
  }
  if (state === 'cashHistory') {
    return <DriverCashHistoryState textScale={textScale} />;
  }

  const content = (
    <View style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: theme.space[3], padding: theme.space[3] }}
      >
        <TripStateRail stage="completed" mode="driver" />
        {state !== 'rating' ? (
          <Sheet title="Final fare" density="comfortable" mode="driver">
            <TierRow
              testID="driver-receipt-total"
              label="Total"
              total="$19.50"
              variant="static"
              density="comfortable"
              mode="driver"
              accessibilityLabel="Final fare: $19.50"
            />
            {[
              ['driver-receipt-base', 'Base fare', '$12.00', undefined],
              ['driver-receipt-distance', 'Distance', '$4.40', undefined],
              ['driver-receipt-time', 'Time', '$2.00', undefined],
              ['driver-receipt-subtotal', 'Subtotal', '$18.40', undefined],
              ['driver-receipt-tax-vat', 'VAT', '$1.60', 'Added to total · CR'],
              ['driver-receipt-fee-platform_fee', 'Platform fee', '$0.50', undefined],
              ['driver-receipt-tax', 'Tax', '$1.60', 'Added $1.60 · Included $0.00'],
              ['driver-receipt-fees', 'Fees', '$0.50', undefined],
              ['driver-receipt-discount', 'Discount', '$1.00', undefined],
            ].map(([testID, label, total, detail]) => (
              <TierRow
                key={testID}
                testID={testID}
                label={label ?? ''}
                detail={detail}
                total={total ?? ''}
                variant="static"
                density="compact"
                mode="driver"
                textScale={textScale}
              />
            ))}
          </Sheet>
        ) : null}

        <Sheet title="Earnings" density="comfortable" variant="flat" mode="driver">
          <TierRow
            label="Today"
            total="$18.40"
            variant="static"
            density="compact"
            mode="driver"
            accessibilityLabel="Today earnings: $18.40"
          />
          <TierRow
            label="Available"
            total="$45.00"
            variant="static"
            density="compact"
            mode="driver"
            accessibilityLabel="Available earnings: $45.00"
          />
          <TierRow
            label="This month"
            detail="3 trips"
            total="$81.00"
            variant="static"
            density="compact"
            mode="driver"
            accessibilityLabel="This month earnings: $81.00, 3 trips"
          />
        </Sheet>

        {safeArea ? (
          <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
            Safe area insets applied
          </Text>
        ) : null}
      </ScrollView>

      <View
        style={{
          gap: theme.space[2],
          padding: theme.space[3],
          paddingTop: theme.space[2],
          backgroundColor: theme.color.bg,
          borderTopWidth: theme.border.width,
          borderTopColor: theme.color.line,
        }}
      >
        {state === 'rating' ? (
          <>
            <Button
              label="Close rating"
              icon="x"
              density="comfortable"
              mode="driver"
              textScale={textScale}
            />
            <RatingSheet
              title="Rate rider"
              commentPlaceholder="What should the rider know?"
              testIDs={{
                scorePrefix: 'driver-rate',
                comment: 'driver-rate-comment',
                submit: 'driver-rate-submit',
                submitted: 'driver-rating-submitted',
                error: 'driver-rating-error',
              }}
              mode="driver"
              textScale={textScale}
              onSubmit={() => true}
            />
          </>
        ) : (
          <Button
            label="Rate rider"
            icon="star"
            density="comfortable"
            mode="driver"
            textScale={textScale}
          />
        )}
        <Button
          label="Done"
          icon="check"
          variant="secondary"
          density="comfortable"
          mode="driver"
          textScale={textScale}
          accessibilityHint="Closes this receipt and returns to online and offers"
        />
      </View>
    </View>
  );

  return safeArea
    ? <SafeAreaView style={{ flex: 1, minHeight: 520, backgroundColor: theme.color.bg }}>{content}</SafeAreaView>
    : content;
}

const meta = {
  title: 'Compositions/DriverLedgerStates',
  component: DriverLedgerState,
} satisfies Meta<typeof DriverLedgerState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Receipt: Story = { args: { state: 'receipt', textScale: 1, safeArea: true } };
export const Earnings: Story = { args: { state: 'earnings', textScale: 1, safeArea: true } };
export const Rating: Story = { args: { state: 'rating', textScale: 1, safeArea: true } };
export const TextScale200: Story = { args: { state: 'rating', textScale: 2, safeArea: true } };
export const TextScale200Receipt: Story = { args: { state: 'receipt', textScale: 2, safeArea: true } };
export const TextScale200Earnings: Story = { args: { state: 'earnings', textScale: 2, safeArea: true } };
export const SmallScreen: Story = { args: { state: 'earnings', textScale: 1, safeArea: true } };
export const PaymentReceived: Story = { args: { state: 'paymentReceived', textScale: 1, safeArea: true } };
export const PaymentError: Story = { args: { state: 'paymentError', textScale: 1, safeArea: true } };
export const CashReceipt: Story = { args: { state: 'cashReceipt', textScale: 1, safeArea: true } };
export const CashEarnings: Story = { args: { state: 'cashEarnings', textScale: 1, safeArea: true } };
export const CashHistory: Story = { args: { state: 'cashHistory', textScale: 1, safeArea: true } };
