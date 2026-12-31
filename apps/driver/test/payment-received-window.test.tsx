import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import { PaymentReceivedWindow } from '../src/features/payment/PaymentReceivedWindow';
import {
  CASH_LABEL,
  CASH_SUPPORTING_COPY,
  PAYMENT_LOADING_TOTAL_LABEL,
  PAYMENT_NOT_NOW_LABEL,
  PAYMENT_RECEIVED_BUSY_LABEL,
  PAYMENT_RECEIVED_TITLE,
  PAYMENT_RETRY_LABEL,
} from '../src/core/receipt';

(globalThis as { React?: typeof React }).React = React;

vi.mock('react-native-svg', async () => {
  const ReactModule = await import('react');
  const Svg = ({ children }: { children?: React.ReactNode }) =>
    ReactModule.createElement('svg', null, children);
  const shape = (name: string) => (props: Record<string, unknown>) =>
    ReactModule.createElement(name, props);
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
  const ReactModule = await import('react');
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
    children?: React.ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityLiveRegion?: string;
    accessibilityState?: { disabled?: boolean; busy?: boolean; selected?: boolean };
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
    if (props.accessibilityLiveRegion) attrs['aria-live'] = props.accessibilityLiveRegion;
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
    ReactModule.createElement('div', baseAttrs(props), children);
  const Text = ({ children, ...props }: MockProps) =>
    ReactModule.createElement('span', baseAttrs(props), children);
  const Pressable = ({ children, ...props }: MockProps) =>
    ReactModule.createElement(
      props.accessibilityRole === 'button' ? 'button' : 'div',
      { ...baseAttrs(props), 'data-interactive': 'true' },
      children,
    );
  const ScrollView = ({ children, ...props }: MockProps) =>
    ReactModule.createElement('div', { ...baseAttrs(props), 'data-scroll': 'true' }, children);
  const SafeAreaView = ({ children, ...props }: MockProps) =>
    ReactModule.createElement('div', { ...baseAttrs(props), 'data-safe-area': 'true' }, children);
  const KeyboardAvoidingView = ({ children, ...props }: MockProps) =>
    ReactModule.createElement('div', { ...baseAttrs(props), 'data-keyboard-avoiding': 'true' }, children);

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

function renderWindow(
  props: Partial<React.ComponentProps<typeof PaymentReceivedWindow>> = {},
  appearance: 'light' | 'dark' = 'dark',
): string {
  return renderToStaticMarkup(
    <TokenProvider mode="driver" appearance={appearance}>
      <PaymentReceivedWindow
        visible
        total="$19.50"
        onConfirm={() => undefined}
        onDismiss={() => undefined}
        {...props}
      />
    </TokenProvider>,
  );
}

function numericAttr(tag: ParsedTag, attr: string): number {
  const value = Number.parseFloat(tag.attrs[attr] ?? '');
  return Number.isFinite(value) ? value : 0;
}

function assertDriverTouchTargets(html: string): void {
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
      .toBeGreaterThanOrEqual(56);
  }
}

describe('driver PaymentReceivedWindow composition', () => {
  it('renders only while visible', () => {
    const html = renderWindow({ visible: false });
    expect(html).not.toContain('data-testid="driver-payment-received"');
    expect(html).not.toContain(PAYMENT_RECEIVED_TITLE);
  });

  it('renders the locked copy/selectors over the shared modal for a resolved total', () => {
    const html = renderWindow();
    const tags = parseTags(html);
    const root = findTag(tags, 'driver-payment-received');
    expect(root.attrs['data-style-position']).toBe('absolute');
    const total = findTag(tags, 'driver-payment-received-total');
    expect(total.attrs['aria-label']).toBe('Trip total: $19.50');
    const confirm = findTag(tags, 'driver-payment-received-confirm');
    expect(confirm.attrs['data-disabled']).toBe('false');
    expect(confirm.attrs['data-busy']).toBe('false');
    const notNow = findTag(tags, 'driver-payment-received-not-now');
    expect(notNow.attrs['data-disabled']).toBe('false');
    expect(notNow.attrs['aria-label']).toBe(PAYMENT_NOT_NOW_LABEL);
    expect(findTag(tags, 'driver-payment-received-dialog').attrs.role).toBe('dialog');
    expect(findTag(tags, 'driver-payment-received-scrim').attrs['aria-label']).toBe('Not now');

    expect(html).toContain(CASH_LABEL);
    expect(html).toContain(CASH_SUPPORTING_COPY);
    expect(html).toContain(PAYMENT_RECEIVED_TITLE);
    expect(html).toContain('$19.50');
    expect(html).not.toContain('data-testid="driver-payment-received-loading-total"');
    expect(html).not.toContain('data-testid="driver-payment-received-error"');
    expect(html).not.toContain('data-testid="driver-payment-received-retry-total"');
    expect(html).not.toContain('data-testid="driver-payment-received-confirmed"');
    assertDriverTouchTargets(html);
  });

  it('shows explicit loading/error/retry total states and disables confirm until resolved', () => {
    const loading = renderWindow({ total: undefined, totalLoading: true });
    const loadingTags = parseTags(loading);
    expect(findTag(loadingTags, 'driver-payment-received-loading-total').attrs['aria-live']).toBe('polite');
    expect(loading).toContain(PAYMENT_LOADING_TOTAL_LABEL);
    expect(loading).not.toContain('data-testid="driver-payment-received-total"');
    expect(findTag(loadingTags, 'driver-payment-received-confirm').attrs['data-disabled']).toBe('true');
    expect(findTag(loadingTags, 'driver-payment-received-not-now').attrs['data-disabled']).toBe('false');

    // Missing total without explicit loading/error still never fabricates a total.
    const missingTotal = renderWindow({ total: undefined });
    expect(missingTotal).toContain('data-testid="driver-payment-received-loading-total"');
    expect(missingTotal).not.toContain('data-testid="driver-payment-received-total"');
    expect(findTag(parseTags(missingTotal), 'driver-payment-received-confirm').attrs['data-disabled']).toBe('true');

    const failed = renderWindow({
      total: undefined,
      totalError: 'Receipt total unavailable',
      onRetryTotal: () => undefined,
    });
    const failedTags = parseTags(failed);
    expect(findTag(failedTags, 'driver-payment-received-error').attrs['aria-live']).toBe('polite');
    expect(failed).toContain('Receipt total unavailable');
    expect(findTag(failedTags, 'driver-payment-received-retry-total').attrs['data-disabled']).toBe('false');
    expect(failed).toContain(PAYMENT_RETRY_LABEL);
    expect(failed).not.toContain('data-testid="driver-payment-received-total"');
    expect(findTag(failedTags, 'driver-payment-received-confirm').attrs['data-disabled']).toBe('true');
  });

  it('renders public confirm errors verbatim with Retry only when retryable, never faking confirmed', () => {
    const retryable = renderWindow({
      error: 'Payment service unavailable. Please try again.',
      errorRetryable: true,
      onRetryConfirm: () => undefined,
    });
    const tags = parseTags(retryable);
    const error = findTag(tags, 'driver-payment-received-error');
    expect(error.attrs['aria-live']).toBe('polite');
    expect(retryable).toContain('Payment service unavailable. Please try again.');
    expect(retryable).toContain(PAYMENT_RETRY_LABEL);
    expect(findTag(tags, 'driver-payment-received-confirm').attrs['data-disabled']).toBe('false');
    expect(retryable).not.toContain('Payment received confirmed');

    const nonRetryable = renderWindow({ error: 'Cash is not available for this ride' });
    expect(nonRetryable).toContain('Cash is not available for this ride');
    expect(nonRetryable).not.toContain(PAYMENT_RETRY_LABEL);
  });

  it('locks both actions and dismissal while busy with the Saving… label', () => {
    const busy = renderWindow({ busy: true });
    const tags = parseTags(busy);
    const confirm = findTag(tags, 'driver-payment-received-confirm');
    expect(confirm.attrs['data-disabled']).toBe('true');
    expect(confirm.attrs['data-busy']).toBe('true');
    expect(busy).toContain(PAYMENT_RECEIVED_BUSY_LABEL);
    expect(findTag(tags, 'driver-payment-received-not-now').attrs['data-disabled']).toBe('true');
    expect(findTag(tags, 'driver-payment-received-scrim').attrs['data-disabled']).toBe('true');
    assertDriverTouchTargets(busy);
  });

  it('keeps 56px targets and scroll/safe-area wrappers through light/dark and 200% text', () => {
    for (const appearance of ['light', 'dark'] as const) {
      const html = renderWindow({ textScale: 2, error: 'Retry needed', errorRetryable: true }, appearance);
      expect(html).toContain('data-scroll="true"');
      expect(html).toContain('data-safe-area="true"');
      expect(html).toContain('data-keyboard-avoiding="true"');
      assertDriverTouchTargets(html);
    }
    const base = renderWindow({}, 'light');
    const scaled = renderWindow({ textScale: 2 }, 'light');
    const baseText = parseTags(base).find((tag) => tag.tag === 'span' && tag.attrs['data-style-font-size'] !== undefined);
    const scaledText = parseTags(scaled).find((tag) => tag.tag === 'span' && tag.attrs['data-style-font-size'] !== undefined);
    expect(numericAttr(scaledText as ParsedTag, 'data-style-font-size')).toBeGreaterThan(
      numericAttr(baseText as ParsedTag, 'data-style-font-size'),
    );
  });
});
