import { SafeAreaView, View } from 'react-native';
import { Button, MenuButton, SidebarMenu, AppearanceControl, useTheme } from '@poc/ui';
import type { AppearancePreference, SidebarMenuItem } from '@poc/ui';
import type { RiderStage } from '../ride/state';

export interface RiderAppMenuProps {
  readonly open: boolean;
  readonly stage: RiderStage;
  readonly appearancePreference: AppearancePreference;
  readonly onOpen: () => void;
  readonly onClose: () => void;
  readonly onHome: () => void;
  readonly onAppearanceChange: (preference: AppearancePreference) => void;
  readonly onSignOut: () => void;
}

export function RiderAppMenu({
  open,
  stage,
  appearancePreference,
  onOpen,
  onClose,
  onHome,
  onAppearanceChange,
  onSignOut,
}: RiderAppMenuProps) {
  const t = useTheme();
  const activeRide = stage === 'matching' || stage === 'trip';
  const items: readonly SidebarMenuItem[] = [
    {
      id: 'home',
      label: activeRide ? 'Current ride' : 'Request a ride',
      description: activeRide ? 'Return to the active trip' : 'Map and live quote',
      state: 'available',
      active: stage === 'home' || stage === 'search' || activeRide,
      onPress: onHome,
    },
    { id: 'history', label: 'Ride history', description: 'Past trips and receipts', state: 'planned' },
    { id: 'profile', label: 'Profile', description: 'Account details', state: 'planned' },
    { id: 'safety', label: 'Safety & SOS', description: 'Emergency alert from your trip', state: 'planned' },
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
            <MenuButton testID="rider-menu-open" onPress={onOpen} open={open} />
          </View>
        </SafeAreaView>
      </View>
      <SidebarMenu
        open={open}
        items={items}
        onClose={onClose}
        testID="rider-menu"
        closeTestID="rider-menu-close"
        footer={
          <>
            <AppearanceControl
              value={appearancePreference}
              onChange={onAppearanceChange}
              testID="rider-menu-appearance-settings"
              choiceTestIDPrefix="rider-menu-appearance"
            />
            <Button
              label="Sign out"
              variant="quiet"
              testID="rider-menu-sign-out"
              onPress={onSignOut}
            />
          </>
        }
      />
    </>
  );
}
