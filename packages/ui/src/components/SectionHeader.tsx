import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { microLabelText } from '../theme/style';
import type { Density, TokenMode } from '../theme/types';

export interface SectionHeaderProps {
  title: string;
  /** The one allowed micro-label style on a screen, supplied by tokens. */
  eyebrow?: string;
  trailing?: ReactNode;
  density?: Density;
  mode?: TokenMode;
}

export function SectionHeader({
  title,
  eyebrow,
  trailing,
  density = 'default',
  mode,
}: SectionHeaderProps) {
  const t = useTheme(mode);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: density === 'compact' ? t.space[2] : density === 'comfortable' ? t.space[4] : t.space[3],
      }}
    >
      <View
        style={{ gap: density === 'comfortable' ? t.space[2] : t.space[1], flexShrink: 1 }}
      >
        {eyebrow ? (
          <Text style={{ color: t.color.muted, ...microLabelText(t) }}>{eyebrow}</Text>
        ) : null}
        <Text style={{ color: t.color.fg, fontSize: t.font.base }}>{title}</Text>
      </View>
      {trailing}
    </View>
  );
}
