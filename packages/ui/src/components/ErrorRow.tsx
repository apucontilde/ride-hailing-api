import { Pressable, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { Density, TokenMode } from '../theme/types';

export type ErrorRowVariant = 'inline' | 'banner';

export interface ErrorRowProps {
  /** API error.message is rendered verbatim; never replaced with a client guess. */
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  variant?: ErrorRowVariant;
  density?: Density;
  mode?: TokenMode;
  testID?: string;
}

export function ErrorRow({
  message,
  onRetry,
  retryLabel = 'Retry',
  variant = 'banner',
  density = 'default',
  mode,
  testID,
}: ErrorRowProps) {
  const t = useTheme(mode);
  const borderColor = variant === 'inline' ? t.color.surface : t.color.fg;

  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: t.space[3],
        backgroundColor: t.color.surface,
        borderColor,
        borderWidth: t.border.width,
        borderRadius: t.radius.sm,
        paddingHorizontal: density === 'compact' ? t.space[2] : t.space[3],
        paddingVertical: t.space[2],
      }}
    >
      <Text style={{ color: t.color.fg, fontSize: t.font.base, flexShrink: 1 }}>{message}</Text>
      {onRetry ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={retryLabel}
          onPress={onRetry}
          style={{ minHeight: t.size.touchMin, justifyContent: 'center', paddingHorizontal: t.space[2] }}
        >
          <Text style={{ color: t.color.action, fontSize: t.font.base }}>{retryLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
