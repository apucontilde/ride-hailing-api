import type { Meta, StoryObj } from '@storybook/react';
import { OfferCard } from './OfferCard';

const meta = {
  title: 'Components/OfferCard',
  component: OfferCard,
} satisfies Meta<typeof OfferCard>;

export default meta;
type Story = StoryObj<typeof meta>;

const fullSnapshotArgs = {
  pickupArea: 'Escazú area',
  pickupDistance: '0.8 km away',
  pickupEta: '3 min',
  dropoffArea: 'San José centro',
  tripDistance: '5.4 km',
  tripEta: '13 min',
  stopsLabel: '1 stop',
  payout: '$10.54',
  countdownLabel: '00:30',
  countdownState: '100' as const,
  secondsRemaining: 30,
  totalSeconds: 30,
  mode: 'driver' as const,
};

export const FullSnapshot: Story = {
  args: fullSnapshotArgs,
};

export const Countdown50: Story = {
  args: {
    ...fullSnapshotArgs,
    countdownLabel: '00:15',
    countdownState: '50',
    secondsRemaining: 15,
    totalSeconds: 30,
  },
};

export const Countdown0: Story = {
  args: {
    ...fullSnapshotArgs,
    countdownLabel: '00:00',
    countdownState: '0',
    secondsRemaining: 0,
    totalSeconds: 30,
    dismissLabel: 'Dismiss',
    onDismiss: () => undefined,
  },
};

export const LoadingSnapshot: Story = {
  args: {
    loading: true,
    mode: 'driver',
  },
};

export const MissingFields: Story = {
  args: {
    pickupArea: 'Escazú area',
    payout: '$10.54',
    mode: 'driver',
  },
};

export const UnknownRoute: Story = {
  args: {
    pickupArea: 'Escazú area',
    dropoffArea: 'San José centro',
    payout: '$10.54',
    countdownLabel: '00:24',
    countdownState: '100',
    secondsRemaining: 24,
    totalSeconds: 30,
    mode: 'driver',
  },
};

export const PayoutState: Story = {
  args: {
    pickupArea: 'Escazú area',
    pickupDistance: '1.2 km away',
    payout: '₡ 4,250',
    mode: 'driver',
  },
};
