import type { Meta, StoryObj } from '@storybook/react';
import { ErrorRow } from './ErrorRow';

const meta = {
  title: 'Components/ErrorRow',
  component: ErrorRow,
} satisfies Meta<typeof ErrorRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Retryable: Story = {
  args: { message: 'Route unavailable. Please try again.', onRetry: () => undefined },
};

export const Inline: Story = {
  args: { message: 'Service temporarily unavailable', variant: 'inline', density: 'compact' },
};
