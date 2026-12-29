import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TokenProvider } from '../src/theme/TokenProvider';
import { MapValueChips, type MapValueChipsProps } from '../src/components/MapValueChips';
import {
  createChipRotationScheduler,
  MAP_VALUE_CHIPS_INTERVAL_MS,
  motionDurationMs,
  nextChipIndex,
  resolveChipInterval,
  shouldRotateChips,
} from '../src/components/mapValueChipsModel';
import {
  readReducedMotion,
  REDUCED_MOTION_QUERY,
  subscribeReducedMotion,
  type MediaQueryListLike,
} from '../src/a11y/useReducedMotion';

vi.mock('react-native', async () => {
  const React = await import('react');
  interface MockProps {
    children?: import('react').ReactNode;
    testID?: string;
    pointerEvents?: string;
    accessible?: boolean;
    importantForAccessibility?: string;
    accessibilityElementsHidden?: boolean;
    accessibilityRole?: string;
    accessibilityLiveRegion?: string;
    numberOfLines?: number;
    role?: string;
    'aria-hidden'?: boolean;
    style?: Record<string, unknown>;
  }
  function styleAttrs(style: Record<string, unknown> | undefined): Record<string, string> {
    const attrs: Record<string, string> = {};
    for (const [key, value] of Object.entries(style ?? {})) {
      if (typeof value === 'number' || typeof value === 'string') {
        const kebab = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
        attrs[`data-style-${kebab}`] = String(value);
      }
    }
    return attrs;
  }
  const View = ({ children, testID, pointerEvents, accessible, importantForAccessibility, accessibilityElementsHidden, accessibilityRole, accessibilityLiveRegion, role, 'aria-hidden': ariaHidden, style }: MockProps) =>
    React.createElement(
      'div',
      {
        ...styleAttrs(style),
        'data-testid': testID,
        'data-pointer-events': pointerEvents,
        'data-accessible': accessible === undefined ? undefined : String(Boolean(accessible)),
        'data-important-for-accessibility': importantForAccessibility,
        'data-accessibility-elements-hidden': accessibilityElementsHidden ? 'true' : undefined,
        'data-role': accessibilityRole ?? role,
        'data-live-region': accessibilityLiveRegion,
        'aria-hidden': ariaHidden === undefined ? undefined : String(Boolean(ariaHidden)),
      },
      children,
    );
  const Text = ({ children, numberOfLines, style }: MockProps) =>
    React.createElement(
      'span',
      { 'data-lines': numberOfLines, 'data-font-size': style?.fontSize },
      children,
    );
  return { View, Text };
});

const ITEMS = ['Upfront price estimate', 'Request in a few taps', 'Track every trip'] as const;

function renderChips(overrides: Partial<MapValueChipsProps> = {}): string {
  return renderToStaticMarkup(
    <TokenProvider mode="rider" appearance="light">
      <MapValueChips testID="rider-login-map-chips" items={ITEMS} animate={false} {...overrides} />
    </TokenProvider>,
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('shared MapValueChips primitive', () => {
  it('renders only the first chip in a decorative, non-interactive, pointer-transparent overlay', () => {
    const html = renderChips();
    expect(html).toContain('data-testid="rider-login-map-chips"');
    expect(html).toContain('Upfront price estimate');
    expect(html).not.toContain('Request in a few taps');
    expect(html).not.toContain('Track every trip');
    expect(html).toContain('data-pointer-events="none"');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('data-accessible="false"');
    expect(html).toContain('data-important-for-accessibility="no-hide-descendants"');
    expect(html).toContain('data-accessibility-elements-hidden="true"');
    expect(html).not.toContain('role="button"');
    expect(html).not.toContain('data-role="button"');
    expect(html).not.toContain('data-live-region');
    expect(html).not.toContain('<button');
    expect(html).toContain('data-testid="rider-login-map-chips"');
    expect(html).toContain('data-style-position="absolute"');
  });

  it('reserves a fixed box and centered top placement with wrapping text', () => {
    const html = renderChips({ textScale: 2 });
    expect(html).toContain('data-style-top="16"');
    expect(html).toContain('data-style-align-items="center"');
    expect(html).toContain('data-lines="2"');
    expect(html).toContain('data-font-size="28"');
  });

  it('renders nothing for an empty list', () => {
    const html = renderToStaticMarkup(
      <MapValueChips testID="rider-login-map-chips" items={[]} animate={false} />,
    );
    expect(html).toBe('');
  });

  it('keeps a single item static and renders the first item under animate=false or reduced motion', () => {
    const single = renderChips({ items: ['Track every trip'], animate: true });
    expect(single).toContain('Track every trip');

    const staticFrame = renderChips({ animate: true, items: ITEMS });
    expect(staticFrame).toContain('Upfront price estimate');

    vi.stubGlobal('matchMedia', (query: string): MediaQueryListLike => ({
      matches: query === REDUCED_MOTION_QUERY,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const reduced = renderChips({ animate: true });
    expect(reduced).toContain('Upfront price estimate');
    expect(reduced).not.toContain('Request in a few taps');
  });
});

describe('map value chip rotation model', () => {
  it('advances and loops through the items one at a time', () => {
    expect(nextChipIndex(0, 3)).toBe(1);
    expect(nextChipIndex(1, 3)).toBe(2);
    expect(nextChipIndex(2, 3)).toBe(0);
    expect(nextChipIndex(0, 1)).toBe(0);
    expect(nextChipIndex(0, 0)).toBe(0);
    expect(nextChipIndex(-1, 3)).toBe(0);
  });

  it('only schedules rotation for multi-item animated, active, non-reduced-motion frames', () => {
    expect(shouldRotateChips({ count: 3, animate: true, reducedMotion: false, active: true })).toBe(true);
    expect(shouldRotateChips({ count: 3, animate: false, reducedMotion: false, active: true })).toBe(false);
    expect(shouldRotateChips({ count: 3, animate: true, reducedMotion: true, active: true })).toBe(false);
    expect(shouldRotateChips({ count: 3, animate: true, reducedMotion: false, active: false })).toBe(false);
    expect(shouldRotateChips({ count: 1, animate: true, reducedMotion: false, active: true })).toBe(false);
    expect(shouldRotateChips({ count: 0, animate: true, reducedMotion: false, active: true })).toBe(false);
  });

  it('uses the locked 4000ms default and ignores invalid intervals', () => {
    expect(MAP_VALUE_CHIPS_INTERVAL_MS).toBe(4000);
    expect(resolveChipInterval(undefined)).toBe(4000);
    expect(resolveChipInterval(0)).toBe(4000);
    expect(resolveChipInterval(-10)).toBe(4000);
    expect(resolveChipInterval(Number.NaN)).toBe(4000);
    expect(resolveChipInterval(1500)).toBe(1500);
    expect(motionDurationMs('240ms')).toBe(240);
    expect(motionDurationMs('bad')).toBe(0);
  });

  it('advances on fake timers, loops, stops on cleanup and clears timers on unmount', () => {
    vi.useFakeTimers();
    let index = 0;
    const scheduler = createChipRotationScheduler(MAP_VALUE_CHIPS_INTERVAL_MS, () => {
      index = nextChipIndex(index, ITEMS.length);
    });
    expect(vi.getTimerCount()).toBe(0);
    scheduler.start();
    scheduler.start();
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(3999);
    expect(index).toBe(0);
    vi.advanceTimersByTime(1);
    expect(index).toBe(1);
    vi.advanceTimersByTime(4000);
    expect(index).toBe(2);
    vi.advanceTimersByTime(4000);
    expect(index).toBe(0);
    scheduler.stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(12000);
    expect(index).toBe(0);
    scheduler.start();
    expect(vi.getTimerCount()).toBe(1);
    scheduler.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never schedules timers when static, empty, single or paused', () => {
    vi.useFakeTimers();
    const staticScheduler = createChipRotationScheduler(MAP_VALUE_CHIPS_INTERVAL_MS, () => undefined);
    // No timer exists until start() is called; callers only start when rotation is enabled.
    expect(vi.getTimerCount()).toBe(0);
    const enabled = shouldRotateChips({
      count: ITEMS.length,
      animate: false,
      reducedMotion: false,
      active: true,
    });
    if (enabled) staticScheduler.start();
    expect(vi.getTimerCount()).toBe(0);
    expect(shouldRotateChips({ count: 0, animate: true, reducedMotion: false, active: true })).toBe(false);
    expect(shouldRotateChips({ count: 1, animate: true, reducedMotion: false, active: true })).toBe(false);
    expect(shouldRotateChips({ count: 3, animate: true, reducedMotion: true, active: true })).toBe(false);
    expect(shouldRotateChips({ count: 3, animate: true, reducedMotion: false, active: false })).toBe(false);
  });
});

describe('shared reduced-motion helper internals', () => {
  it('reads matchMedia synchronously and handles missing or failing queries', () => {
    expect(readReducedMotion(undefined)).toBeUndefined();
    expect(
      readReducedMotion((query) => {
        expect(query).toBe(REDUCED_MOTION_QUERY);
        return { matches: true };
      }),
    ).toBe(true);
    expect(readReducedMotion(() => ({ matches: false }))).toBe(false);
    expect(
      readReducedMotion(() => {
        throw new Error('matchMedia unavailable');
      }),
    ).toBeUndefined();
  });

  it('subscribes and unsubscribes with modern and legacy media-query listeners', () => {
    const modernListeners = new Set<(event: { matches: boolean }) => void>();
    const modern: MediaQueryListLike = {
      matches: false,
      addEventListener: (_type, listener) => {
        modernListeners.add(listener);
      },
      removeEventListener: (_type, listener) => {
        modernListeners.delete(listener);
      },
    };
    const received: boolean[] = [];
    const unsubscribeModern = subscribeReducedMotion(modern, (event) => received.push(event.matches));
    expect(modernListeners.size).toBe(1);
    modernListeners.forEach((listener) => listener({ matches: true }));
    expect(received).toEqual([true]);
    unsubscribeModern();
    expect(modernListeners.size).toBe(0);

    const legacyListeners = new Set<(event: { matches: boolean }) => void>();
    const legacy: MediaQueryListLike = {
      matches: false,
      addListener: (listener) => {
        legacyListeners.add(listener);
      },
      removeListener: (listener) => {
        legacyListeners.delete(listener);
      },
    };
    const unsubscribeLegacy = subscribeReducedMotion(legacy, (event) => received.push(event.matches));
    expect(legacyListeners.size).toBe(1);
    legacyListeners.forEach((listener) => listener({ matches: false }));
    unsubscribeLegacy();
    expect(legacyListeners.size).toBe(0);
    expect(received).toEqual([true, false]);
  });
});
