import { Text, View, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { numericText } from '../theme/style';
import type { Density, TokenMode } from '../theme/types';
import { Button } from './Button';

export type OfferCardVariant = 'full' | 'compact';

export interface OfferCardProps {
  pickup: string;
  dropoff: string;
  /** Already formatted from API cents + currency. */
  estimate: string;
  /** "ETA unavailable" when the API sends eta_seconds = 300. */
  etaLabel?: string;
  secondsRemaining?: number;
  totalSeconds?: number;
  onAccept?: () => void;
  onPass?: () => void;
  variant?: OfferCardVariant;
  density?: Density;
  mode?: TokenMode;
}

export function OfferCard({
  pickup,
  dropoff,
  estimate,
  etaLabel,
  secondsRemaining,
  totalSeconds,
  onAccept,
  onPass,
  variant = 'full',
  density = 'default',
  mode,
}: OfferCardProps) {
  const t = useTheme(mode);
  const total = totalSeconds && totalSeconds > 0 ? totalSeconds : 0;
  const remaining = secondsRemaining ?? total;
  const ratio = total > 0 ? Math.max(0, Math.min(1, remaining / total)) : 1;
  const countdownStyle = {
    width: `${ratio * 100}%`,
    transitionProperty: 'width',
    transitionDuration: t.duration.fast,
    transitionTimingFunction: 'linear',
  } as unknown as ViewStyle;

  return (
    <View
      style={{
        backgroundColor: t.color.surface,
        borderColor: t.color.line,
        borderWidth: t.border.width,
        borderRadius: t.radius.lg,
        padding: density === 'compact' ? t.space[3] : t.space[4],
        gap: t.space[3],
      }}
    >
      <View style={{ gap: t.space[2] }}>
        <Text style={{ color: t.color.fg, fontSize: t.font.base }}>{pickup}</Text>
        {variant === 'compact' ? null : (
          <Text style={{ color: t.color.muted, fontSize: t.font.base }}>{dropoff}</Text>
        )}
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.space[3] }}>
        <Text style={{ color: t.color.fg, fontSize: t.font.base, ...numericText(t) }}>{estimate}</Text>
        {etaLabel ? <Text style={{ color: t.color.muted, fontSize: t.font.base }}>{etaLabel}</Text> : null}
      </View>
      {total > 0 ? (
        <View style={{ height: t.space[1], backgroundColor: t.color.line, borderRadius: t.radius.sm }}>
          <View style={[{ height: t.space[1], backgroundColor: t.color.action, borderRadius: t.radius.sm }, countdownStyle]} />
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', gap: t.space[2] }}>
        <View style={{ flex: 1 }}>
          <Button label="Pass" onPress={onPass} variant="secondary" density={density} mode={mode} />
        </View>
        <View style={{ flex: 1 }}>
          <Button label="Accept" onPress={onAccept} variant="primary" density={density} mode={mode} />
        </View>
      </View>
    </View>
  );
}
