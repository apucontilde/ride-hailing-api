import type { Meta, StoryObj } from '@storybook/react';
import { BackButton } from './BackButton';

const meta = {
  title: 'Components/BackButton',
  component: BackButton,
} satisfies Meta<typeof BackButton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Bordered: Story = { args: { label: 'Back to map' } };
export const Plain: Story = { args: { label: 'Back', variant: 'plain', density: 'compact' } };
