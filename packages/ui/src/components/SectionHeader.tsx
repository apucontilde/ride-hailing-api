import type { ReactNode } from 'react';
import { Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { headingText, microLabelText } from '../theme/style';
import type { Density, TokenMode } from '../theme/types';

export interface SectionHeaderProps {
  title: string;
  /** The one allowed micro-label style on a screen, supplied by tokens. */
  eyebrow?: string;
  trailing?: ReactNode;
  density?: Density;
  mode?: TokenMode;
  textScale?: number;
}

export function SectionHeader({
  title,
  eyebrow,
  trailing,
  density = 'default',
  mode,
  textScale = 1,
}: SectionHeaderProps) {
  const t = useTheme(mode);
  const eyebrowStyle = microLabelText(t);
  const headingStyle = headingText(t);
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
          <Text style={{ color: t.color.muted, ...eyebrowStyle, fontSize: t.font.micro * textScale }}>{eyebrow}</Text>
        ) : null}
        <Text style={{ color: t.color.fg, ...headingStyle, fontSize: t.font.heading * textScale }}>{title}</Text>
      </View>
      {trailing}
    </View>
  );
}
