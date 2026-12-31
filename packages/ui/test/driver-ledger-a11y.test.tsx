import type { ComponentType, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '../src/theme/TokenProvider';
import type { TokenMode } from '../src/theme/tokens';
import driverLedgerMeta, {
  CashEarnings,
  CashHistory,
  CashReceipt,
  PaymentError,
  PaymentReceived,
} from '../src/components/DriverLedgerStates.stories';

vi.mock('../src/icons/Icon', async () => {
  const React = await import('react');
  return {
    ICON_NAMES: [
      'alert-circle',
      'check',
      'refresh',
      'star',
      'x',
    ],
    Icon: ({ name }: { name?: string }) =>
      React.createElement('span', { 'data-icon': name }),
    carIconWidthForHeight: (height: number) => Math.round(height * (120 / 84)),
  };
});

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: ReactNode }) => React.createElement('svg', null, children);
  const shape = (name: string) => (props: Record<string, unknown>) => React.createElement(name, props);
  return {
    default: Svg,
    Circle: shape('circle'),
    Line: shape('line'),
    Path: shape('path'),
    Polygon: shape('polygon'),
    Polyline: shape('polyline'),
    Rect: shape('rect'),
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
    accessibilityViewIsModal?: boolean;
    disabled?: boolean;
    style?: StyleValue;
    role?: string;
    'aria-modal'?: boolean;
    [key: string]: unknown;
  }

  function baseAttrs(props: MockProps): Record<string, unknown> {
    const attrs: Record<string, unknown> = { ...styleAttrs(props.style) };
    if (props.testID) attrs['data-testid'] = props.testID;
    if (props.accessibilityLabel) attrs['aria-label'] = props.accessibilityLabel;
    if (props.accessibilityRole) attrs.role = props.accessibilityRole;
    if (props.role) attrs.role = props.role;
    if (props['aria-modal'] !== undefined) attrs['aria-modal'] = String(Boolean(props['aria-modal']));
    if (props.accessibilityHint) attrs['aria-description'] = props.accessibilityHint;
    if (props.accessibilityLiveRegion) attrs['aria-live'] = props.accessibilityLiveRegion;
    if (props.accessibilityState?.selected !== undefined) {
      attrs['data-selected'] = String(Boolean(props.accessibilityState.selected));
    }
    if (props.accessibilityState?.disabled !== undefined) {
      attrs['data-disabled'] = String(Boolean(props.accessibilityState.disabled));
    }
    if (props.accessibilityState?.busy !== undefined) {
      attrs['data-busy'] = String(Boolean(props.accessibilityState.busy));
    }
    if (props.disabled !== undefined) attrs['data-disabled'] = String(Boolean(props.disabled));
    if (props.accessibilityViewIsModal !== undefined) {
      attrs['data-modal'] = String(Boolean(props.accessibilityViewIsModal));
    }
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
  const ScrollView = ({ children, ...props }: MockProps) =>
    React.createElement('div', { ...baseAttrs(props), 'data-scroll': 'true' }, children);
  const SafeAreaView = ({ children, ...props }: MockProps) =>
    React.createElement('div', { ...baseAttrs(props), 'data-safe-area': 'true' }, children);
  const KeyboardAvoidingView = ({ children, ...props }: MockProps) =>
    React.createElement('div', { ...baseAttrs(props), 'data-keyboard-avoiding': 'true' }, children);

  return {
    View,
    Text,
    Pressable,
    TextInput: View,
    ScrollView,
    SafeAreaView,
    KeyboardAvoidingView,
    Platform: { OS: 'web' },
    PixelRatio: { getFontScale: () => 1 },
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 1 }),
    BackHandler: { addEventListener: () => ({ remove: () => undefined }) },
    AccessibilityInfo: { setAccessibilityFocus: () => undefined },
    findNodeHandle: () => 1,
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

function findTag(tags: readonly ParsedTag[], testID: string): ParsedTag {
  const tag = tags.find((candidate) => candidate.attrs['data-testid'] === testID);
  expect(tag, `missing testID ${testID}`).toBeDefined();
  return tag as ParsedTag;
}

function numericAttr(tag: ParsedTag, attr: string): number {
  const value = Number.parseFloat(tag.attrs[attr] ?? '');
  return Number.isFinite(value) ? value : 0;
}

function assertTouchTargets(html: string, minimum: number): void {
  const interactive = parseTags(html).filter((tag) => tag.attrs['data-interactive'] === 'true'
    && !(tag.attrs['data-style-position'] === 'absolute'
      && tag.attrs['data-style-top'] === '0'
      && tag.attrs['data-style-bottom'] === '0'
      && tag.attrs['data-style-left'] === '0'
      && tag.attrs['data-style-right'] === '0'));
  expect(interactive.length).toBeGreaterThan(0);
  for (const target of interactive) {
    const height = Math.max(
      numericAttr(target, 'data-style-min-height'),
      numericAttr(target, 'data-style-height'),
    );
    expect(height, `${target.attrs['data-testid'] ?? target.attrs['aria-label'] ?? target.tag}`)
      .toBeGreaterThanOrEqual(minimum);
  }
}

function renderStory(
  story: { readonly args?: Record<string, unknown> },
  mode: TokenMode,
  appearance: 'light' | 'dark',
  argsOverride: Record<string, unknown> = {},
): string {
  const Component = (driverLedgerMeta as {
    readonly component?: ComponentType<Record<string, unknown>>;
  }).component;
  expect(Component).toBeDefined();
  if (!Component) throw new Error('Story meta component missing');
  return renderToStaticMarkup(
    <TokenProvider mode={mode} appearance={appearance}>
      <Component {...(story.args ?? {})} {...argsOverride} />
    </TokenProvider>,
  );
}

const ALL_STORIES = [PaymentReceived, PaymentError, CashReceipt, CashEarnings, CashHistory];

describe('driver ledger Cash/PaymentReceived compositions (DriverLedgerStates story)', () => {
  it('renders every new state in both modes/appearances with driver 56px touch targets', () => {
    for (const story of ALL_STORIES) {
      for (const mode of ['rider', 'driver'] as const) {
        for (const appearance of ['light', 'dark'] as const) {
          const html = renderStory(story, mode, appearance);
          assertTouchTargets(html, mode === 'driver' ? 56 : 48);
          expect(html).toContain('data-scroll="true"');
        }
      }
    }
  });

  it('renders the Payment received window contract selectors/copy without a fake confirmed state', () => {
    const html = renderStory(PaymentReceived, 'driver', 'dark');
    const tags = parseTags(html);
    findTag(tags, 'driver-payment-received');
    findTag(tags, 'driver-payment-received-dialog');
    findTag(tags, 'driver-payment-received-total');
    findTag(tags, 'driver-payment-received-confirm');
    findTag(tags, 'driver-payment-received-not-now');
    expect(html).toContain('Payment received');
    expect(html).toContain('Cash');
    expect(html).toContain('Pay the driver directly. The app only records that payment was received.');
    expect(html).toContain('$19.50');
    expect(html).toContain('Not now');
    expect(html).not.toContain('driver-payment-received-error');
    expect(html).not.toContain('driver-payment-received-confirmed');
    expect(html).toContain('data-safe-area="true"');
    expect(html).toContain('data-keyboard-avoiding="true"');
    expect(html).toContain('data-scroll="true"');

    const errorHtml = renderStory(PaymentError, 'driver', 'dark');
    const errorTags = parseTags(errorHtml);
    expect(findTag(errorTags, 'driver-payment-received-error').attrs['aria-live']).toBe('polite');
    expect(errorHtml).toContain('Payment service unavailable. Please try again.');
    expect(errorHtml).toContain('Retry');
    expect(errorHtml).not.toContain('driver-payment-received-confirmed');
  });

  it('renders the Cash receipt method/status/action and supporting copy', () => {
    const html = renderStory(CashReceipt, 'driver', 'dark');
    const tags = parseTags(html);
    const method = findTag(tags, 'driver-receipt-payment-method');
    expect(html).toContain('Cash');
    expect(method.attrs['aria-label'] ?? html).toBeTruthy();
    expect(findTag(tags, 'driver-receipt-payment-status').attrs['aria-label'])
      .toBe('Rider payment: Payment pending');
    expect(findTag(tags, 'driver-receipt-payment-received').attrs['data-disabled']).toBe('false');
    expect(html).toContain('Pay the driver directly. The driver confirms receipt in their app.');
  });

  it('renders the Cash earnings split with unique selectors and supporting note', () => {
    const html = renderStory(CashEarnings, 'driver', 'dark');
    const tags = parseTags(html);
    const section = findTag(tags, 'driver-earnings-cash-section');
    expect(section.attrs['aria-label']).toBe('Cash');
    findTag(tags, 'driver-earnings-cash-total');
    findTag(tags, 'driver-earnings-cash-pending');
    findTag(tags, 'driver-earnings-cash-confirmed');
    findTag(tags, 'driver-earnings');
    expect(tags.filter((tag) => tag.attrs['data-testid'] === 'driver-earnings-cash')).toHaveLength(0);
    expect(html).toContain('Pay the driver directly. The app only records that payment was received.');
    expect(html).toContain('Paid directly — not part of Available/withdrawable.');
    expect(html).toContain('$20.00');
    expect(html).toContain('$12.50');
    expect(html).toContain('$7.50');
    expect(html).toContain('Available');
    expect(html).toContain('$45.00');
  });

  it('renders per-trip history Cash pending state, action and detail selectors', () => {
    const html = renderStory(CashHistory, 'driver', 'dark');
    const tags = parseTags(html);
    findTag(tags, 'driver-history-payment-status-ride-1');
    findTag(tags, 'driver-history-payment-received-ride-1');
    findTag(tags, 'driver-history-detail-payment-method');
    findTag(tags, 'driver-history-detail-payment-status');
    findTag(tags, 'driver-history-detail-payment-received');
    expect(html).toContain('Cash · Payment pending');
    expect(html).toContain('Pay the driver directly. The driver confirms receipt in their app.');
  });

  it('scales text at 200% while keeping scroll/safe-area wrappers', () => {
    const maxFontSize = (html: string): number =>
      Math.max(
        0,
        ...parseTags(html)
          .filter((tag) => tag.tag === 'span' && tag.attrs['data-style-font-size'] !== undefined)
          .map((tag) => numericAttr(tag, 'data-style-font-size')),
      );
    for (const story of [CashReceipt, CashEarnings, CashHistory, PaymentReceived]) {
      const base = renderStory(story, 'driver', 'dark');
      const scaled = renderStory(story, 'driver', 'dark', { textScale: 2 });
      expect(maxFontSize(scaled)).toBeGreaterThan(maxFontSize(base));
      expect(scaled).toContain('data-scroll="true"');
      expect(scaled).toContain('data-safe-area="true"');
    }
  });
});
