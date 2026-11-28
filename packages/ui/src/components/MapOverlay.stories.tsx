import type { Meta, StoryObj } from '@storybook/react';
import type { ComponentProps } from 'react';
import { View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { MapOverlay } from './MapOverlay';

const meta = {
  title: 'Components/MapOverlay',
  component: MapOverlay,
} satisfies Meta<typeof MapOverlay>;

export default meta;
type Story = StoryObj<typeof meta>;

const onMap = (args: ComponentProps<typeof MapOverlay>) => {
  const t = useTheme(args.mode);
  return (
    <View style={{ backgroundColor: t.color.mapBg, height: t.space[5] * 8, borderRadius: t.radius.md }}>
      <MapOverlay {...args} />
    </View>
  );
};

export const Ready: Story = {
  args: { caption: 'Route ready', tone: 'ready' },
  render: onMap,
};

export const Estimated: Story = {
  args: { caption: 'Estimated · not fully road-routed', tone: 'estimate', position: 'bottom' },
  render: onMap,
};
