import type { Meta, StoryObj } from '@storybook/react';
import { AppearanceControl } from './AppearanceControl';

const meta = {
  title: 'Components/AppearanceControl',
  component: AppearanceControl,
} satisfies Meta<typeof AppearanceControl>;

export default meta;
type Story = StoryObj<typeof meta>;

export const System: Story = {
  args: { value: 'system', onChange: () => undefined },
};

export const DarkSelected: Story = {
  args: { value: 'dark', onChange: () => undefined },
};
