import { Pressable, Text, type AccessibilityState } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { numericText } from '../theme/style';
import type { Density, TokenMode } from '../theme/types';
import { Icon, type IconName } from '../icons/Icon';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';

export interface ButtonProps {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  /**
   * Stretch to the parent's width. Default false: buttons size to their content
   * and center on the cross axis so a lone button in a column does not span the
   * whole screen. Set true for buttons that share a flex row or an intentional
   * full-width form CTA.
   */
  fullWidth?: boolean;
  density?: Density;
  mode?: TokenMode;
  disabled?: boolean;
  /** Optional leading glyph rendered in the button ink. */
  icon?: IconName;
  iconFilled?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
  /**
   * Allow long labels to wrap onto multiple lines instead of ellipsizing.
   * Defaults to true at 200% text scale (`textScale > 1`) so labels stay
   * readable; pass false to force single-line ellipsis.
   */
  wrapLabel?: boolean;
  testID?: string;
  textScale?: number;
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  fullWidth = false,
  density = 'default',
  mode,
  disabled = false,
  icon,
  iconFilled = false,
  accessibilityLabel,
  accessibilityHint,
  accessibilityState,
  wrapLabel,
  testID,
  textScale = 1,
}: ButtonProps) {
  const t = useTheme(mode);
  const shouldWrapLabel = wrapLabel ?? textScale > 1;
  const horizontal =
    density === 'compact' ? t.space[2] : density === 'comfortable' ? t.space[4] : t.space[3];
  const vertical = density === 'compact' ? t.space[1] : t.space[2];
  const primary = variant === 'primary' && !disabled;
  const destructive = variant === 'danger' && !disabled;
  const background = primary ? t.color.action : destructive ? t.color.danger : t.color.surface;
  const ink = disabled
    ? t.color.muted
    : primary
      ? t.color.actionInk
      : destructive
        ? t.color.dangerInk
        : t.color.fg;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={accessibilityState}
      disabled={disabled}
      onPress={onPress}
      testID={testID}
      style={{
        alignSelf: fullWidth ? 'stretch' : 'center',
        minWidth: t.size.buttonMinWidth,
        maxWidth: t.size.buttonMaxWidth,
        minHeight: t.size.touchMin,
        paddingHorizontal: horizontal,
        paddingVertical: vertical,
        borderRadius: t.radius.md,
        borderWidth: t.border.width,
        borderColor: variant === 'quiet' ? background : t.color.line,
        backgroundColor: background,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: t.space[2],
      }}
    >
      {icon ? (
        <Icon
          name={icon}
          size={Math.round(t.font.heading * textScale)}
          color={ink}
          filled={iconFilled}
        />
      ) : null}
      <Text
        numberOfLines={shouldWrapLabel ? undefined : 1}
        ellipsizeMode={shouldWrapLabel ? undefined : 'tail'}
        style={{
          color: ink,
          fontSize: t.font.base * textScale,
          flexShrink: 1,
          ...(shouldWrapLabel ? { minWidth: 0 } : {}),
          textAlign: 'center',
          ...numericText(t),
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}
