import type { Meta, StoryObj } from '@storybook/react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, headingText, metaText, numericText } from '../theme/style';
import { Button } from './Button';
import { Sheet } from './Sheet';
import { StatusChip } from './StatusChip';
import { TierRow } from './TierRow';
import {
  StoryCard,
  StoryScreenFrame,
  StoryTopBar,
} from './RiderCompositionFixtures';

type CancellationView = 'success' | 'receiptFailed' | 'receiptPending' | 'receiptPaid' | 'historyCancelled';

interface RiderCancellationStateProps {
  readonly view?: CancellationView;
  readonly textScale?: number;
}

function CancellationReceipt({
  paymentStatus,
  textScale,
  canRetry,
}: {
  readonly paymentStatus: string;
  readonly textScale: number;
  readonly canRetry: boolean;
}) {
  const t = useTheme();
  return (
    <View
      testID="rider-receipt-cancellation"
      style={{
        gap: t.space[1],
        padding: t.space[2],
        backgroundColor: t.color.surface,
        borderColor: t.color.line,
        borderWidth: t.border.width,
        borderRadius: t.radius.md,
      }}
    >
      <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>
        Cancellation
      </Text>
      <TierRow
        label="Reason"
        total="Rider changed plans"
        variant="static"
        density="compact"
        textScale={textScale}
      />
      <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>
        Cancelled by rider
      </Text>
      <TierRow
        label="Cancellation fee"
        total="$5.00"
        variant="static"
        density="compact"
        textScale={textScale}
      />
      <View style={{ gap: t.space[1], paddingTop: t.space[1] }}>
        <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>
          Cancellation fee payment
        </Text>
        <TierRow
          label="Status"
          total={paymentStatus}
          variant="static"
          density="compact"
          textScale={textScale}
        />
        <TierRow
          label="Amount"
          total="$5.00"
          variant="static"
          density="compact"
          textScale={textScale}
        />
      </View>
      {canRetry ? (
        <Button
          testID="rider-cancel-fee-retry"
          label="Retry cancellation fee"
          icon="refresh"
          variant="secondary"
          density="compact"
          textScale={textScale}
        />
      ) : null}
    </View>
  );
}

function RiderCancellationState({
  view = 'success',
  textScale = 1,
}: RiderCancellationStateProps) {
  const t = useTheme();
  const receiptStatus = view === 'receiptFailed'
    ? 'Payment failed'
    : view === 'receiptPending'
      ? 'Payment pending'
      : 'Paid';
  return (
    <StoryScreenFrame
      testID={view === 'historyCancelled' ? 'rider-history' : view === 'success' ? 'rider-home' : 'rider-receipt'}
    >
      <View style={{ flex: 1 }}>
        <StoryTopBar variant={view === 'historyCancelled' ? 'section' : 'home'} textScale={textScale} />
        <ScrollView
          style={{ flex: 1, backgroundColor: t.color.bg }}
          contentContainerStyle={{ padding: t.space[4], gap: t.space[3] }}
        >
          {view === 'success' ? (
            <StoryCard testID="rider-cancel-success">
              <View style={{ gap: t.space[2] }}>
                <Text
                  style={{
                    color: t.color.fg,
                    ...headingText(t),
                    fontSize: t.font.heading * textScale,
                  }}
                >
                  Ride cancelled
                </Text>
                <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
                  Rider changed plans
                </Text>
                <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>
                  Cancelled by rider
                </Text>
                <Text style={{ color: t.color.fg, ...numericText(t), fontSize: t.font.body * textScale }}>
                  Cancellation fee $5.00
                </Text>
                <Button label="Continue" variant="secondary" density="compact" textScale={textScale} />
              </View>
            </StoryCard>
          ) : null}

          {view === 'receiptFailed' || view === 'receiptPending' || view === 'receiptPaid' ? (
            <>
              <Text
                style={{
                  color: t.color.fg,
                  ...headingText(t),
                  fontSize: t.font.heading * textScale,
                }}
              >
                Ride cancelled
              </Text>
              <CancellationReceipt
                paymentStatus={receiptStatus}
                textScale={textScale}
                canRetry={view !== 'receiptPaid'}
              />
            </>
          ) : null}

          {view === 'historyCancelled' ? (
            <Sheet title="Past trips" density="comfortable" variant="flat">
              <Pressable
                testID="rider-history-row-cancelled-1"
                accessibilityRole="button"
                accessibilityLabel="Ride cancelled, pickup to destination"
                style={{
                  minHeight: t.size.touchMin,
                  padding: t.space[3],
                  gap: t.space[2],
                  backgroundColor: t.color.surface,
                  borderColor: t.color.line,
                  borderWidth: t.border.width,
                  borderRadius: t.radius.md,
                }}
              >
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: t.space[2] }}>
                  <StatusChip label="Ride cancelled" tone="neutral" density="compact" textScale={textScale} />
                  <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>
                    20 Dec
                  </Text>
                </View>
                <View testID="rider-history-cancel-fee" style={{ gap: t.space[1] }}>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.space[2] }}>
                    <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
                      Rider changed plans
                    </Text>
                    <StatusChip label="$5.00" tone="accent" density="compact" textScale={textScale} />
                  </View>
                  <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>
                    Cancelled by rider
                  </Text>
                  <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>
                    Payment failed · $5.00
                  </Text>
                </View>
                <Text style={{ color: t.color.fg, ...numericText(t), fontSize: t.font.body * textScale }}>
                  $0.00
                </Text>
              </Pressable>
              <Button label="Load more" icon="refresh" variant="secondary" density="compact" textScale={textScale} />
            </Sheet>
          ) : null}
        </ScrollView>
      </View>
    </StoryScreenFrame>
  );
}

const meta = {
  title: 'Compositions/RiderCancellationStates',
  component: RiderCancellationState,
} satisfies Meta<typeof RiderCancellationState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Success: Story = { args: { view: 'success' } };
export const ReceiptFailed: Story = { args: { view: 'receiptFailed' } };
export const ReceiptPending: Story = { args: { view: 'receiptPending' } };
export const ReceiptPaid: Story = { args: { view: 'receiptPaid' } };
export const HistoryCancelled: Story = { args: { view: 'historyCancelled' } };
export const TextScale200: Story = { args: { view: 'success', textScale: 2 } };
