import type { Meta, StoryObj } from '@storybook/react';
import { RatingSheet } from './RatingSheet';

const meta = {
  title: 'Components/RatingSheet',
  component: RatingSheet,
} satisfies Meta<typeof RatingSheet>;

export default meta;
type Story = StoryObj<typeof meta>;

const commonArgs = {
  title: 'Rate this trip',
  commentPlaceholder: 'What should we know?',
  testIDPrefix: 'trip-rating',
  onSubmit: () => true,
};

export const Default: Story = {
  args: commonArgs,
};

export const Busy: Story = {
  args: { ...commonArgs, busy: true },
};

export const Error: Story = {
  args: {
    ...commonArgs,
    error: 'Rating could not be submitted. Please try again.',
  },
};

export const Submitted: Story = {
  args: { ...commonArgs, submitted: true },
};

/** Controlled locked state via the `submittedScore` compatibility prop. */
export const Locked: Story = {
  args: { ...commonArgs, submittedScore: 4 },
};

export const TextScale200: Story = {
  args: { ...commonArgs, textScale: 2 },
};
