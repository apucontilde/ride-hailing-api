import type { Meta, StoryObj } from '@storybook/react';
import { StatusChip } from './StatusChip';
import { SectionHeader } from './SectionHeader';

const meta = {
  title: 'Components/SectionHeader',
  component: SectionHeader,
} satisfies Meta<typeof SectionHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Plain: Story = { args: { title: 'Choose a ride' } };

export const WithMicroLabel: Story = {
  args: {
    title: 'Live quote',
    eyebrow: 'Fares',
    trailing: <StatusChip label="Updating" tone="quiet" density="compact" />,
  },
};
