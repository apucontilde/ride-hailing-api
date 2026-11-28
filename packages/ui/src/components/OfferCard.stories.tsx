import type { Meta, StoryObj } from '@storybook/react';
import { OfferCard } from './OfferCard';

const meta = {
  title: 'Components/OfferCard',
  component: OfferCard,
} satisfies Meta<typeof OfferCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Countdown: Story = {
  args: {
    pickup: 'Avenida Central',
    dropoff: 'Parque Nacional',
    estimate: '₡ 4,250',
    etaLabel: '6 min away',
    secondsRemaining: 18,
    totalSeconds: 30,
  },
};

export const EtaUnknown: Story = {
  args: {
    pickup: 'Avenida Central',
    dropoff: 'Parque Nacional',
    estimate: '₡ 4,250',
    etaLabel: 'ETA unavailable',
    secondsRemaining: 7,
    totalSeconds: 30,
    variant: 'compact',
    density: 'compact',
  },
};
