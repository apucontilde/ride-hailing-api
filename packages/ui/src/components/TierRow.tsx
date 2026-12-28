import { Pressable, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, metaText, numericText } from '../theme/style';
import type { Density, TokenMode } from '../theme/types';
import { Icon } from '../icons/Icon';
import { StatusChip } from './StatusChip';

export type TierRowVariant = 'selectable' | 'static';

export interface TierRowProps {
  label: string;
  /** Already formatted with the API currency by the caller; no symbol is assumed. */
  total: string;
  accessibilityLabel?: string;
  detail?: string;
  badge?: string;
  selected?: boolean;
  etaLabel?: string;
  onPress?: () => void;
  variant?: TierRowVariant;
  density?: Density;
  mode?: TokenMode;
  textScale?: number;
  testID?: string;
}

export function TierRow({
  label,
  total,
  accessibilityLabel,
  detail,
  badge,
  selected = false,
  etaLabel,
  onPress,
  variant = 'selectable',
  density = 'default',
  mode,
  textScale = 1,
  testID,
}: TierRowProps) {
  const t = useTheme(mode);
  const interactive = variant === 'selectable' && Boolean(onPress);

  return (
    <Pressable
      testID={testID}
      accessibilityLabel={accessibilityLabel ?? `${label}: ${total}`}
      accessibilityRole={interactive ? 'button' : undefined}
      accessibilityState={interactive ? { selected } : undefined}
      disabled={!interactive}
      onPress={interactive ? onPress : undefined}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: t.space[3],
        minHeight: t.size.touchMin,
        paddingHorizontal: density === 'compact' ? t.space[2] : t.space[3],
        paddingVertical: t.space[2],
        borderBottomColor: t.color.line,
        borderBottomWidth: t.border.width,
      }}
    >
      <View style={{ flexShrink: 1, gap: t.space[1] }}>
        <Text style={{ color: selected ? t.color.action : t.color.fg, fontWeight: t.font.strong, ...bodyText(t), fontSize: t.font.body * textScale }}>{label}</Text>
        {detail ? <Text style={{ color: t.color.muted, ...metaText(t), fontSize: t.font.meta * textScale }}>{detail}</Text> : null}
        {etaLabel ? <StatusChip label={etaLabel} tone="quiet" density="compact" mode={mode} textScale={textScale} /> : null}
      </View>
      <View style={{ alignItems: 'flex-end', gap: t.space[1] }}>
        <Text style={{ color: selected ? t.color.action : t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale, ...numericText(t) }}>
          {total}
        </Text>
        {selected ? (
          <View accessibilityLabel="Selected" accessibilityRole="image">
            <Icon name="check" size={t.font.body} color={t.color.action} />
          </View>
        ) : null}
        {badge ? <StatusChip label={badge} tone={selected ? 'accent' : 'neutral'} density="compact" mode={mode} textScale={textScale} /> : null}
      </View>
    </Pressable>
  );
}
