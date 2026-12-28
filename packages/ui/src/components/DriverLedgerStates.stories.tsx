import type { Meta, StoryObj } from '@storybook/react';
import { SafeAreaView, ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText } from '../theme/style';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { Sheet } from './Sheet';
import { TextField } from './TextField';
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
              label="Total"
              total="$18.40"
              variant="static"
              density="comfortable"
              mode="driver"
              accessibilityLabel="Final fare: $18.40"
            />
            <TierRow label="Base fare" total="$12.00" variant="static" density="compact" mode="driver" />
            <TierRow label="Distance" total="$4.40" variant="static" density="compact" mode="driver" />
            <TierRow label="Time" total="$2.00" variant="static" density="compact" mode="driver" />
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
            <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
              {[1, 2, 3, 4, 5].map((value) => (
                <View key={value} style={{ flex: 1 }}>
                  <IconButton
                    name="star"
                    filled
                    selected={value === 5}
                    variant={value === 5 ? 'primary' : 'quiet'}
                    density="compact"
                    mode="driver"
                    textScale={textScale}
                    accessibilityLabel={`${String(value)} of 5 stars`}
                  />
                </View>
              ))}
            </View>
            <TextField
              label="Optional comment"
              value=""
              placeholder="What should the rider know?"
              density="comfortable"
              mode="driver"
              textScale={textScale}
            />
            <Button
              label="Submit rating"
              icon="check"
              density="comfortable"
              mode="driver"
              textScale={textScale}
              accessibilityHint="Submits the selected 1 to 5 star rating"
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
