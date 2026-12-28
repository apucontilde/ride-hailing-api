import type { Meta, StoryObj } from '@storybook/react';
import { Toast } from './Toast';

const meta = {
  title: 'Components/Toast',
  component: Toast,
} satisfies Meta<typeof Toast>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Message: Story = {
  args: { message: 'Invalid email or password.', tone: 'error' },
};

export const Info: Story = {
  args: { message: 'Signed in successfully.', tone: 'info' },
};
