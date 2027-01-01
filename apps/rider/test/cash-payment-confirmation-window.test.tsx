import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import { CashPaymentConfirmationWindow } from '../src/features/payments/CashPaymentConfirmationWindow';
import {
  CASH_CONFIRM_ACTION_LABEL,
  CASH_CONFIRM_BUSY_LABEL,
  CASH_CONFIRM_CONTEXT,
  CASH_CONFIRM_LOADING_TOTAL_LABEL,
  CASH_CONFIRM_NOT_NOW_LABEL,
  CASH_CONFIRM_RETRY_LABEL,
  CASH_CONFIRM_TITLE,
} from '../src/features/payments/cashPaymentConfirmation';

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
  props: Partial<React.ComponentProps<typeof CashPaymentConfirmationWindow>> = {},
  appearance: 'light' | 'dark' = 'light',
): string {
  return renderToStaticMarkup(
    <TokenProvider mode="rider" appearance={appearance}>
      <CashPaymentConfirmationWindow
        visible
        total="$19.50"
        onConfirm={() => undefined}
        onDismiss={() => undefined}
        {...props}
      />
    </TokenProvider>,
  );
}

describe('rider CashPaymentConfirmationWindow composition', () => {
  it('renders only while visible', () => {
    const html = renderWindow({ visible: false });
    expect(html).not.toContain('data-testid="rider-cash-payment-window"');
    expect(html).not.toContain(CASH_CONFIRM_TITLE);
  });

  it('renders title/context/total/actions over the shared modal', () => {
    const html = renderWindow();
    const tags = parseTags(html);
    const root = findTag(tags, 'rider-cash-payment-window');
    expect(root.attrs['data-style-position']).toBe('absolute');
    expect(html).toContain(CASH_CONFIRM_TITLE);
    expect(html).toContain(CASH_CONFIRM_CONTEXT);
    const total = findTag(tags, 'rider-cash-payment-window-total');
    expect(total.attrs['aria-label']).toBe('Trip total: $19.50');
    expect(html).toContain(CASH_CONFIRM_ACTION_LABEL);
    const confirm = findTag(tags, 'rider-cash-payment-window-confirm');
    expect(confirm.attrs['data-disabled']).toBe('false');
    const notNow = findTag(tags, 'rider-cash-payment-window-not-now');
    expect(notNow.attrs['aria-label']).toBe(CASH_CONFIRM_NOT_NOW_LABEL);
    expect(findTag(tags, 'rider-cash-payment-window-dialog').attrs.role).toBe('dialog');
    expect(findTag(tags, 'rider-cash-payment-window-scrim').attrs['aria-label']).toBe('Not now');
    expect(html).not.toContain('data-testid="rider-cash-payment-window-loading-total"');
    expect(html).not.toContain('data-testid="rider-cash-payment-window-error"');
    expect(html).not.toContain('Payment received');
  });

  it('shows loading/error/retry total states and disables Yes, I paid until total resolves', () => {
    const loading = renderWindow({ total: undefined, totalLoading: true });
    const loadingTags = parseTags(loading);
    expect(findTag(loadingTags, 'rider-cash-payment-window-loading-total').attrs['aria-live']).toBe('polite');
    expect(loading).toContain(CASH_CONFIRM_LOADING_TOTAL_LABEL);
    expect(loading).not.toContain('data-testid="rider-cash-payment-window-total"');
    expect(findTag(loadingTags, 'rider-cash-payment-window-confirm').attrs['data-disabled']).toBe('true');
    expect(findTag(loadingTags, 'rider-cash-payment-window-not-now').attrs['data-disabled']).toBe('false');

    const missingTotal = renderWindow({ total: undefined });
    expect(missingTotal).toContain('data-testid="rider-cash-payment-window-loading-total"');
    expect(findTag(parseTags(missingTotal), 'rider-cash-payment-window-confirm').attrs['data-disabled']).toBe('true');

    const failed = renderWindow({
      total: undefined,
      totalError: 'Receipt total unavailable',
      onRetryTotal: () => undefined,
    });
    const failedTags = parseTags(failed);
    expect(findTag(failedTags, 'rider-cash-payment-window-error').attrs['aria-live']).toBe('polite');
    expect(failed).toContain('Receipt total unavailable');
    expect(findTag(failedTags, 'rider-cash-payment-window-retry-total').attrs['data-disabled']).toBe('false');
    expect(failed).toContain(CASH_CONFIRM_RETRY_LABEL);
    expect(findTag(failedTags, 'rider-cash-payment-window-confirm').attrs['data-disabled']).toBe('true');
  });

  it('renders public report errors verbatim with Retry only when retryable and never fakes payment', () => {
    const retryable = renderWindow({
      error: 'The service is unavailable. Please try again.',
      errorRetryable: true,
      onRetryConfirm: () => undefined,
    });
    const tags = parseTags(retryable);
    const error = findTag(tags, 'rider-cash-payment-window-error');
    expect(error.attrs['aria-live']).toBe('polite');
    expect(retryable).toContain('The service is unavailable. Please try again.');
    expect(retryable).toContain(CASH_CONFIRM_RETRY_LABEL);
    expect(retryable).not.toContain('Payment received');
    expect(retryable).not.toContain('You reported paying');

    const nonRetryable = renderWindow({ error: 'cash payment cannot be reported in its current state' });
    expect(nonRetryable).toContain('cash payment cannot be reported in its current state');
    expect(nonRetryable).not.toContain(CASH_CONFIRM_RETRY_LABEL);
  });

  it('locks both actions and dismissal while busy with the Reporting… label', () => {
    const busy = renderWindow({ busy: true });
    const tags = parseTags(busy);
    const confirm = findTag(tags, 'rider-cash-payment-window-confirm');
    expect(confirm.attrs['data-disabled']).toBe('true');
    expect(confirm.attrs['data-busy']).toBe('true');
    expect(busy).toContain(CASH_CONFIRM_BUSY_LABEL);
    expect(findTag(tags, 'rider-cash-payment-window-not-now').attrs['data-disabled']).toBe('true');
    expect(findTag(tags, 'rider-cash-payment-window-scrim').attrs['data-disabled']).toBe('true');
  });
});
