import { Pressable, Text } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { numericText } from '../theme/style';
import type { Density, TokenMode } from '../theme/types';

export type ButtonVariant = 'primary' | 'secondary' | 'quiet';

export interface ButtonProps {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  density?: Density;
  mode?: TokenMode;
  disabled?: boolean;
  accessibilityLabel?: string;
  testID?: string;
}

export function Button({
  label,
  onPress,
  variant = 'primary',
  density = 'default',
  mode,
  disabled = false,
  accessibilityLabel,
  testID,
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
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={{ color: ink, fontSize: t.font.base, ...numericText(t) }}>{label}</Text>
    </Pressable>
  );
}
