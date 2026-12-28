import { SafeAreaView, View } from 'react-native';
import { AppearanceControl, Button, MenuButton, SidebarMenu, useTheme } from '@poc/ui';
import type { AppearancePreference, SidebarMenuItem } from '@poc/ui';
import type { DriverStage } from '../../core/model';

export interface DriverAppMenuProps {
  readonly open: boolean;
  readonly stage: DriverStage;
  readonly appearancePreference: AppearancePreference;
  readonly onOpen: () => void;
  readonly onClose: () => void;
  readonly onAppearanceChange: (preference: AppearancePreference) => void;
  readonly onSignOut: () => void;
}

export function DriverAppMenu({
  open,
  stage,
  appearancePreference,
  onOpen,
  onClose,
  onAppearanceChange,
  onSignOut,
}: DriverAppMenuProps) {
  const t = useTheme();
  const items: readonly SidebarMenuItem[] = [
    {
      id: 'home',
      label: 'Online & offers',
      description: 'Map, online toggle, and offers',
      state: 'available',
      active: stage === 'none',
      onPress: onClose,
    },
    { id: 'earnings', label: 'Earnings', description: 'Today, available, and monthly totals', state: 'planned' },
    { id: 'history', label: 'Trip history', description: 'Past trips and fares', state: 'planned' },
    { id: 'profile', label: 'Profile', description: 'Account details', state: 'planned' },
    { id: 'feedback', label: 'Feedback', description: 'Report a problem', state: 'planned' },
  ];

  return (
    <>
      <View
        pointerEvents="box-none"
        style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 10 }}
      >
        <SafeAreaView pointerEvents="box-none">
          <View pointerEvents="box-none" style={{ alignSelf: 'flex-start', padding: t.space[3] }}>
            <MenuButton testID="driver-menu-open" onPress={onOpen} open={open} />
          </View>
        </SafeAreaView>
      </View>
      <SidebarMenu
        open={open}
        items={items}
        onClose={onClose}
        testID="driver-menu"
        closeTestID="driver-menu-close"
        footer={
          <>
            <AppearanceControl
              value={appearancePreference}
              onChange={onAppearanceChange}
              testID="driver-menu-appearance-settings"
              choiceTestIDPrefix="driver-menu-appearance"
            />
            <Button
              label="Sign out"
              variant="quiet"
              testID="driver-menu-sign-out"
              onPress={onSignOut}
            />
          </>
        }
      />
    </>
  );
}
