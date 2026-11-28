import { Pressable, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { numericText } from '../theme/style';
import type { Density, TokenMode } from '../theme/types';
import { StatusChip } from './StatusChip';

export type TierRowVariant = 'selectable' | 'static';

export interface TierRowProps {
  label: string;
  /** Already formatted with the API currency by the caller; no symbol is assumed. */
  total: string;
  detail?: string;
  badge?: string;
  selected?: boolean;
  etaLabel?: string;
  onPress?: () => void;
  variant?: TierRowVariant;
  density?: Density;
  mode?: TokenMode;
  testID?: string;
}

export function TierRow({
  label,
  total,
  detail,
  badge,
  selected = false,
  etaLabel,
  onPress,
  variant = 'selectable',
  density = 'default',
  mode,
  testID,
}: TierRowProps) {
  const t = useTheme(mode);
  const interactive = variant === 'selectable' && Boolean(onPress);

  return (
    <Pressable
      testID={testID}
      accessibilityRole={interactive ? 'button' : undefined}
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
        backgroundColor: t.color.surface,
        borderColor: selected ? t.color.action : t.color.line,
        borderWidth: t.border.width,
        borderRadius: t.radius.md,
      }}
    >
      <View style={{ flexShrink: 1, gap: t.space[1] }}>
        <Text style={{ color: t.color.fg, fontSize: t.font.base }}>{label}</Text>
        {detail ? <Text style={{ color: t.color.muted, fontSize: t.font.base }}>{detail}</Text> : null}
        {etaLabel ? <StatusChip label={etaLabel} tone="quiet" density="compact" mode={mode} /> : null}
      </View>
      <View style={{ alignItems: 'flex-end', gap: t.space[1] }}>
        <Text style={{ color: selected ? t.color.action : t.color.fg, fontSize: t.font.base, ...numericText(t) }}>
          {total}
        </Text>
        {badge ? <StatusChip label={badge} tone={selected ? 'accent' : 'neutral'} density="compact" mode={mode} /> : null}
      </View>
    </Pressable>
  );
}
