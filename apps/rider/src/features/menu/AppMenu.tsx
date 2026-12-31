import { BackButton, Button, MenuButton, SidebarMenu, AppearanceControl, TopBar } from '@poc/ui';
import type { AppearancePreference, SidebarMenuItem } from '@poc/ui';
import { useTextScale } from '../a11y/textScale';
import { isRiderMenuSection, type RiderMenuSection, type RiderStage } from '../ride/state';

export interface RiderTopBarProps {
  readonly open: boolean;
  readonly stage: RiderStage;
  /** Shows the place-style Back control while the Home itinerary editor is open. */
  readonly showEditorBack?: boolean;
  readonly onOpen: () => void;
  readonly onBack: () => void;
}

/** Top-bar composition: screen Back on the left, global Menu on the right. */
export function RiderTopBar({
  open,
  stage,
  showEditorBack = false,
  onOpen,
  onBack,
}: RiderTopBarProps) {
  const textScale = useTextScale();
  return (
    <TopBar
      testID="rider-top-bar"
      title="Rider"
      eyebrow="RIDE HAILING"
      textScale={textScale}
      leading={
        <>
          <MenuButton testID="rider-menu-open" onPress={onOpen} open={open} />
          {stage === 'search' || showEditorBack ? (
            <BackButton testID="rider-place-back" onPress={onBack} label="Back" />
          ) : isRiderMenuSection(stage) ? (
            <BackButton testID="rider-section-back" onPress={onBack} label="Back" />
          ) : null}
        </>
      }
    />
  );
}

export interface RiderAppMenuProps {
  readonly open: boolean;
  readonly stage: RiderStage;
  readonly section?: RiderMenuSection | null;
  readonly appearancePreference: AppearancePreference;
  readonly onClose: () => void;
  readonly onHome: () => void;
  readonly onNavigate?: (section: RiderMenuSection) => void;
  readonly onAppearanceChange: (preference: AppearancePreference) => void;
  readonly onSignOut: () => void;
}

export function RiderAppMenu({
  open,
  stage,
  section = null,
  appearancePreference,
  onClose,
  onHome,
  onNavigate,
  onAppearanceChange,
  onSignOut,
}: RiderAppMenuProps) {
  const textScale = useTextScale();
  const activeRide = stage === 'matching' || stage === 'trip';
  const sectionItem = (
    id: RiderMenuSection,
    label: string,
    description: string,
    icon: SidebarMenuItem['icon'],
  ): SidebarMenuItem => ({
    id,
    label,
    description,
    icon,
    state: 'available',
    active: section === id,
    onPress: onNavigate ? () => onNavigate(id) : undefined,
  });
  const items: readonly SidebarMenuItem[] = [
    {
      id: 'home',
      label: activeRide ? 'Current ride' : 'Request a ride',
      description: activeRide ? 'Return to the active trip' : 'Map and live quote',
      icon: 'home',
      state: 'available',
      active: section === null && (stage === 'home' || stage === 'search' || activeRide),
      onPress: onHome,
    },
    sectionItem('history', 'Ride history', 'Past trips and receipts', 'clock'),
    sectionItem('profile', 'Profile', 'Account details', 'user'),
    sectionItem('payments', 'Payment methods', 'Saved methods and default', 'card'),
    sectionItem('safety', 'Safety & SOS', 'Emergency alert from your trip', 'shield'),
    sectionItem('feedback', 'Feedback', 'Report a problem', 'message-square'),
  ];

  return (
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
            icon="log-out"
            variant="quiet"
            testID="rider-menu-sign-out"
            onPress={onSignOut}
            textScale={textScale}
          />
        </>
      }
    />
  );
}
