import type { ReactNode } from 'react';
import { Text, View, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { Density, TokenMode } from '../theme/types';
import { Icon } from '../icons/Icon';

export type MapOverlayTone = 'ready' | 'estimate' | 'error';

export interface MapOverlayProps {
  children?: ReactNode;
  /** Caller supplies the route-honesty caption from API data, not a client guess. */
  caption?: string;
  tone?: MapOverlayTone;
  position?: 'top' | 'bottom';
  floating?: boolean;
  density?: Density;
  mode?: TokenMode;
  textScale?: number;
}

export function MapOverlay({
  children,
  caption,
  tone = 'ready',
  position = 'top',
  floating = true,
  density = 'default',
  mode,
  textScale = 1,
}: MapOverlayProps) {
  const t = useTheme(mode);
  const floatStyle = {
    position: 'absolute',
    left: t.space[3],
    right: t.space[3],
    ...(position === 'bottom' ? { bottom: t.space[3] } : { top: t.space[3] }),
  } as unknown as ViewStyle;

  const borderColor =
    tone === 'ready' ? t.color.route : tone === 'error' ? t.color.fg : t.color.line;
  const borderWidth = tone === 'ready' ? t.size.routeWidth : t.border.width;

  return (
    <View
      style={{
        backgroundColor: t.color.surface,
        borderColor,
        borderWidth,
        borderStyle: tone === 'estimate' ? 'dashed' : (t.border.style as 'solid'),
        borderRadius: t.radius.md,
        padding: density === 'compact' ? t.space[2] : t.space[3],
        gap: t.space[2],
        ...(floating ? floatStyle : {}),
      }}
    >
      {caption ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space[2] }}>
          <Icon
            name={tone === 'error' ? 'alert-circle' : tone === 'estimate' ? 'info' : 'check-circle'}
            size={t.font.heading}
            color={t.color.fg}
          />
          <Text style={{ color: t.color.fg, fontSize: t.font.base * textScale, flex: 1 }}>{caption}</Text>
        </View>
      ) : null}
      {children}
    </View>
  );
}
