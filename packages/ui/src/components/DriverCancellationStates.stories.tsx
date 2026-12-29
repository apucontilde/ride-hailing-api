import type { Meta, StoryObj } from '@storybook/react';
import { ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, metaText } from '../theme/style';
import { Button } from './Button';
import { Sheet } from './Sheet';
import { TierRow } from './TierRow';

type DriverCancellationView = 'success' | 'receiptCancelled' | 'historyCancelled';

interface DriverCancellationStateProps {
  readonly view?: DriverCancellationView;
  readonly textScale?: number;
}

function DriverCancellationSummary({
  testID,
  feeTestID,
  textScale,
}: {
  readonly testID: string;
  readonly feeTestID: string;
  readonly textScale: number;
}) {
  const t = useTheme();
  return (
    <Sheet title="Cancellation" density="comfortable" variant="flat">
      <View testID={testID} style={{ gap: t.space[2] }}>
        <TierRow
          label="Reason"
          total="Driver unavailable"
          variant="static"
          density="compact"
          testID={`${testID}-reason`}
          textScale={textScale}
        />
        <TierRow
          label="Cancellation fee"
          total="$5.00"
          variant="static"
          density="compact"
          testID={feeTestID}
          textScale={textScale}
        />
        <TierRow
          label="Fault"
          total="Driver"
          variant="static"
          density="compact"
          testID={`${testID}-fault`}
          textScale={textScale}
        />
        <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>
          Driver-fault fee may be assessed to your account.
        </Text>
        <Text style={{ color: t.color.muted, ...bodyText(t), fontSize: t.font.meta * textScale }}>
          Flat tyre
        </Text>
      </View>
    </Sheet>
  );
}

function DriverCancellationState({
  view = 'success',
  textScale = 1,
}: DriverCancellationStateProps) {
  const t = useTheme();
  return (
    <View
      testID={view === 'historyCancelled' ? 'driver-history' : view === 'receiptCancelled' ? 'driver-receipt' : 'driver-app-root'}
      style={{ flex: 1, backgroundColor: t.color.bg }}
    >
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: t.space[3], padding: t.space[3] }}
      >
        {view === 'success' ? (
          <>
            <Sheet title="Ride cancelled" density="comfortable" variant="flat">
              <View
                testID="driver-cancel-success"
                accessibilityLiveRegion="polite"
                style={{ gap: t.space[1] }}
              >
                <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
                  Driver unavailable
                </Text>
                <Text style={{ color: t.color.muted, ...bodyText(t), fontSize: t.font.meta * textScale }}>
                  $5.00
                </Text>
                <Text style={{ color: t.color.muted, ...bodyText(t), fontSize: t.font.meta * textScale }}>
                  Fault: Driver
                </Text>
              </View>
            </Sheet>
            <Button
              label="Go offline"
              icon="power"
              density="comfortable"
              textScale={textScale}
            />
          </>
        ) : null}

        {view === 'receiptCancelled' ? (
          <>
            <Sheet title="Final fare" density="comfortable">
              <TierRow
                label="Total"
                total="$0.00"
                variant="static"
                density="compact"
                testID="driver-receipt-total"
                textScale={textScale}
              />
            </Sheet>
            <DriverCancellationSummary
              testID="driver-receipt-cancellation"
              feeTestID="driver-receipt-cancel-fee"
              textScale={textScale}
            />
            <Button label="Done" icon="check" variant="secondary" density="comfortable" textScale={textScale} />
          </>
        ) : null}

        {view === 'historyCancelled' ? (
          <>
            <Sheet title="Past trips" density="comfortable">
              <View style={{ gap: t.space[2] }}>
                <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
                  Cancelled · Driver unavailable
                </Text>
                <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>
                  E2E Pickup → E2E Destination Plaza
                </Text>
                <Button
                  label="Load more"
                  icon="refresh"
                  variant="secondary"
                  density="compact"
                  textScale={textScale}
                />
              </View>
            </Sheet>
            <DriverCancellationSummary
              testID="driver-history-cancellation"
              feeTestID="driver-history-cancel-fee"
              textScale={textScale}
            />
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const meta = {
  title: 'Compositions/DriverCancellationStates',
  component: DriverCancellationState,
} satisfies Meta<typeof DriverCancellationState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Success: Story = { args: { view: 'success' } };
export const ReceiptCancelled: Story = { args: { view: 'receiptCancelled' } };
export const HistoryCancelled: Story = { args: { view: 'historyCancelled' } };
export const TextScale200: Story = { args: { view: 'receiptCancelled', textScale: 2 } };
