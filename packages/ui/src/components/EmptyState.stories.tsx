import type { Meta, StoryObj } from '@storybook/react';
import { EmptyState } from './EmptyState';

const meta = {
  title: 'Components/EmptyState',
  component: EmptyState,
} satisfies Meta<typeof EmptyState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NoRides: Story = {
  args: { title: 'No rides yet', message: 'Your completed trips will appear here.' },
};

export const WithAction: Story = {
  args: {
    title: 'No drivers nearby',
    message: 'Try again in a moment.',
    actionLabel: 'Refresh',
    variant: 'compact',
  },
};
