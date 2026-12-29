import type { ReactNode } from 'react';
import { SafeAreaView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { headingText, microLabelText } from '../theme/style';
import type { Density, TokenMode } from '../theme/types';

export interface TopBarProps {
  /** Screen-level navigation, conventionally a BackButton. */
  readonly leading?: ReactNode;
  readonly title?: string;
  readonly eyebrow?: string;
  /** Global navigation (MenuButton) or a screen action. */
  readonly trailing?: ReactNode;
  readonly density?: Density;
  readonly mode?: TokenMode;
  readonly testID?: string;
  readonly textScale?: number;
}

/**
 * Shared authenticated app bar. Layout (not overlay) so leading and trailing
 * controls never stack on top of each other or screen content.
 */
export function TopBar({
  leading,
  title,
  eyebrow,
  trailing,
  density = 'compact',
  mode,
  testID,
  textScale = 1,
}: TopBarProps) {
  const t = useTheme(mode);
  const eyebrowStyle = microLabelText(t);
  const headingStyle = headingText(t);

  return (
    <SafeAreaView style={{ backgroundColor: t.color.bg }}>
      <View
        testID={testID}
        style={{
          minHeight: t.size.touchMin,
          flexDirection: 'row',
          alignItems: 'center',
          gap: t.space[3],
          paddingHorizontal: t.space[3],
          paddingVertical: density === 'compact' ? t.space[1] : t.space[2],
          borderBottomWidth: t.border.width,
          borderBottomColor: t.color.line,
          backgroundColor: t.color.bg,
        }}
      >
        <View
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: 'row',
            alignItems: 'center',
            gap: t.space[2],
          }}
        >
          {leading}
        </View>
        <View
          style={{
            flexShrink: 1,
            alignItems: 'center',
            justifyContent: 'center',
            gap: t.space[1],
          }}
        >
          {eyebrow ? (
            <Text
              numberOfLines={1}
              style={{
                color: t.color.muted,
                ...eyebrowStyle,
                fontSize: t.font.micro * textScale,
                textAlign: 'center',
              }}
            >
              {eyebrow}
            </Text>
          ) : null}
          {title ? (
            <Text
              numberOfLines={1}
              style={{
                color: t.color.fg,
                ...headingStyle,
                fontSize: t.font.heading * textScale,
                textAlign: 'center',
              }}
            >
              {title}
            </Text>
          ) : null}
        </View>
        <View
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'flex-end',
            gap: t.space[2],
          }}
        >
          {trailing}
        </View>
      </View>
    </SafeAreaView>
  );
}
