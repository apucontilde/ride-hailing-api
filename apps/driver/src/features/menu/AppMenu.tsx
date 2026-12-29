import { AppearanceControl, Button, MenuButton, SidebarMenu, TopBar } from '@poc/ui';
import type { AppearancePreference, SidebarMenuItem } from '@poc/ui';
import type { DriverStage } from '../../core/model';

export interface DriverTopBarProps {
  readonly open: boolean;
  readonly onOpen: () => void;
}

/** Driver has no screen-level Back; the global Menu stays in the trailing slot. */
export function DriverTopBar({ open, onOpen }: DriverTopBarProps) {
  return (
    <TopBar
      testID="driver-top-bar"
      title="Driver"
      eyebrow="RIDE HAILING"
      leading={<MenuButton testID="driver-menu-open" onPress={onOpen} open={open} />}
    />
  );
}

export type DriverSection = 'home' | 'earnings' | 'vehicle' | 'history' | 'profile' | 'feedback';

export interface DriverAppMenuProps {
  readonly open: boolean;
  readonly stage: DriverStage;
  readonly section: DriverSection;
  readonly appearancePreference: AppearancePreference;
  readonly onClose: () => void;
  readonly onNavigate: (section: DriverSection) => void;
  readonly onAppearanceChange: (preference: AppearancePreference) => void;
  readonly onSignOut: () => void;
}

export function DriverAppMenu({
  open,
  stage,
  section,
  appearancePreference,
  onClose,
  onNavigate,
  onAppearanceChange,
  onSignOut,
}: DriverAppMenuProps) {
  const items: readonly SidebarMenuItem[] = [
    {
      id: 'home',
      label: stage === 'none' ? 'Online & offers' : 'Current trip',
      description: stage === 'none' ? 'Map, online toggle, and offers' : 'Return to the active trip',
      icon: 'home',
      state: 'available',
      active: section === 'home',
      onPress: () => onNavigate('home'),
    },
    {
      id: 'earnings',
      label: 'Earnings',
      description: 'Today, available, and monthly totals',
      icon: 'card',
      state: 'available',
      active: section === 'earnings',
      onPress: () => onNavigate('earnings'),
    },
    {
      id: 'vehicle',
      label: 'Vehicle',
      description: 'Vehicle details and plate',
      icon: 'car',
      state: 'available',
      active: section === 'vehicle',
      onPress: () => onNavigate('vehicle'),
    },
    {
      id: 'history',
      label: 'Trip history',
      description: 'Past trips and fares',
      icon: 'clock',
      state: 'available',
      active: section === 'history',
      onPress: () => onNavigate('history'),
    },
    {
      id: 'profile',
      label: 'Profile',
      description: 'Account details',
      icon: 'user',
      state: 'available',
      active: section === 'profile',
      onPress: () => onNavigate('profile'),
    },
    {
      id: 'feedback',
      label: 'Feedback',
      description: 'Report a problem',
      icon: 'message-square',
      state: 'available',
      active: section === 'feedback',
      onPress: () => onNavigate('feedback'),
    },
  ];

  return (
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
            icon="log-out"
            variant="quiet"
            testID="driver-menu-sign-out"
            onPress={onSignOut}
          />
        </>
      }
    />
  );
}
