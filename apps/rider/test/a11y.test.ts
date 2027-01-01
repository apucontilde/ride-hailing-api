import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveStatusHeader } from '../src/features/a11y/LiveStatusHeader';
import { ScreenFrame } from '../src/features/a11y/ScreenFrame';
import {
  liveStatusAnnouncement,
  nextLiveStatusSnapshot,
  type LiveStatusCopy,
} from '../src/features/a11y/liveStatus';
import {
  MAX_TEXT_SCALE,
  normalizeTextScale,
  stacksAtTextScale,
} from '../src/features/a11y/textScale';
import FavoritesSection from '../src/features/favorites/FavoritesSection';
import { riderStatusCopy } from '../src/features/ride/state';

const viewport = vi.hoisted(() => ({
  width: 390,
  height: 844,
  fontScale: 1,
}));

vi.mock('react-native', async () => {
  const React = await import('react');
  type StyleValue = Record<string, unknown> | readonly unknown[] | undefined;

  function flattenStyle(style: StyleValue): Record<string, unknown> {
    if (Array.isArray(style)) {
      return style.reduce<Record<string, unknown>>(
        (acc, item) => ({ ...acc, ...flattenStyle(item as StyleValue) }),
        {},
      );
    }
    if (style && typeof style === 'object') return style as Record<string, unknown>;
    return {};
  }

  function styleAttrs(style: StyleValue): Record<string, string> {
    const flat = flattenStyle(style);
    const attrs: Record<string, string> = {};
    for (const [key, value] of Object.entries(flat)) {
      if (typeof value === 'number' || typeof value === 'string') {
        const kebab = key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
        attrs[`data-style-${kebab}`] = String(value);
      }
    }
    return attrs;
  }

  interface MockProps {
    children?: import('react').ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityLiveRegion?: string;
    accessibilityState?: Record<string, unknown>;
    disabled?: boolean;
    editable?: boolean;
    value?: string;
    placeholder?: string;
    style?: StyleValue;
  }

  function baseAttrs(props: MockProps): Record<string, unknown> {
    const attrs: Record<string, unknown> = { ...styleAttrs(props.style) };
    if (props.testID) attrs['data-testid'] = props.testID;
    if (props.accessibilityLabel) attrs['aria-label'] = props.accessibilityLabel;
    if (props.accessibilityRole) attrs.role = props.accessibilityRole;
    if (props.accessibilityLiveRegion) attrs['aria-live'] = props.accessibilityLiveRegion;
    if (props.accessibilityState?.selected !== undefined) {
      attrs['data-selected'] = String(Boolean(props.accessibilityState.selected));
    }
    if (props.disabled !== undefined) attrs['data-disabled'] = String(Boolean(props.disabled));
    return attrs;
  }

  const View = ({ children, ...props }: MockProps) =>
    React.createElement('div', baseAttrs(props), children);
  const Text = ({ children, ...props }: MockProps) =>
    React.createElement('span', baseAttrs(props), children);
  const Pressable = ({ children, ...props }: MockProps) =>
    React.createElement('button', baseAttrs(props), children);
  const TextInput = (props: MockProps) =>
    React.createElement('input', {
      ...baseAttrs(props),
      readOnly: true,
      value: props.value ?? '',
      placeholder: props.placeholder,
    });
  const ScrollView = ({ children, ...props }: MockProps) =>
    React.createElement('div', baseAttrs(props), children);
  const SafeAreaView = ({ children, ...props }: MockProps) =>
    React.createElement('div', { ...baseAttrs(props), 'data-safe-area': 'true' }, children);
  const KeyboardAvoidingView = ({ children, ...props }: MockProps) =>
    React.createElement('div', { ...baseAttrs(props), 'data-keyboard-avoiding': 'true' }, children);

  return {
    View,
    Text,
    Pressable,
    TextInput,
    ScrollView,
    SafeAreaView,
    KeyboardAvoidingView,
    Platform: { OS: 'web' },
    PixelRatio: { getFontScale: () => viewport.fontScale },
    useWindowDimensions: () => ({
      width: viewport.width,
      height: viewport.height,
      fontScale: viewport.fontScale,
      scale: 1,
    }),
  };
});

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: import('react').ReactNode }) =>
    React.createElement('svg', null, children);
  const Shape = () => React.createElement('span');
  return {
    default: Svg,
    Circle: Shape,
    Line: Shape,
    Path: Shape,
    Polygon: Shape,
    Polyline: Shape,
    Rect: Shape,
  };
});

interface ParsedTag {
  readonly attrs: Readonly<Record<string, string>>;
}

function parseTags(html: string): ParsedTag[] {
  const tags: ParsedTag[] = [];
  const tagRe = /<([a-zA-Z0-9]+)([^>]*)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    const attrs: Record<string, string> = {};
    const attrRe = /([a-zA-Z0-9:-]+)="([^"]*)"/g;
    let attrMatch: RegExpExecArray | null;
    const attributeText = match[2] ?? '';
    while ((attrMatch = attrRe.exec(attributeText)) !== null) {
      attrs[attrMatch[1] ?? ''] = (attrMatch[2] ?? '')
        .replaceAll('&quot;', '"')
        .replaceAll('&amp;', '&')
        .replaceAll('&#x27;', "'");
    }
    tags.push({ attrs });
  }
  return tags;
}

beforeEach(() => {
  viewport.fontScale = 1;
});

describe('text scale helper', () => {
  it('normalizes platform font scale into the shared 1-2 range', () => {
    expect(MAX_TEXT_SCALE).toBe(2);
    expect(normalizeTextScale(undefined)).toBe(1);
    expect(normalizeTextScale(0)).toBe(1);
    expect(normalizeTextScale(-1)).toBe(1);
    expect(normalizeTextScale(Number.NaN)).toBe(1);
    expect(normalizeTextScale(1)).toBe(1);
    expect(normalizeTextScale(1.5)).toBe(1.5);
    expect(normalizeTextScale(2)).toBe(2);
    expect(normalizeTextScale(3)).toBe(2);
  });

  it('stacks real-data rows only above default text scale', () => {
    expect(stacksAtTextScale(1)).toBe(false);
    expect(stacksAtTextScale(0.8)).toBe(false);
    expect(stacksAtTextScale(1.5)).toBe(true);
    expect(stacksAtTextScale(2)).toBe(true);
  });

  it('keeps default scale 1 rendering unchanged and stacks favorites at 200%', () => {
    const favorites = [
      {
        id: 'f1',
        name: 'Home',
        address: 'Escazú, San José',
        lat: 9.93,
        lng: -84.08,
        provider: 'places',
        placeId: 'place-f1',
        createdAt: '2026-12-28T00:00:00Z',
        updatedAt: '2026-12-28T00:00:00Z',
      },
    ];
    const props = {
      favorites,
      loading: false,
      error: undefined,
      onSelect: () => undefined,
      onRemove: () => undefined,
    };
    const normal = renderToStaticMarkup(createElement(FavoritesSection, props));
    const normalTags = parseTags(normal);
    expect(normalTags.some((tag) => tag.attrs['data-style-flex-direction'] === 'column')).toBe(false);
    expect(normal).toContain('data-style-font-size="16"');

    viewport.fontScale = 2;
    const scaled = renderToStaticMarkup(createElement(FavoritesSection, props));
    const scaledTags = parseTags(scaled);
    const row = scaledTags.find(
      (tag) =>
        tag.attrs['data-style-flex-direction'] === 'column'
        && tag.attrs['data-style-align-items'] === 'stretch',
    );
    expect(row, 'favorite row should stack at 200% text').toBeDefined();
    expect(scaled).toContain('data-style-font-size="32"');
    expect(scaled).toContain('data-style-font-size="28"');
    const favorite = scaledTags.find((tag) => tag.attrs['data-testid'] === 'rider-favorite-f1');
    expect(favorite?.attrs['data-style-min-height']).toBe('48');
  });
});

describe('ride status live region dedup', () => {
  const accepted: LiveStatusCopy = {
    primary: 'Driver on the way',
    eyebrow: 'DRIVER ASSIGNED',
    supporting: 'ETA 4 min',
  };

  it('keeps the same snapshot across rerenders with unchanged status copy', () => {
    const first = nextLiveStatusSnapshot(undefined, accepted);
    const rerender = nextLiveStatusSnapshot(first, { ...accepted });
    expect(rerender).toBe(first);
    expect(rerender.key).toBe(first.key);
    expect(liveStatusAnnouncement(accepted)).toBe('Driver on the way. ETA 4 min');
  });

  it('produces a new snapshot only when status text changes', () => {
    const first = nextLiveStatusSnapshot(undefined, accepted);
    const arrived = nextLiveStatusSnapshot(first, {
      primary: 'Driver arrived',
      eyebrow: 'PICKUP',
      supporting: 'Waiting at pickup',
    });
    expect(arrived).not.toBe(first);
    expect(arrived.primary).toBe('Driver arrived');
    expect(arrived.supporting).toBe('Waiting at pickup');
    expect(liveStatusAnnouncement({ primary: 'Finding a driver' }))
      .toBe('Finding a driver');
  });

  it('announces active trip copy matching the visible primary and supporting lines', () => {
    const active = riderStatusCopy('accepted', { etaSeconds: 240 });
    expect(active).toEqual({ primary: 'Driver on the way', supporting: 'ETA 4 min' });
    expect(liveStatusAnnouncement(active)).toBe('Driver on the way. ETA 4 min');
    expect(liveStatusAnnouncement(riderStatusCopy('pending'))).toBe('Finding a driver');
    expect(liveStatusAnnouncement(riderStatusCopy('driver_arrived'))).toBe('Driver arrived');
    expect(liveStatusAnnouncement(riderStatusCopy('in_progress', { destinationLabel: 'Escazú' })))
      .toBe('On the way. Destination · Escazú');
  });

  it('renders one polite header live region with stable testID and supporting text', () => {
    const html = renderToStaticMarkup(
      createElement(LiveStatusHeader, {
        testID: 'rider-trip-status',
        copy: accepted,
      }),
    );
    const tags = parseTags(html);
    const region = tags.find((tag) => tag.attrs['data-testid'] === 'rider-trip-status');
    expect(region?.attrs['aria-live']).toBe('polite');
    expect(region?.attrs.role).toBe('header');
    expect(tags.filter((tag) => tag.attrs['aria-live'] !== undefined)).toHaveLength(1);
    expect(html).toContain('Driver on the way');
    expect(html).toContain('ETA 4 min');
  });

  it('exposes every ride stage including completed receipt as a polite header', () => {
    const stages = ['pending', 'accepted', 'driver_arrived', 'in_progress', 'completed'] as const;
    const seen: string[] = [];
    for (const status of stages) {
      const copy = riderStatusCopy(status, {
        etaSeconds: 240,
        destinationLabel: 'Escazú',
      });
      const snapshot = nextLiveStatusSnapshot(undefined, copy);
      expect(snapshot.key).toBe(nextLiveStatusSnapshot(undefined, copy).key);
      seen.push(copy.primary);
      const html = renderToStaticMarkup(createElement(LiveStatusHeader, { copy }));
      const tags = parseTags(html);
      const live = tags.filter((tag) => tag.attrs['aria-live'] !== undefined);
      expect(live).toHaveLength(1);
      expect(live[0]?.attrs['aria-live']).toBe('polite');
      expect(live[0]?.attrs.role).toBe('header');
      expect(html).toContain(copy.primary);
    }
    expect(seen).toContain('Ride complete');
    expect(seen).toHaveLength(new Set(seen).size);
  });
});

describe('screen frame safe area and keyboard shell', () => {
  it('wraps screens in safe area plus keyboard avoidance when requested', () => {
    const html = renderToStaticMarkup(
      createElement(ScreenFrame, { testID: 'screen-root', children: 'content' }),
    );
    expect(html).toContain('data-safe-area="true"');
    expect(html).toContain('data-keyboard-avoiding="true"');
    expect(html).toContain('data-testid="screen-root"');
  });

  it('omits keyboard avoidance for map-only screens while keeping safe area', () => {
    const html = renderToStaticMarkup(
      createElement(ScreenFrame, { testID: 'screen-root', keyboard: false, children: 'content' }),
    );
    expect(html).toContain('data-safe-area="true"');
    expect(html).not.toContain('data-keyboard-avoiding="true"');
  });
});
