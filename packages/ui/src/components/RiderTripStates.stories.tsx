import type { Meta, StoryObj } from '@storybook/react';
import { ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, numericText } from '../theme/style';
import { Button } from './Button';
import { MapOverlay } from './MapOverlay';
import { SectionHeader } from './SectionHeader';
import { StatusChip } from './StatusChip';

interface RiderTripStateProps {
  title: string;
  eyebrow: string;
  supporting?: string;
  etaUnknown?: boolean;
  estimate?: boolean;
  error?: boolean;
  receipt?: boolean;
  textScale?: number;
}

function RiderTripState({
  title,
  eyebrow,
  supporting,
  etaUnknown,
  estimate,
  error,
  receipt,
  textScale = 1,
}: RiderTripStateProps) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, flexDirection: 'row', backgroundColor: t.color.bg }}>
      {receipt ? null : (
        <View style={{ flex: 58, backgroundColor: t.color.mapBg, justifyContent: 'flex-end', padding: t.space[2], gap: t.space[2] }}>
          {estimate ? <MapOverlay tone="estimate" caption="Estimated · not fully road-routed" floating={false} density="compact" textScale={textScale} /> : null}
          {etaUnknown ? <StatusChip label="ETA unavailable" tone="neutral" density="compact" textScale={textScale} /> : null}
        </View>
      )}
      <View
        style={{
          flex: receipt ? 1 : 42,
          backgroundColor: t.color.surface,
          padding: t.space[3],
          gap: t.space[2],
        }}
      >
        <SectionHeader title={title} eyebrow={eyebrow} textScale={textScale} />
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: t.space[2] }}>
          {supporting ? <Text style={{ color: t.color.muted, ...bodyText(t), fontSize: t.font.body * textScale }}>{supporting}</Text> : null}
          {receipt ? (
            <View style={{ gap: t.space[1] }}>
              <Text style={{ color: t.color.muted, fontSize: t.font.base * textScale }}>Final charge</Text>
              <Text style={{ color: t.color.fg, fontSize: t.font.base * textScale, ...numericText(t) }}>USD 18.40</Text>
            </View>
          ) : null}
        </ScrollView>
        {error ? <Button label="Retry" icon="refresh" textScale={textScale} /> : null}
        {receipt ? (
          <View style={{ gap: t.space[2] }}>
            <Button label="Rate driver 5 of 5" icon="star" variant="secondary" textScale={textScale} />
            <Button label="Done" icon="check" textScale={textScale} />
          </View>
        ) : null}
      </View>
    </View>
  );
}

const meta = {
  title: 'Compositions/RiderTripStates',
  component: RiderTripState,
} satisfies Meta<typeof RiderTripState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Matching: Story = {
  args: { title: 'Finding a driver', eyebrow: 'FINDING A DRIVER', etaUnknown: true },
};

export const EstimatedMatching: Story = {
  args: { title: 'Finding a driver', eyebrow: 'FINDING A DRIVER', estimate: true, etaUnknown: true },
};

export const Accepted: Story = {
  args: { title: 'Driver on the way', eyebrow: 'DRIVER ASSIGNED', supporting: 'ETA 4 min' },
};

export const Arrived: Story = {
  args: { title: 'Driver arrived', eyebrow: 'PICKUP', supporting: 'Waiting at pickup' },
};

export const InProgress: Story = {
  args: { title: 'On the way', eyebrow: 'LIVE TRIP', supporting: 'Destination · Escazú' },
};

export const CompletedReceipt: Story = {
  args: { title: 'Ride complete', eyebrow: 'RECEIPT', receipt: true },
};

export const Error: Story = {
  args: { title: 'Route unavailable.', eyebrow: 'RIDE ERROR', error: true, estimate: false },
};

export const Text200Percent: Story = {
  args: {
    title: 'Route unavailable.',
    eyebrow: 'RIDE ERROR',
    etaUnknown: true,
    error: true,
    textScale: 2,
  },
};
