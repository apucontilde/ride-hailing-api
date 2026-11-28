import type { Meta, StoryObj } from '@storybook/react';
import { TierRow } from './TierRow';

const meta = {
  title: 'Components/TierRow',
  component: TierRow,
} satisfies Meta<typeof TierRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Selected: Story = {
  args: {
    label: 'Standard',
    total: '₡ 4,250',
    detail: '12 min · 3.2 km',
    badge: 'Best value',
    selected: true,
  },
};

export const EtaUnavailable: Story = {
  args: {
    label: 'Comfort',
    total: '₡ 5,900',
    etaLabel: 'ETA unavailable',
    density: 'compact',
  },
};
