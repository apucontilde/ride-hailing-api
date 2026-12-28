import { useEffect, useRef } from 'react';
import { Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { Density, TokenMode } from '../theme/types';
import { Icon } from '../icons/Icon';

export type ToastTone = 'error' | 'info';

export interface ToastProps {
  /** Public copy from the caller. An empty value renders nothing. */
  message?: string;
  tone?: ToastTone;
  /** Auto-dismiss delay in ms. 0 (or no `onDismiss`) keeps the toast mounted. */
  durationMs?: number;
  /** Fired after `durationMs`; the parent clears `message` to remove the toast. */
  onDismiss?: () => void;
  position?: 'top' | 'bottom';
  density?: Density;
  mode?: TokenMode;
  testID?: string;
}

const DEFAULT_DURATION_MS = 4_000;

/**
 * Transient, floating notice. It never participates in layout and disappears on
 * its own so a one-shot failure is not left as a permanent screen element.
 */
export function Toast({
  message,
  tone = 'info',
  durationMs = DEFAULT_DURATION_MS,
  onDismiss,
  position = 'top',
  density = 'compact',
  mode,
  testID,
}: ToastProps) {
  const t = useTheme(mode);
  const dismissRef = useRef(onDismiss);
  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  useEffect(() => {
    if (!message || durationMs <= 0) return undefined;
    const handle = globalThis.setTimeout(() => dismissRef.current?.(), durationMs);
    return () => globalThis.clearTimeout(handle);
  }, [message, durationMs]);

  if (!message) return null;

  const anchor = position === 'bottom' ? { bottom: t.space[3] } : { top: t.space[3] };

  return (
    <View
      testID={testID}
      pointerEvents="none"
      accessibilityRole="alert"
      accessibilityLiveRegion="assertive"
      style={{
        position: 'absolute',
        left: t.space[3],
        right: t.space[3],
        ...anchor,
      }}
    >
      <View
        style={{
          backgroundColor: t.color.surface,
          borderColor: tone === 'error' ? t.color.fg : t.color.line,
          borderWidth: t.border.width,
          borderRadius: t.radius.md,
          paddingHorizontal: density === 'compact' ? t.space[2] : t.space[3],
          paddingVertical: t.space[2],
          flexDirection: 'row',
          alignItems: 'center',
          gap: t.space[2],
        }}
      >
        <Icon
          name={tone === 'error' ? 'alert-circle' : 'info'}
          size={t.font.heading}
          color={t.color.fg}
        />
        <Text style={{ color: t.color.fg, fontSize: t.font.base, flex: 1 }}>{message}</Text>
      </View>
    </View>
  );
}
