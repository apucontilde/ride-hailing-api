import type { Meta, StoryObj } from '@storybook/react';
import { PlaceResultRow } from './PlaceResultRow';

const meta = {
  title: 'Components/PlaceResultRow',
  component: PlaceResultRow,
} satisfies Meta<typeof PlaceResultRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    name: 'San José Central',
    address: 'Avenida Central, San José',
    onPress: () => undefined,
  },
};

export const NameOnly: Story = {
  args: {
    name: 'Downtown',
    onPress: () => undefined,
  },
};
