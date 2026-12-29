import type { ComponentType, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '../src/theme/TokenProvider';
import { themeFor, type TokenMode } from '../src/theme/tokens';
import driverVehicleMeta, {
  EmptySetup,
  LoadError,
  LoadedVehicle,
  Saved,
  SaveError,
  StaleConflict,
  TextScale200,
} from '../src/components/DriverVehicleStates.stories';

vi.mock('../src/icons/Icon', async () => {
  const React = await import('react');
  return {
    ICON_NAMES: [
      'alert-circle',
      'car',
      'check',
      'monitor',
      'moon',
      'refresh',
      'sun',
    ],
    Icon: ({ name }: { name?: string }) =>
      React.createElement('span', { 'data-icon': name }),
    carIconWidthForHeight: (height: number) => Math.round(height * (120 / 84)),
  };
});

vi.mock('react-native', async () => {
  const React = await import('react');

  type StyleValue =
    | Record<string, unknown>
    | readonly unknown[]
    | ((state: { pressed: boolean }) => unknown)
    | undefined;

  function flattenStyle(style: StyleValue): Record<string, unknown> {
    if (Array.isArray(style)) {
      return style.reduce<Record<string, unknown>>(
        (acc, item) => ({ ...acc, ...flattenStyle(item as StyleValue) }),
        {},
      );
    }
    if (typeof style === 'function') return flattenStyle(style({ pressed: false }) as StyleValue);
    if (style && typeof style === 'object') return style as Record<string, unknown>;
    return {};
  }

  function styleAttrs(style: StyleValue): Record<string, string> {
    const attrs: Record<string, string> = {};
    for (const [key, value] of Object.entries(flattenStyle(style))) {
      if (typeof value === 'number' || typeof value === 'string') {
        attrs[`data-style-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`] = String(value);
      }
    }
    return attrs;
  }

  interface MockProps {
    children?: ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityHint?: string;
    accessibilityLiveRegion?: string;
    accessibilityState?: { selected?: boolean; disabled?: boolean; busy?: boolean };
    disabled?: boolean;
    editable?: boolean;
    value?: string;
    placeholder?: string;
    style?: StyleValue;
    [key: string]: unknown;
  }

  function baseAttrs(props: MockProps): Record<string, unknown> {
    const state = props.accessibilityState;
    const attrs: Record<string, unknown> = { ...styleAttrs(props.style) };
    if (props.testID) attrs['data-testid'] = props.testID;
    if (props.accessibilityLabel) attrs['aria-label'] = props.accessibilityLabel;
    if (props.accessibilityRole) attrs.role = props.accessibilityRole;
    if (props.accessibilityHint) attrs['aria-description'] = props.accessibilityHint;
    if (props.accessibilityLiveRegion) attrs['aria-live'] = props.accessibilityLiveRegion;
    if (state?.selected !== undefined) attrs['data-selected'] = String(Boolean(state.selected));
    if (state?.disabled !== undefined) attrs['data-disabled'] = String(Boolean(state.disabled));
    if (props.disabled !== undefined) attrs['data-disabled'] = String(Boolean(props.disabled));
    return attrs;
  }

  const View = ({ children, ...props }: MockProps) =>
    React.createElement('div', baseAttrs(props), children);
  const Text = ({ children, ...props }: MockProps) =>
    React.createElement('span', baseAttrs(props), children);
  const Pressable = ({ children, ...props }: MockProps) =>
    React.createElement(
      props.accessibilityRole === 'button' ? 'button' : 'div',
      { ...baseAttrs(props), 'data-interactive': 'true' },
      children,
    );
  const TextInput = (props: MockProps) =>
    React.createElement('input', {
      ...baseAttrs(props),
      'data-interactive': 'true',
      readOnly: true,
      value: props.value ?? '',
      placeholder: props.placeholder,
      disabled: props.editable === false,
    });
  const ScrollView = ({ children, ...props }: MockProps) =>
    React.createElement('div', { ...baseAttrs(props), 'data-scroll': 'true' }, children);
  const SafeAreaView = ({ children, ...props }: MockProps) =>
    React.createElement('div', { ...baseAttrs(props), 'data-safe-area': 'true' }, children);

  return {
    View,
    Text,
    Pressable,
    TextInput,
    ScrollView,
    SafeAreaView,
    Platform: { OS: 'web' },
    PixelRatio: { getFontScale: () => 1 },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 1 }),
  };
});

interface ParsedTag {
  readonly tag: string;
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
    tags.push({ tag: match[1] ?? '', attrs });
  }
  return tags;
}

function renderStory(
  story: { readonly args?: Record<string, unknown> },
  appearance: 'light' | 'dark' = 'dark',
  mode: TokenMode = 'driver',
): string {
  const Component = (driverVehicleMeta as {
    readonly component?: ComponentType<Record<string, unknown>>;
  }).component;
  expect(Component).toBeDefined();
  if (!Component) throw new Error('Story meta component missing');
  return renderToStaticMarkup(
    <TokenProvider mode={mode} appearance={appearance}>
      <Component {...(story.args ?? {})} />
    </TokenProvider>,
  );
}

function findTag(tags: readonly ParsedTag[], testID: string): ParsedTag {
  const tag = tags.find((candidate) => candidate.attrs['data-testid'] === testID);
  expect(tag, `missing testID ${testID}`).toBeDefined();
  return tag as ParsedTag;
}

function numericAttr(tag: ParsedTag, attr: string): number {
  const value = Number.parseFloat(tag.attrs[attr] ?? '');
  return Number.isFinite(value) ? value : 0;
}

function minDimension(tag: ParsedTag, dimension: 'height' | 'width'): number {
  return Math.max(
    numericAttr(tag, `data-style-min-${dimension}`),
    numericAttr(tag, `data-style-${dimension}`),
  );
}

function assertTouchTargets(html: string, minimum: number): void {
  const targets = parseTags(html).filter((tag) => tag.attrs['data-interactive'] === 'true');
  expect(targets.length).toBeGreaterThan(0);
  for (const target of targets) {
    expect(
      minDimension(target, 'height'),
      `${target.tag} ${target.attrs['data-testid'] ?? target.attrs['aria-label'] ?? '(unnamed)'} height`,
    ).toBeGreaterThanOrEqual(minimum);
  }
}

function luminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match?.[1]) throw new Error(`Expected 6-digit hex color, got ${JSON.stringify(hex)}`);
  const [r, g, b] = match[1].match(/../g)!.map((part) => {
    const channel = Number.parseInt(part, 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

const ALL_STORIES = [EmptySetup, LoadedVehicle, Saved, LoadError, SaveError, StaleConflict, TextScale200];

describe('driver vehicle composition (DriverVehicleStates story)', () => {
  it('renders every state in rider and driver light/dark modes with driver touch targets', () => {
    for (const story of ALL_STORIES) {
      for (const mode of ['rider', 'driver'] as const) {
        for (const appearance of ['light', 'dark'] as const) {
          const html = renderStory(story, appearance, mode);
          assertTouchTargets(html, mode === 'driver' ? 56 : 48);
          expect(findTag(parseTags(html), 'driver-vehicle')).toBeDefined();
        }
      }
    }
  });

  it('renders empty setup without fabricated defaults, all seven selectable types and disabled save', () => {
    const html = renderStory(EmptySetup, 'dark', 'driver');
    const tags = parseTags(html);
    findTag(tags, 'driver-vehicle-empty');
    findTag(tags, 'driver-vehicle-save');
    expect(findTag(tags, 'driver-vehicle-save').attrs['data-disabled']).toBe('true');
    for (const type of ['sedan', 'suv', 'hatchback', 'van', 'premium', 'motorcycle', 'bicycle']) {
      const option = findTag(tags, `driver-vehicle-type-${type}`);
      expect(option.attrs.role).toBe('button');
      expect(option.attrs['aria-label']).toBeTruthy();
      expect(option.attrs['data-selected']).toBe('false');
    }
    for (const field of [
      'driver-vehicle-make',
      'driver-vehicle-model',
      'driver-vehicle-color',
      'driver-vehicle-year',
      'driver-vehicle-plate',
    ]) {
      expect(findTag(tags, field).attrs.value).toBe('');
    }
    expect(html).toContain('Make is required');
    expect(html).toContain('Vehicle type is required');
  });

  it('marks the loaded vehicle type selected, shows the polite live region when saved, and keeps errors verbatim', () => {
    const loaded = parseTags(renderStory(LoadedVehicle, 'dark', 'driver'));
    expect(findTag(loaded, 'driver-vehicle-type-sedan').attrs['data-selected']).toBe('true');
    expect(findTag(loaded, 'driver-vehicle-type-suv').attrs['data-selected']).toBe('false');
    expect(findTag(loaded, 'driver-vehicle-make').attrs.value).toBe('Toyota');
    expect(findTag(loaded, 'driver-vehicle-save').attrs['data-disabled']).toBe('false');
    expect(renderStory(LoadedVehicle)).not.toContain('driver-vehicle-saved');

    const saved = renderStory(Saved, 'dark', 'driver');
    expect(findTag(parseTags(saved), 'driver-vehicle-saved').attrs['aria-live']).toBe('polite');

    const stale = renderStory(StaleConflict, 'dark', 'driver');
    const staleTags = parseTags(stale);
    expect(findTag(staleTags, 'driver-vehicle-error').attrs['data-testid']).toBe('driver-vehicle-error');
    expect(stale).toContain('vehicle details were modified; refresh and retry');
    expect(stale).toContain('Refresh');
    expect(findTag(staleTags, 'driver-vehicle-plate').attrs.value).toBe('NEW456');

    const loadError = renderStory(LoadError, 'dark', 'driver');
    expect(loadError).toContain('failed to load vehicle');
    expect(loadError).toContain('Retry');
    expect(parseTags(loadError).find((tag) => tag.attrs['data-testid'] === 'driver-vehicle-make'))
      .toBeUndefined();

    const saveError = renderStory(SaveError, 'dark', 'driver');
    expect(saveError).toContain('failed to save vehicle');
    expect(saveError).toContain('Retry');
  });

  it('meets WCAG AA contrast in driver light and dark tokens for the vehicle surfaces', () => {
    const pairs: ReadonlyArray<
      readonly [string, keyof ReturnType<typeof themeFor>['color'], keyof ReturnType<typeof themeFor>['color']]
    > = [
      ['fg / bg', 'fg', 'bg'],
      ['fg / surface', 'fg', 'surface'],
      ['muted / bg', 'muted', 'bg'],
      ['actionInk / action', 'actionInk', 'action'],
    ];
    for (const appearance of ['light', 'dark'] as const) {
      const theme = themeFor('driver', appearance);
      for (const [label, fg, bg] of pairs) {
        expect(
          contrastRatio(theme.color[fg], theme.color[bg]),
          `driver ${appearance} ${label}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps 200% text scaled, scrollable and safe-area wrapped', () => {
    const html = renderStory(TextScale200, 'dark', 'driver');
    expect(html).toContain('data-safe-area="true"');
    expect(html).toContain('data-scroll="true"');
    const make = findTag(parseTags(html), 'driver-vehicle-make');
    expect(numericAttr(make, 'data-style-font-size')).toBe(36);
  });
});
