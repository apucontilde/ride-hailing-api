import type { Meta, StoryObj } from '@storybook/react';
import { View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { BackButton } from './BackButton';
import { MenuButton } from './SidebarMenu';
import { TopBar } from './TopBar';

function TopBarScene({ back, title }: { readonly back: boolean; readonly title?: string }) {
  const t = useTheme();
  return (
    <View style={{ width: 390, backgroundColor: t.color.bg }}>
      <TopBar
        leading={
          <>
            <MenuButton onPress={() => undefined} />
            {back ? <BackButton label="Back" onPress={() => undefined} /> : null}
          </>
        }
        eyebrow={back ? 'SEARCH PLACES' : undefined}
        title={title}
      />
    </View>
  );
}

const meta = {
  title: 'Components/TopBar',
  component: TopBarScene,
} satisfies Meta<typeof TopBarScene>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithBackAndMenu: Story = {
  args: { back: true, title: 'Choose destination' },
};
export const MenuOnly: Story = { args: { back: false } };
