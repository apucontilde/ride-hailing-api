import { Pressable } from 'react-native';
import { Icon, useTheme } from '@poc/ui';
import type { LocatorCopy } from './locator';

export interface LocatorControlProps {
  readonly testID: string;
  readonly copy: LocatorCopy;
  readonly onPress: () => void;
}

/** Floating bottom-right map control; keeps clear of the attribution strip. */
export function LocatorControl({ testID, copy, onPress }: LocatorControlProps) {
  const theme = useTheme();
  const iconColor = copy.unavailable
    ? theme.color.muted
    : copy.selected
      ? theme.color.action
      : theme.color.fg;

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
      <Icon name={copy.icon} size={theme.font.base} color={iconColor} />
    </Pressable>
  );
}
