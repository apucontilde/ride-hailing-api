import type { ComponentType, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '../src/theme/TokenProvider';
import { themeFor, type TokenMode } from '../src/theme/tokens';
import driverAuthMeta, {
  Login,
  LoginError,
  TextScale200 as DriverAuthTextScale200,
} from '../src/components/DriverAuthStates.stories';

vi.mock('../src/icons/Icon', async () => {
  const React = await import('react');
  return {
    ICON_NAMES: [
      'alert-circle',
      'car',
      'info',
      'log-out',
      'map-pin',
      'monitor',
      'moon',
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
    if (typeof style === 'function') {
      return flattenStyle(style({ pressed: false }) as StyleValue);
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
    children?: ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityHint?: string;
    accessibilityLiveRegion?: string;
    accessibilityState?: {
      selected?: boolean;
      disabled?: boolean;
      busy?: boolean;
    };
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
    if (state?.busy !== undefined) attrs['data-busy'] = String(Boolean(state.busy));
    if (props.disabled !== undefined) attrs['data-disabled'] = String(Boolean(props.disabled));
    if (props.pointerEvents !== undefined) attrs['data-pointer-events'] = String(props.pointerEvents);
    if (props['aria-hidden'] !== undefined) attrs['aria-hidden'] = String(Boolean(props['aria-hidden']));
    if (props.accessible !== undefined) attrs['data-accessible'] = String(Boolean(props.accessible));
    if (props.importantForAccessibility) {
      attrs['data-important-for-accessibility'] = String(props.importantForAccessibility);
    }
    if (props.accessibilityElementsHidden) {
      attrs['data-accessibility-elements-hidden'] = 'true';
    }
    if (props.numberOfLines !== undefined) attrs['data-number-of-lines'] = String(props.numberOfLines);
    return attrs;
  }

  const View = ({ children, ...props }: MockProps) =>
    React.createElement('div', baseAttrs(props), children);
  const Text = ({ children, ...props }: MockProps) =>
    React.createElement('span', baseAttrs(props), children);
  const Pressable = ({ children, ...props }: MockProps) => {
    const attrs = { ...baseAttrs(props), 'data-interactive': 'true' };
    const tag = props.accessibilityRole === 'button' ? 'button' : 'div';
    return React.createElement(tag, attrs, children);
  };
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
  const KeyboardAvoidingView = ({ children, ...props }: MockProps) =>
    React.createElement(
      'div',
      { ...baseAttrs(props), 'data-keyboard-avoiding': 'true' },
      children,
    );

  return {
    View,
    Text,
    Pressable,
    TextInput,
    ScrollView,
    SafeAreaView,
    KeyboardAvoidingView,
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
  appearance: 'light' | 'dark' = 'light',
  mode: TokenMode = 'driver',
): string {
  const Component = (driverAuthMeta as { readonly component?: ComponentType<Record<string, unknown>> })
    .component;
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

function expectTestIDs(html: string, ids: readonly string[]): ParsedTag[] {
  const tags = parseTags(html);
  for (const id of ids) findTag(tags, id);
  return tags;
}

function expectNoTestID(html: string, id: string): void {
  const tags = parseTags(html);
  expect(tags.find((tag) => tag.attrs['data-testid'] === id), `unexpected testID ${id}`).toBeUndefined();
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

function interactiveTags(html: string): ParsedTag[] {
  return parseTags(html).filter((tag) => tag.attrs['data-interactive'] === 'true');
}

function assertTouchTargets(html: string, minimum: number): void {
  const targets = interactiveTags(html);
  expect(targets.length).toBeGreaterThan(0);
  for (const target of targets) {
    expect(
      minDimension(target, 'height'),
      `${target.tag} ${target.attrs['data-testid'] ?? target.attrs['aria-label'] ?? '(unnamed)'} height`,
    ).toBeGreaterThanOrEqual(minimum);
  }
}

function elementMarkupByTestID(html: string, testID: string, tagName = 'button'): string {
  const match = new RegExp(
    `<${tagName}[^>]*data-testid="${testID}"[^>]*>(.*?)</${tagName}>`,
    's',
  ).exec(html);
  expect(match?.[1], `missing inner markup for ${testID}`).toBeDefined();
  return match?.[1] ?? '';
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

const ALL_STORIES = [Login, LoginError, DriverAuthTextScale200];

describe('driver login composition (DriverAuthStates story)', () => {
  it('renders every composed state in rider and driver light/dark token modes with driver touch targets', () => {
    for (const story of ALL_STORIES) {
      for (const mode of ['rider', 'driver'] as const) {
        for (const appearance of ['light', 'dark'] as const) {
          const html = renderStory(story, appearance, mode);
          assertTouchTargets(html, mode === 'driver' ? 56 : 48);
        }
      }
    }
  });

  it('keeps the map chips decorative, non-interactive and hidden from the accessibility tree', () => {
    const html = renderStory(Login, 'light', 'driver');
    const tags = expectTestIDs(html, [
      'driver-login',
      'driver-login-map',
      'driver-login-map-chips',
      'driver-login-email',
      'driver-login-password',
      'driver-login-submit',
      'driver-appearance-settings',
      'driver-appearance-system',
      'driver-appearance-light',
      'driver-appearance-dark',
    ]);
    expectNoTestID(html, 'driver-login-error');
    expect(html).toContain('data-safe-area="true"');
    expect(html).toContain('Ride offers near you');
    expect(html).not.toContain('See earnings at a glance');
    expect(html).not.toContain('Go online in one tap');
    expect(tags.filter((tag) => tag.attrs['aria-label'] === 'Vehicle')).toHaveLength(1);

    const chips = findTag(tags, 'driver-login-map-chips');
    expect(chips.attrs['data-pointer-events']).toBe('none');
    expect(chips.attrs['aria-hidden']).toBe('true');
    expect(chips.attrs['data-accessible']).toBe('false');
    expect(chips.attrs['data-important-for-accessibility']).toBe('no-hide-descendants');
    expect(chips.attrs['data-accessibility-elements-hidden']).toBe('true');
    expect(chips.attrs['data-interactive']).toBeUndefined();
    expect(chips.attrs.role).toBeUndefined();
    expect(chips.attrs['aria-live']).toBeUndefined();

    const errorHtml = renderStory(LoginError, 'dark', 'driver');
    const toast = findTag(parseTags(errorHtml), 'driver-login-error');
    expect(toast.attrs.role).toBe('alert');
    expect(toast.attrs['aria-live']).toBe('assertive');
    expect(errorHtml).toContain('Incorrect email or password.');
  });

  it('meets WCAG AA contrast in driver light and dark tokens for the login composition surfaces', () => {
    const pairs: ReadonlyArray<readonly [string, keyof ReturnType<typeof themeFor>['color'], keyof ReturnType<typeof themeFor>['color']]> = [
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

  it('keeps 200% text scaled, scrollable, safe-area wrapped and wraps chip copy to two lines', () => {
    const html = renderStory(DriverAuthTextScale200, 'light', 'driver');
    expect(html).toContain('data-safe-area="true"');
    expect(html).toContain('data-scroll="true"');
    expect(html).toContain('Ride offers near you');
    const email = findTag(parseTags(html), 'driver-login-email');
    expect(numericAttr(email, 'data-style-font-size')).toBe(36);
    expect(email.attrs['data-style-min-width']).toBe('0');
    expect(elementMarkupByTestID(html, 'driver-login-submit', 'div')).toContain(
      'data-style-font-size="36"',
    );
    const chipMarkup = elementMarkupByTestID(html, 'driver-login-map-chips', 'div');
    expect(chipMarkup).toContain('data-style-font-size="28"');
    expect(chipMarkup).toContain('data-number-of-lines="2"');
  });
});
