import type { Meta, StoryObj } from '@storybook/react';
import { ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, metaText, numericText } from '../theme/style';
import { Button } from './Button';
import { ErrorRow } from './ErrorRow';
import { RatingSheet } from './RatingSheet';
import { StatusChip } from './StatusChip';
import { TextField } from './TextField';
import { TierRow } from './TierRow';
import {
  StoryCard,
  StoryLiveStatus,
  StoryScreenFrame,
  StoryTopBar,
} from './RiderCompositionFixtures';

type ReceiptView =
  | 'receipt'
  | 'receiptError'
  | 'ratingOpen'
  | 'tipError'
  | 'paymentRefunded'
  | 'cashPending'
  | 'cashReceived';

interface RiderReceiptStateProps {
  readonly view?: ReceiptView;
  readonly textScale?: number;
  readonly keyboardOpen?: boolean;
}

const RECEIPT_ROWS: ReadonlyArray<readonly [string, string, string, string?]> = [
  ['rider-receipt-base', 'Base fare', 'USD 12.00'],
  ['rider-receipt-distance', 'Distance fare', 'USD 4.40'],
  ['rider-receipt-time', 'Time fare', 'USD 2.00'],
  ['rider-receipt-conditions', 'Conditions', '1.00×'],
  ['rider-receipt-subtotal', 'Subtotal', 'USD 18.40'],
  ['rider-receipt-tax-vat', 'VAT', 'USD 1.60', 'Added to total · CR'],
  ['rider-receipt-fee-platform_fee', 'Platform fee', 'USD 0.50'],
  ['rider-receipt-tax', 'Tax', 'USD 1.60', 'Added USD 1.60 · Included USD 0.00'],
  ['rider-receipt-fees', 'Fees', 'USD 0.50'],
  ['rider-receipt-discount', 'Discount', 'USD 2.00'],
  ['rider-receipt-tip', 'Tip', 'USD 3.00'],
  ['rider-receipt-fare-total', 'Total', 'USD 18.50'],
  ['rider-receipt-grand-total', 'Grand total', 'USD 21.50'],
];

const PAYMENT_ROWS: ReadonlyArray<readonly [string, string, string]> = [
  ['rider-receipt-payment-amount', 'Amount', 'USD 21.50'],
  ['rider-receipt-payment-captured', 'Captured', 'USD 21.50'],
  ['rider-receipt-payment-refunded', 'Refunded', 'USD 0.00'],
  ['rider-receipt-payment-chargeback', 'Chargeback', 'USD 0.00'],
  ['rider-receipt-payment-adjustment', 'Adjustment', 'USD 0.00'],
  ['rider-receipt-payment-net', 'Net', 'USD 21.50'],
];

const REFUNDED_PAYMENT_ROWS: ReadonlyArray<readonly [string, string, string]> = [
  ['rider-receipt-payment-amount', 'Amount', 'USD 21.50'],
  ['rider-receipt-payment-captured', 'Captured', 'USD 21.50'],
  ['rider-receipt-payment-refunded', 'Refunded', 'USD 5.00'],
  ['rider-receipt-payment-chargeback', 'Chargeback', 'USD 0.00'],
  ['rider-receipt-payment-adjustment', 'Adjustment', 'USD 0.00'],
  ['rider-receipt-payment-net', 'Net', 'USD 16.50'],
];

const CASH_PENDING_PAYMENT_ROWS: ReadonlyArray<readonly [string, string, string]> = [
  ['rider-receipt-payment-amount', 'Amount', 'USD 21.50'],
  ['rider-receipt-payment-captured', 'Captured', 'USD 0.00'],
  ['rider-receipt-payment-refunded', 'Refunded', 'USD 0.00'],
  ['rider-receipt-payment-chargeback', 'Chargeback', 'USD 0.00'],
  ['rider-receipt-payment-adjustment', 'Adjustment', 'USD 0.00'],
  ['rider-receipt-payment-net', 'Net', 'USD 0.00'],
];

function RiderReceiptState({
  view = 'receipt',
  textScale = 1,
  keyboardOpen = false,
}: RiderReceiptStateProps) {
  const t = useTheme();
  const receiptError = view === 'receiptError';
  const ratingOpen = view === 'ratingOpen';
  const paymentRefunded = view === 'paymentRefunded';
  const cashPending = view === 'cashPending';
  const cashReceived = view === 'cashReceived';
  const cash = cashPending || cashReceived;
  const paymentStatus = paymentRefunded
    ? 'Partially refunded'
    : cashPending
      ? 'Payment pending'
      : cashReceived
        ? 'Payment received'
        : 'Paid';
  const paymentMethodLabel = cash ? 'Cash' : 'Card';
  const paymentRows = paymentRefunded
    ? REFUNDED_PAYMENT_ROWS
    : cashPending
      ? CASH_PENDING_PAYMENT_ROWS
      : PAYMENT_ROWS;
  return (
    <StoryScreenFrame
      testID="rider-receipt"
      keyboardOpen={keyboardOpen}
    >
      <View style={{ flex: 1 }}>
        <StoryTopBar variant="home" textScale={textScale} />
        <View
          style={{
            flex: 1,
            backgroundColor: t.color.bg,
            padding: t.space[4],
            gap: t.space[3],
          }}
        >
          <StoryLiveStatus title="Ride complete" eyebrow="RECEIPT" textScale={textScale} />
          <ScrollView
            keyboardShouldPersistTaps="handled"
            style={{ flex: 1 }}
            contentContainerStyle={{ gap: t.space[3] }}
          >
            <View style={{ gap: t.space[1] }}>
              <Text style={{ color: t.color.muted, fontSize: t.font.base * textScale }}>
                Final charge
              </Text>
              <View testID="rider-receipt-total">
                <Text
                  style={{
                    color: t.color.fg,
                    fontSize: t.font.title * textScale,
                    ...numericText(t),
                  }}
                >
                  USD 21.50
                </Text>
              </View>
            </View>

            <StoryCard>
              {RECEIPT_ROWS.map(([testID, label, total, detail]) => (
                <TierRow
                  key={testID}
                  testID={testID}
                  label={label}
                  detail={detail}
                  total={total}
                  variant="static"
                  density="compact"
                  textScale={textScale}
                />
              ))}
              <Text style={{ color: t.color.muted, ...metaText(t) }}>
                Escazú region · USD
              </Text>
            </StoryCard>

            {!receiptError ? (
              <StoryCard testID="rider-receipt-payment-summary">
                <Text style={{ color: t.color.muted, ...metaText(t) }}>Payment summary</Text>
                <TierRow
                  testID="rider-receipt-payment-method"
                  label="Method"
                  total={paymentMethodLabel}
                  variant="static"
                  density="compact"
                  textScale={textScale}
                />
                <TierRow
                  testID="rider-receipt-payment-status"
                  label="Status"
                  total={paymentStatus}
                  variant="static"
                  density="compact"
                  textScale={textScale}
                />
                {paymentRows.map(([testID, label, total]) => (
                  <TierRow
                    key={testID}
                    testID={testID}
                    label={label}
                    total={total}
                    variant="static"
                    density="compact"
                    textScale={textScale}
                  />
                ))}
                <View style={{ padding: t.space[2], paddingTop: t.space[1] }}>
                  <Button
                    testID="rider-receipt-payment-refresh"
                    label="Refresh"
                    icon="refresh"
                    variant="secondary"
                    density="compact"
                    textScale={textScale}
                  />
                </View>
              </StoryCard>
            ) : null}

            {receiptError ? (
              <View style={{ gap: t.space[2] }}>
                <ErrorRow testID="rider-receipt-error" message="Receipt unavailable." />
                <Button
                  testID="rider-receipt-retry"
                  label="Retry"
                  icon="refresh"
                  variant="secondary"
                  density="compact"
                  textScale={textScale}
                />
              </View>
            ) : null}

            <StoryCard>
              <View testID="rider-ride-payment-method" style={{ gap: t.space[1] }}>
                <Text style={{ color: t.color.muted, ...metaText(t) }}>Payment method</Text>
                <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
                  {cash ? 'Cash' : 'Visa ···· 4242'}
                </Text>
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space[2] }}>
                <Text style={{ color: t.color.muted, ...metaText(t) }}>Payment status</Text>
                <StatusChip
                  testID="rider-ride-payment-status"
                  label={cashReceived ? 'Payment received' : 'Payment pending'}
                  tone={cashReceived ? 'accent' : 'neutral'}
                  density="compact"
                  textScale={textScale}
                />
              </View>
              {cashPending ? (
                <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>
                  Pay the driver directly. The driver confirms receipt in their app.
                </Text>
              ) : null}
              <Button
                testID="rider-ride-payment-refresh"
                label="Refresh"
                icon="refresh"
                variant="secondary"
                density="compact"
                textScale={textScale}
              />
              {cash ? null : (
                <Button
                  testID="rider-ride-payment-retry"
                  label="Attempt payment"
                  icon="refresh"
                  variant="secondary"
                  density="compact"
                  textScale={textScale}
                />
              )}
            </StoryCard>

            {!receiptError ? (
              <View testID="rider-tip" style={{ gap: t.space[2] }}>
                <Text
                  style={{
                    color: t.color.fg,
                    ...bodyText(t),
                    fontSize: t.font.body * textScale,
                    fontWeight: t.font.strong,
                  }}
                >
                  Add a tip
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space[2] }}>
                  {[
                    ['rider-tip-amount-200', 'USD 2.00'],
                    ['rider-tip-amount-400', 'USD 4.00'],
                    ['rider-tip-amount-600', 'USD 6.00'],
                  ].map(([testID, label], index) => (
                    <Button
                      key={testID}
                      testID={testID}
                      label={label}
                      variant={index === 0 ? 'primary' : 'secondary'}
                      density="compact"
                      accessibilityState={{ selected: index === 0 }}
                      textScale={textScale}
                    />
                  ))}
                </View>
                <TextField
                  label="Custom tip (USD)"
                  testID="rider-tip-custom"
                  value=""
                  placeholder="Enter amount"
                  keyboardType="numeric"
                  autoCapitalize="none"
                  autoCorrect={false}
                  density="compact"
                  textScale={textScale}
                />
                {view === 'tipError' ? (
                  <ErrorRow
                    testID="rider-tip-error"
                    message="Tip could not be saved. Please try again."
                    variant="banner"
                    density="compact"
                  />
                ) : null}
                <Button
                  testID="rider-tip-submit"
                  label="Add tip"
                  icon="check"
                  variant="secondary"
                  density="compact"
                  textScale={textScale}
                />
              </View>
            ) : null}

            {ratingOpen ? (
              <RatingSheet
                title="Rate your driver"
                commentPlaceholder="What should we know about the ride?"
                testIDPrefix="rider-rating"
                onSubmit={() => true}
                textScale={textScale}
              />
            ) : null}
          </ScrollView>
          <View style={{ gap: t.space[2] }}>
            <Button
              testID="rider-receipt-rate"
              label={ratingOpen ? 'Close rating' : 'Rate driver'}
              icon={ratingOpen ? 'x' : 'star'}
              variant="secondary"
              textScale={textScale}
            />
            <Button
              testID="rider-receipt-done"
              label="Done"
              icon="check"
              textScale={textScale}
            />
          </View>
        </View>
      </View>
    </StoryScreenFrame>
  );
}

const meta = {
  title: 'Compositions/RiderReceiptStates',
  component: RiderReceiptState,
} satisfies Meta<typeof RiderReceiptState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Receipt: Story = {
  args: { view: 'receipt' },
};

export const ReceiptError: Story = {
  args: { view: 'receiptError' },
};

export const RatingOpen: Story = {
  args: { view: 'ratingOpen', keyboardOpen: true },
};

export const TipError: Story = {
  args: { view: 'tipError' },
};

export const PaymentRefunded: Story = {
  args: { view: 'paymentRefunded' },
};

export const CashPending: Story = {
  args: { view: 'cashPending' },
};

export const CashReceived: Story = {
  args: { view: 'cashReceived' },
};

export const TextScale200: Story = {
  args: { view: 'ratingOpen', textScale: 2 },
};
