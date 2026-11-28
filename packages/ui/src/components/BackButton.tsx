import { Pressable, Text } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { Density, TokenMode } from '../theme/types';

export type BackButtonVariant = 'bordered' | 'plain';

export interface BackButtonProps {
  onPress?: () => void;
  label?: string;
  variant?: BackButtonVariant;
  density?: Density;
  mode?: TokenMode;
  testID?: string;
}

export function BackButton({
  onPress,
  label = 'Back',
  variant = 'bordered',
  density = 'default',
  mode,
  testID,
}: BackButtonProps) {
  const t = useTheme(mode);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={{
        width: t.size.touchMin,
        height: t.size.touchMin,
        borderRadius: t.radius.md,
        borderWidth: t.border.width,
        borderColor: variant === 'plain' ? t.color.bg : t.color.line,
        backgroundColor: t.color.surface,
        alignItems: 'center',
        justifyContent: 'center',
        padding: density === 'compact' ? t.space[1] : t.space[2],
      }}
    >
      <Text style={{ color: t.color.fg, fontSize: t.font.base }}>{'←'}</Text>
    </Pressable>
  );
}
