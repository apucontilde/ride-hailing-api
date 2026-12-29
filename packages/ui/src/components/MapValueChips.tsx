import { useEffect, useRef, useState } from 'react';
import {
  Text,
  View,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { useReducedMotion } from '../a11y/useReducedMotion';
import { optionalReactNativeExport } from '../optionalReactNative';
import { bodyText } from '../theme/style';
import { useTheme } from '../theme/TokenProvider';
import type { Density, TokenMode } from '../theme/types';
import {
  createChipRotationScheduler,
  MAP_VALUE_CHIPS_INTERVAL_MS,
  motionDurationMs,
  nextChipIndex,
  resolveChipInterval,
  shouldRotateChips,
} from './mapValueChipsModel';

interface AppStateLike {
  readonly currentState?: string;
  addEventListener?: (
    type: 'change',
    handler: (nextState: string) => void,
  ) => { remove?: () => void } | void;
}

interface AnimatedValueLike {
  setValue: (value: number) => void;
}

interface AnimatedTimingConfig {
  readonly toValue: number;
  readonly duration: number;
  readonly easing?: unknown;
  readonly useNativeDriver?: boolean;
}

interface AnimatedCompositeLike {
  start: (callback?: () => void) => void;
  stop: () => void;
}

interface AnimatedEasingLike {
  readonly ease: unknown;
  readonly cubic?: unknown;
  readonly linear?: unknown;
  out: (easing: unknown) => unknown;
}

interface AnimatedLike {
  readonly View: typeof View;
  readonly Text: typeof Text;
  readonly Value: new (value: number) => AnimatedValueLike;
  readonly timing: (
    value: AnimatedValueLike,
    config: AnimatedTimingConfig,
  ) => AnimatedCompositeLike;
  readonly parallel: (
    animations: readonly AnimatedCompositeLike[],
  ) => AnimatedCompositeLike;
  readonly Easing?: AnimatedEasingLike;
}

export interface MapValueChipsProps {
  /** Caller-supplied sentence-case value copy; the primitive never adds copy. */
  readonly items: readonly string[];
  readonly testID?: string;
  readonly intervalMs?: number;
  /** `false` forces the deterministic first-chip frame (stories/tests). */
  readonly animate?: boolean;
  readonly textScale?: number;
  readonly density?: Density;
  readonly mode?: TokenMode;
}

function documentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function isBackgroundState(state: string): boolean {
  return state === 'background' || state === 'inactive';
}

function readInitialActive(): boolean {
  if (documentHidden()) return false;
  const appState = optionalReactNativeExport<AppStateLike>('AppState');
  if (appState && typeof appState.currentState === 'string') {
    return !isBackgroundState(appState.currentState);
  }
  return true;
}

function useAppActive(): boolean {
  const [active, setActive] = useState<boolean>(readInitialActive);

  useEffect(() => {
    let mounted = true;
    const appState = optionalReactNativeExport<AppStateLike>('AppState');
    let subscription: { remove?: () => void } | undefined;
    if (appState && typeof appState.addEventListener === 'function') {
      try {
        const result = appState.addEventListener('change', (next) => {
          if (mounted) setActive(!isBackgroundState(next));
        });
        if (result && typeof result === 'object') {
          subscription = result as { remove?: () => void };
        }
      } catch {
        subscription = undefined;
      }
    }

    const hasDocument =
      typeof document !== 'undefined' && typeof document.addEventListener === 'function';
    const handleVisibility = (): void => {
      if (mounted) setActive(!documentHidden());
    };
    if (hasDocument) document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      mounted = false;
      if (hasDocument) document.removeEventListener('visibilitychange', handleVisibility);
      if (subscription && typeof subscription.remove === 'function') subscription.remove();
    };
  }, []);

  return active;
}

function easingForToken(animated: AnimatedLike | undefined, token: string | undefined): unknown {
  const easing = animated?.Easing;
  if (!easing) return undefined;
  if (token === 'linear') return easing.linear;
  const base = easing.cubic ?? easing.ease;
  return typeof easing.out === 'function' ? easing.out(base) : base;
}

/**
 * Role-agnostic rotating value-chip overlay for maps.
 *
 * Decorative ambient copy: hidden from the accessibility tree, never focusable
 * and never a live region. The caller supplies copy and placement context; this
 * primitive owns the top-center overlay, reserved layout box, 4 s loop,
 * pause/cleanup and reduced-motion static frame.
 */
export function MapValueChips({
  items,
  testID,
  intervalMs = MAP_VALUE_CHIPS_INTERVAL_MS,
  animate = true,
  textScale = 1,
  density = 'default',
  mode,
}: MapValueChipsProps) {
  const t = useTheme(mode);
  const reducedMotion = useReducedMotion();
  const active = useAppActive();
  const count = items.length;
  const itemsKey = items.join('\u0000');
  const [index, setIndex] = useState(0);

  useEffect(() => {
    setIndex(0);
  }, [itemsKey]);

  const rotationEnabled = shouldRotateChips({ count, animate, reducedMotion, active });
  const resolvedInterval = resolveChipInterval(intervalMs);

  useEffect(() => {
    if (!rotationEnabled) return undefined;
    const scheduler = createChipRotationScheduler(resolvedInterval, () => {
      setIndex((current) => nextChipIndex(current, count));
    });
    scheduler.start();
    return () => scheduler.stop();
  }, [rotationEnabled, resolvedInterval, count, itemsKey]);

  const animated = optionalReactNativeExport<AnimatedLike>('Animated');
  const opacityRef = useRef<AnimatedValueLike | null>(null);
  const translateRef = useRef<AnimatedValueLike | null>(null);
  if (animated && opacityRef.current === null) opacityRef.current = new animated.Value(1);
  if (animated && translateRef.current === null) {
    translateRef.current = new animated.Value(0);
  }

  const safeIndex = count > 0 ? Math.min(Math.max(index, 0), count - 1) : 0;
  const label = count > 0 ? items[safeIndex] : undefined;
  const translateOffset = t.space[1];
  const animationEnabled = rotationEnabled && animated !== undefined;

  useEffect(() => {
    if (!animated || !opacityRef.current || !translateRef.current) return undefined;
    if (!animationEnabled) {
      opacityRef.current.setValue(1);
      translateRef.current.setValue(0);
      return undefined;
    }
    opacityRef.current.setValue(0);
    translateRef.current.setValue(translateOffset);
    const duration = motionDurationMs(t.duration.normal);
    const easing = easingForToken(animated, t.easing);
    const animation = animated.parallel([
      animated.timing(opacityRef.current, {
        toValue: 1,
        duration,
        easing,
        useNativeDriver: true,
      }),
      animated.timing(translateRef.current, {
        toValue: 0,
        duration,
        easing,
        useNativeDriver: true,
      }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [
    animated,
    animationEnabled,
    itemsKey,
    safeIndex,
    t.duration.normal,
    t.easing,
    translateOffset,
  ]);

  if (label === undefined) return null;

  const ChipView = animated?.View ?? View;
  const ChipText = animated?.Text ?? Text;
  const chipStyle = (
    animated && opacityRef.current && translateRef.current
      ? {
          opacity: opacityRef.current,
          transform: [{ translateY: translateRef.current }],
        }
      : { opacity: 1, transform: [{ translateY: 0 }] }
  ) as unknown as ViewStyle;
  const textStyle = {
    color: t.color.fg,
    ...bodyText(t),
    fontSize: t.font.meta * textScale,
    textAlign: 'center',
  } as TextStyle;

  return (
    <View
      testID={testID}
      pointerEvents="none"
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      style={{
        position: 'absolute',
        top: t.space[3],
        left: t.space[3],
        right: t.space[3],
        alignItems: 'center',
        zIndex: 3,
      }}
    >
      <View
        style={{
          width: '100%',
          maxWidth: t.size.buttonMaxWidth + t.space[5],
          minHeight: t.font.base * textScale * 2.5 + t.space[3],
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: t.color.surface,
          borderColor: t.color.line,
          borderWidth: t.border.width,
          borderRadius: t.radius.lg,
          paddingHorizontal: density === 'compact' ? t.space[2] : t.space[3],
          paddingVertical: t.space[2],
        }}
      >
        <ChipView style={chipStyle}>
          <ChipText numberOfLines={2} style={textStyle}>
            {label}
          </ChipText>
        </ChipView>
      </View>
    </View>
  );
}
