import type { Meta, StoryObj } from '@storybook/react';
import { Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText } from '../theme/style';
import { AppearanceControl } from './AppearanceControl';
import { Button } from './Button';
import { MenuButton, SidebarMenu, type SidebarMenuItem } from './SidebarMenu';

const items: readonly SidebarMenuItem[] = [
  { id: 'home', label: 'Home', description: 'Map and live quote', icon: 'home', state: 'available', active: true, onPress: () => undefined },
  { id: 'history', label: 'History', description: 'Past trips and receipts', icon: 'clock', state: 'planned' },
  { id: 'profile', label: 'Profile', description: 'Account details', icon: 'user', state: 'planned' },
  { id: 'feedback', label: 'Feedback', description: 'Report a problem', icon: 'message-square', state: 'planned' },
];

function MenuScene({ open }: { readonly open: boolean }) {
  const t = useTheme();
  return (
    <View style={{ position: 'relative', height: 560, backgroundColor: t.color.bg }}>
      <View style={{ alignSelf: 'flex-start', padding: t.space[3] }}>
        <MenuButton onPress={() => undefined} open={open} />
      </View>
      <Text style={{ color: t.color.fg, ...bodyText(t), padding: t.space[3] }}>
        Map and primary actions stay reachable beneath the drawer.
      </Text>
      <SidebarMenu
        open={open}
        items={items}
        onClose={() => undefined}
        footer={
          <>
            <AppearanceControl value="system" onChange={() => undefined} />
            <Button label="Sign out" icon="log-out" variant="quiet" onPress={() => undefined} />
          </>
        }
      />
    </View>
  );
}

const meta = {
  title: 'Components/SidebarMenu',
  component: MenuScene,
} satisfies Meta<typeof MenuScene>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = { args: { open: true } };
export const TriggerOnly: Story = { args: { open: false } };
