import type { Meta, StoryObj } from '@storybook/react';
import { View } from 'react-native';
import { ErrorRow } from './ErrorRow';
import { MapOverlay } from './MapOverlay';
import { OfferCard } from './OfferCard';

const meta = {
  title: 'Components/OfferCard',
  component: OfferCard,
} satisfies Meta<typeof OfferCard>;

export default meta;
type Story = StoryObj<typeof meta>;

const commonArgs = {
  pickup: 'Avenida Central',
  dropoff: 'Parque Nacional',
  estimate: '₡ 4,250',
  etaLabel: '6 min away',
  mode: 'driver' as const,
};

export const Countdown100: Story = {
  args: {
    ...commonArgs,
    countdownLabel: '00:30',
    countdownState: '100',
    secondsRemaining: 30,
    totalSeconds: 30,
  },
};

export const Countdown50: Story = {
  args: {
    ...commonArgs,
    countdownLabel: '00:15',
    countdownState: '50',
    secondsRemaining: 15,
    totalSeconds: 30,
  },
};

export const Countdown0: Story = {
  args: {
    ...commonArgs,
    countdownLabel: '00:00',
    countdownState: '0',
    secondsRemaining: 0,
    totalSeconds: 30,
    dismissLabel: 'Dismiss',
    onDismiss: () => undefined,
    dismissTestID: 'driver-offer-dismiss',
  },
};

export const EtaUnknown: Story = {
  args: {
    ...commonArgs,
    etaLabel: 'ETA unavailable',
    countdownLabel: '00:18',
    countdownState: '100',
    secondsRemaining: 18,
    totalSeconds: 30,
  },
};

export const RouteEstimate: Story = {
  args: {
    ...commonArgs,
    countdownLabel: '00:24',
    countdownState: '100',
    secondsRemaining: 24,
    totalSeconds: 30,
    honestyContent: (
      <View>
        <MapOverlay tone="estimate" caption="Estimated · not fully road-routed" floating={false} density="compact" />
      </View>
    ),
  },
};

export const RouteError: Story = {
  args: {
    ...commonArgs,
    countdownLabel: '00:24',
    countdownState: '100',
    secondsRemaining: 24,
    totalSeconds: 30,
    honestyContent: (
      <ErrorRow
        message="Route unavailable."
        onRetry={() => undefined}
        retryLabel="Retry"
        density="compact"
      />
    ),
  },
};

export const MissingDetails: Story = {
  args: {
    pickup: 'Pickup details unavailable',
    dropoff: 'Dropoff details unavailable',
    estimate: 'Amount unavailable',
    etaLabel: 'ETA unavailable',
    countdownLabel: 'Awaiting API expiry',
    mode: 'driver',
  },
};
