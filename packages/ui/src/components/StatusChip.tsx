import { Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { Density, TokenMode } from '../theme/types';

export type StatusChipTone = 'neutral' | 'accent' | 'quiet';

export interface StatusChipProps {
  label: string;
  tone?: StatusChipTone;
  density?: Density;
  mode?: TokenMode;
  testID?: string;
}

export function StatusChip({
  label,
  tone = 'neutral',
  density = 'default',
  mode,
  testID,
}: StatusChipProps) {
  const t = useTheme(mode);
  const background = tone === 'accent' ? t.color.action : t.color.surface;
  const ink = tone === 'accent' ? t.color.actionInk : tone === 'quiet' ? t.color.muted : t.color.fg;

  return (
    <View
      testID={testID}
      style={{
        backgroundColor: background,
        borderColor: t.color.line,
        borderWidth: t.border.width,
        borderRadius: t.radius.sm,
        paddingHorizontal: density === 'compact' ? t.space[1] : t.space[2],
        paddingVertical: t.space[1],
      }}
    >
      <Text style={{ color: ink, fontSize: t.font.base }}>{label}</Text>
    </View>
  );
}
