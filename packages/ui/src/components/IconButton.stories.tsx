import type { Meta, StoryObj } from '@storybook/react';
import { View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { IconButton } from './IconButton';

function IconButtonRow() {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: t.space[3] }}>
      <IconButton name="menu" accessibilityLabel="Menu" variant="secondary" />
      <IconButton name="sun" accessibilityLabel="Light" variant="secondary" selected />
      <IconButton name="moon" accessibilityLabel="Dark" variant="secondary" />
      <IconButton name="x" accessibilityLabel="Close" variant="quiet" />
      <IconButton name="star" accessibilityLabel="5 of 5 stars" variant="primary" filled />
      <IconButton name="refresh" accessibilityLabel="Retry" variant="secondary" disabled />
    </View>
  );
}

const meta = {
  title: 'Components/IconButton',
  component: IconButtonRow,
} satisfies Meta<typeof IconButtonRow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Variants: Story = {};
