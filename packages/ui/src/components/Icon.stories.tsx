import type { Meta, StoryObj } from '@storybook/react';
import { Text, View } from 'react-native';
import { ICON_NAMES, Icon } from '../icons/Icon';
import { useTheme } from '../theme/TokenProvider';
import { metaText } from '../theme/style';

function IconGrid() {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: t.space[3] }}>
      {ICON_NAMES.map((name) => (
        <View
          key={name}
          style={{ width: 88, alignItems: 'center', gap: t.space[1], padding: t.space[2] }}
        >
          <Icon name={name} size={t.size.vehicle} />
          <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.micro, textAlign: 'center' }}>
            {name}
          </Text>
        </View>
      ))}
    </View>
  );
}

const meta = {
  title: 'Components/Icon',
  component: IconGrid,
} satisfies Meta<typeof IconGrid>;

export default meta;
type Story = StoryObj<typeof meta>;

export const AllIcons: Story = {};
