import type { Meta, StoryObj } from '@storybook/react';
import { StatusChip } from './StatusChip';

const meta = {
  title: 'Components/StatusChip',
  component: StatusChip,
} satisfies Meta<typeof StatusChip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Neutral: Story = { args: { label: 'Driver nearby' } };
export const Accent: Story = { args: { label: 'Accepted', tone: 'accent' } };
