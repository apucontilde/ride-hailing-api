import { Pressable } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { TokenMode } from '../theme/types';
import { Icon, type IconName } from '../icons/Icon';

export type LocatorControlIcon = 'map-pin' | 'route' | 'alert-circle' | 'refresh';

export interface LocatorControlCopy {
  readonly label: string;
  readonly hint: string;
  readonly icon: LocatorControlIcon;
  readonly selected: boolean;
  readonly busy: boolean;
  readonly unavailable: boolean;
}

export interface LocatorControlProps {
  readonly testID: string;
  readonly copy: LocatorControlCopy;
  readonly onPress: () => void;
  readonly mode?: TokenMode;
}

/**
 * Floating bottom-right map control shared by rider and driver maps.
 *
 * Labels, hints, testIDs and state come from the caller's props; this primitive
 * only resolves the active role theme (48 px rider / 56 px driver touch target)
 * and keeps clear of the attribution strip.
 */
export function LocatorControl({ testID, copy, onPress, mode }: LocatorControlProps) {
  const theme = useTheme(mode);
  const iconColor = copy.unavailable
    ? theme.color.muted
    : copy.selected
      ? theme.color.action
      : theme.color.fg;
  const iconName: IconName = copy.icon;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={copy.label}
      accessibilityHint={copy.hint}
      accessibilityState={{ busy: copy.busy, disabled: copy.busy, selected: copy.selected }}
      accessibilityValue={{ text: copy.unavailable ? 'unavailable' : copy.selected ? 'selected' : 'idle' }}
      disabled={copy.busy}
      onPress={onPress}
      style={{
        position: 'absolute',
        right: theme.space[3],
        bottom: theme.space[5] + theme.space[3],
        zIndex: 2,
        width: theme.size.touchMin,
        height: theme.size.touchMin,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: theme.radius.md,
        borderWidth: theme.border.width,
        borderColor: copy.selected ? theme.color.action : theme.color.line,
        backgroundColor: theme.color.surface,
      }}
    >
      <Icon name={iconName} size={theme.font.base} color={iconColor} />
    </Pressable>
  );
}
