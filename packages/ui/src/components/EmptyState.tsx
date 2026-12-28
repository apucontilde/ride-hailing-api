import { Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { Density, TokenMode } from '../theme/types';
import { Icon, type IconName } from '../icons/Icon';
import { Button } from './Button';

export type EmptyStateVariant = 'default' | 'compact';

export interface EmptyStateProps {
  title: string;
  message: string;
  icon?: IconName;
  actionLabel?: string;
  onAction?: () => void;
  variant?: EmptyStateVariant;
  density?: Density;
  mode?: TokenMode;
}

export function EmptyState({
  title,
  message,
  icon,
  actionLabel,
  onAction,
  variant = 'default',
  density = 'default',
  mode,
}: EmptyStateProps) {
  const t = useTheme(mode);
  return (
    <View
      style={{
        backgroundColor: t.color.surface,
        borderColor: t.color.line,
        borderWidth: t.border.width,
        borderRadius: t.radius.md,
        padding: variant === 'compact' ? t.space[3] : t.space[4],
        gap: t.space[3],
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space[2] }}>
        {icon ? <Icon name={icon} size={t.font.heading} color={t.color.muted} /> : null}
        <Text style={{ color: t.color.fg, fontSize: t.font.base, flex: 1 }}>{title}</Text>
      </View>
      <Text style={{ color: t.color.muted, fontSize: t.font.base }}>{message}</Text>
      {actionLabel && onAction ? (
        <Button label={actionLabel} onPress={onAction} variant="secondary" density={density} mode={mode} />
      ) : null}
    </View>
  );
}
