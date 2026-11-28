import type { Meta, StoryObj } from '@storybook/react';
import { Text } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { Sheet } from './Sheet';

const meta = {
  title: 'Components/Sheet',
  component: Sheet,
} satisfies Meta<typeof Sheet>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Quote: Story = {
  args: {
    title: 'Choose a ride',
    eyebrow: 'Live quote',
    children: 'Fares update with demand.',
  },
};

export const Flat: Story = {
  args: { title: 'Trip details', variant: 'flat', density: 'compact', children: 'Pickup · Downtown' },
  render: (args) => {
    const t = useTheme(args.mode);
    return (
      <Sheet {...args}>
        <Text style={{ color: t.color.muted, fontSize: t.font.base }}>{args.children}</Text>
      </Sheet>
    );
  },
};
