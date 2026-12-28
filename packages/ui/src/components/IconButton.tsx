import { Pressable, type AccessibilityState, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { Density, TokenMode } from '../theme/types';
import { Icon, type IconName } from '../icons/Icon';

export type IconButtonVariant = 'primary' | 'secondary' | 'quiet';

export interface IconButtonProps {
  readonly name: IconName;
  readonly accessibilityLabel: string;
  readonly onPress?: () => void;
  readonly variant?: IconButtonVariant;
  readonly density?: Density;
  readonly mode?: TokenMode;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly filled?: boolean;
  /** Icon dimension override; defaults to the theme marker size scaled by textScale. */
  readonly size?: number;
  readonly textScale?: number;
  readonly accessibilityHint?: string;
  readonly accessibilityState?: AccessibilityState;
  readonly testID?: string;
  readonly style?: ViewStyle;
}

/** Square icon-only action with the shared touch target and focus/press surface. */
export function IconButton({
  name,
  accessibilityLabel,
  onPress,
  variant = 'secondary',
  density = 'default',
  mode,
  disabled = false,
  selected = false,
  filled = false,
  size,
  textScale = 1,
  accessibilityHint,
  accessibilityState,
  testID,
  style,
}: IconButtonProps) {
  const t = useTheme(mode);
  const emphasized = (variant === 'primary' || selected) && !disabled;
  const background = emphasized ? t.color.action : t.color.surface;
  const ink = disabled ? t.color.muted : emphasized ? t.color.actionInk : t.color.fg;
  const padding = density === 'compact' ? t.space[1] : t.space[2];
  const dimension = size ?? Math.round(t.size.marker * textScale);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ selected, disabled, ...accessibilityState }}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={[
        {
          minWidth: t.size.touchMin,
          minHeight: t.size.touchMin,
          alignItems: 'center',
          justifyContent: 'center',
          padding,
          borderRadius: t.radius.md,
          borderWidth: t.border.width,
          borderColor: variant === 'quiet' && !selected ? background : emphasized ? t.color.action : t.color.line,
          backgroundColor: background,
        },
        ...(style ? [style] : []),
      ]}
    >
      <Icon name={name} size={dimension} color={ink} filled={filled} />
    </Pressable>
  );
}
