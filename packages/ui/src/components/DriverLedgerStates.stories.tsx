import type { Meta, StoryObj } from '@storybook/react';
import { SafeAreaView, ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText } from '../theme/style';
import { Button } from './Button';
import { RatingSheet } from './RatingSheet';
import { Sheet } from './Sheet';
import { TierRow } from './TierRow';
import { TripStateRail } from './TripStateRail';

interface DriverLedgerStateProps {
  readonly state?: 'receipt' | 'earnings' | 'rating';
  readonly textScale?: number;
  readonly safeArea?: boolean;
}

function DriverLedgerState({
  state = 'receipt',
  textScale = 1,
  safeArea = true,
}: DriverLedgerStateProps) {
  const theme = useTheme();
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
