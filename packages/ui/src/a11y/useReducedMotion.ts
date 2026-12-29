import { useEffect, useState } from 'react';
import { optionalReactNativeExport } from '../optionalReactNative';

export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

export interface ReducedMotionChangeEvent {
  readonly matches: boolean;
}

export interface MediaQueryListLike {
  readonly matches: boolean;
  addEventListener?: (
    type: 'change',
    listener: (event: ReducedMotionChangeEvent) => void,
  ) => void;
  removeEventListener?: (
    type: 'change',
    listener: (event: ReducedMotionChangeEvent) => void,
  ) => void;
  addListener?: (listener: (event: ReducedMotionChangeEvent) => void) => void;
  removeListener?: (listener: (event: ReducedMotionChangeEvent) => void) => void;
}

export type MatchMediaLike = (query: string) => MediaQueryListLike;

export interface ReducedMotionAccessibilityInfo {
  isReduceMotionEnabled?: () => Promise<boolean>;
  addEventListener?: (
    event: 'reduceMotionChanged',
    handler: (enabled: boolean) => void,
  ) => { remove?: () => void } | void;
  removeEventListener?: (
    event: 'reduceMotionChanged',
    handler: (enabled: boolean) => void,
  ) => void;
}

/** Pure matchMedia read used for the synchronous first frame and by tests. */
export function readReducedMotion(
  matchMedia: MatchMediaLike | undefined,
): boolean | undefined {
  if (typeof matchMedia !== 'function') return undefined;
  try {
    return Boolean(matchMedia(REDUCED_MOTION_QUERY).matches);
  } catch {
    return undefined;
  }
}

/** Subscribes to a media query list using the modern or legacy listener API. */
export function subscribeReducedMotion(
  query: MediaQueryListLike,
  listener: (event: ReducedMotionChangeEvent) => void,
): () => void {
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', listener);
    return () => query.removeEventListener?.('change', listener);
  }
  if (typeof query.addListener === 'function') {
    query.addListener(listener);
    return () => query.removeListener?.(listener);
  }
  return () => undefined;
}

function globalMatchMedia(): MatchMediaLike | undefined {
  const scope = globalThis as { matchMedia?: unknown };
  return typeof scope.matchMedia === 'function' ? (scope.matchMedia as MatchMediaLike) : undefined;
}

function openReducedMotionQuery(
  matchMedia: MatchMediaLike | undefined,
): MediaQueryListLike | undefined {
  if (typeof matchMedia !== 'function') return undefined;
  try {
    return matchMedia(REDUCED_MOTION_QUERY);
  } catch {
    return undefined;
  }
}

/**
 * Resolves the OS/browser reduced-motion preference from web `matchMedia` or
 * React Native's `AccessibilityInfo`, keeping the listener subscribed for
 * live changes. Web matchMedia is authoritative when both exist because
 * react-native-web exposes AccessibilityInfo backed by the same query.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(
    () => readReducedMotion(globalMatchMedia()) ?? false,
  );

  useEffect(() => {
    let mounted = true;
    const query = openReducedMotionQuery(globalMatchMedia());
    let unsubscribeWeb: (() => void) | undefined;
    if (query) {
      setReduced(Boolean(query.matches));
      unsubscribeWeb = subscribeReducedMotion(query, (event) => {
        if (mounted) setReduced(Boolean(event.matches));
      });
    }

    const accessibility = optionalReactNativeExport<ReducedMotionAccessibilityInfo>(
      'AccessibilityInfo',
    );
    let unsubscribeNative: (() => void) | undefined;
    if (typeof accessibility?.isReduceMotionEnabled === 'function') {
      void Promise.resolve(accessibility.isReduceMotionEnabled())
        .then((enabled) => {
          if (mounted && !query) setReduced(Boolean(enabled));
        })
        .catch(() => undefined);
    }
    if (typeof accessibility?.addEventListener === 'function') {
      const handler = (enabled: boolean): void => {
        if (mounted && !query) setReduced(Boolean(enabled));
      };
      try {
        const subscription = accessibility.addEventListener('reduceMotionChanged', handler);
        unsubscribeNative = () => {
          if (
            subscription &&
            typeof subscription === 'object' &&
            typeof subscription.remove === 'function'
          ) {
            subscription.remove();
          } else {
            accessibility.removeEventListener?.('reduceMotionChanged', handler);
          }
        };
      } catch {
        unsubscribeNative = undefined;
      }
    }

    return () => {
      mounted = false;
      unsubscribeWeb?.();
      unsubscribeNative?.();
    };
  }, []);

  return reduced;
}
