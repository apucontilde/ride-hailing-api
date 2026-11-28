import type { Meta, StoryObj } from '@storybook/react';
import { TextField } from './TextField';

const meta = {
  title: 'Components/TextField',
  component: TextField,
} satisfies Meta<typeof TextField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { args: { label: 'Where to?', value: 'Avenida Central' } };
export const Error: Story = {
  args: {
    label: 'Where to?',
    value: '',
    placeholder: 'Search a place',
    variant: 'error',
    helperText: 'Choose a destination',
  },
};
