import { Pressable, Text, type AccessibilityState } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { numericText } from '../theme/style';
import type { Density, TokenMode } from '../theme/types';
import { Icon, type IconName } from '../icons/Icon';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet';

export interface ButtonProps {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  density?: Density;
  mode?: TokenMode;
  disabled?: boolean;
  /** Optional leading glyph rendered in the button ink. */
  icon?: IconName;
  iconFilled?: boolean;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
  testID?: string;
  textScale?: number;
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  density = 'default',
  mode,
  disabled = false,
  icon,
  iconFilled = false,
  accessibilityLabel,
  accessibilityHint,
  accessibilityState,
  testID,
  textScale = 1,
}: ButtonProps) {
  const t = useTheme(mode);
  const horizontal =
    density === 'compact' ? t.space[2] : density === 'comfortable' ? t.space[4] : t.space[3];
  const vertical = density === 'compact' ? t.space[1] : t.space[2];
  const emphasized = variant === 'primary' && !disabled;
  const background = emphasized ? t.color.action : t.color.surface;
  const ink = disabled ? t.color.muted : emphasized ? t.color.actionInk : t.color.fg;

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
      <Text style={{ color: ink, fontSize: t.font.base * textScale, ...numericText(t) }}>{label}</Text>
    </Pressable>
  );
}
