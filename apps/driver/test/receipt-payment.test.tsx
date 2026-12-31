import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import type { RidePaymentSnapshot } from '../src/core/receipt';
import {
  CASH_LABEL,
  COMPLETED_CASH_PENDING_COPY,
  PAYMENT_FAILED_LABEL,
  PAYMENT_NOT_REPORTED_LABEL,
  PAYMENT_PAID_LABEL,
  PAYMENT_PENDING_LABEL,
  PAYMENT_RECEIVED_LABEL,
  SAVED_PAYMENT_METHOD_LABEL,
  receiptFrom,
} from '../src/core/receipt';
import { ReceiptScreen, type ReceiptScreenProps } from '../src/features/payment/ReceiptScreen';

let fontScale = 1;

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
    accessibilityHint?: string;
    accessibilityState?: { selected?: boolean; disabled?: boolean };
    disabled?: boolean;
    style?: StyleValue;
    [key: string]: unknown;
  }

  function baseAttrs(props: MockProps): Record<string, unknown> {
    const attrs: Record<string, unknown> = { ...styleAttrs(props.style) };
    if (props.testID) attrs['data-testid'] = props.testID;
    if (props.accessibilityLabel) attrs['aria-label'] = props.accessibilityLabel;
    if (props.accessibilityRole) attrs.role = props.accessibilityRole;
    if (props.accessibilityHint) attrs['aria-description'] = props.accessibilityHint;
    if (props.accessibilityLiveRegion) attrs['aria-live'] = props.accessibilityLiveRegion;
    if (props.accessibilityState?.selected !== undefined) {
      attrs['data-selected'] = String(Boolean(props.accessibilityState.selected));
    }
    if (props.disabled !== undefined) attrs['data-disabled'] = String(Boolean(props.disabled));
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
  const TextInput = (props: MockProps) => ReactModule.createElement('input', baseAttrs(props));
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
    TextInput,
    ScrollView,
    SafeAreaView,
    KeyboardAvoidingView,
    Platform: { OS: 'web' },
    PixelRatio: { getFontScale: () => fontScale },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});

const RECEIPT = receiptFrom({
  receipt: {
    payment: {
      payment_id: 'payment-secret-id',
      status: 'paid',
      amount_cents: 1950,
      captured_cents: 1950,
      net_cents: 1950,
      currency: 'USD',
    },
    breakdown: {
      currency: 'USD',
      minor_unit_exponent: 2,
      base_fare_minor: 1200,
      distance_fare_minor: 440,
      time_fare_minor: 200,
      subtotal_minor: 1840,
      tax_minor: 160,
      total_minor: 1950,
      tip_minor: 0,
      grand_total_minor: 1950,
      lines: [],
    },
  },
});

function renderReceipt(props: Partial<ReceiptScreenProps> = {}): string {
  return renderToStaticMarkup(
    <TokenProvider mode="driver" appearance="dark">
      <ReceiptScreen
        receipt={RECEIPT}
        earnings={null}
        busy={false}
        ratingBusy={false}
        onRetry={() => undefined}
        onSubmitRating={() => Promise.resolve(true)}
        onDone={() => undefined}
        {...props}
      />
    </TokenProvider>,
  );
}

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

beforeEach(() => {
  fontScale = 1;
});

describe('ReceiptScreen payment method/status/action', () => {
  it('renders completed pending Cash method, status, supporting copy, and an enabled action', () => {
    const html = renderReceipt({
      paymentStatus: { status: 'pending', methodType: 'cash' },
      onOpenPaymentReceived: () => undefined,
    });
    const tags = parseTags(html);
    const method = findTag(tags, 'driver-receipt-payment-method');
    expect(method.attrs['aria-label']).toBe(`Payment method: ${CASH_LABEL}`);
    expect(html).toContain(CASH_LABEL);
    expect(findTag(tags, 'driver-receipt-payment-status').attrs['aria-label'])
      .toBe(`Rider payment: ${PAYMENT_PENDING_LABEL}`);
    expect(html).toContain(PAYMENT_PENDING_LABEL);
    expect(html).toContain(COMPLETED_CASH_PENDING_COPY);
    expect(findTag(tags, 'driver-receipt-payment-received').attrs['data-disabled']).toBe('false');
    expect(findTag(tags, 'driver-receipt-payment-received').attrs['aria-label'])
      .toBe(PAYMENT_RECEIVED_LABEL);
    // Receipt payload payment ids are never rendered.
    expect(html).not.toContain('payment-secret-id');
  });

  it('keeps the completed pending Cash action disabled without a handler or when locked', () => {
    const noHandler = renderReceipt({
      paymentStatus: { status: 'pending', methodType: 'cash' },
    });
    expect(findTag(parseTags(noHandler), 'driver-receipt-payment-received').attrs['data-disabled'])
      .toBe('true');

    const locked = renderReceipt({
      paymentStatus: { status: 'pending', methodType: 'cash' },
      onOpenPaymentReceived: () => undefined,
      paymentActionDisabled: true,
    });
    expect(findTag(parseTags(locked), 'driver-receipt-payment-received').attrs['data-disabled'])
      .toBe('true');
  });

  it('renders confirmed Cash as Payment received with no action or pending copy', () => {
    const html = renderReceipt({
      paymentStatus: { status: 'paid', methodType: 'cash', paidAt: '2026-12-30T10:00:00Z' },
      onOpenPaymentReceived: () => undefined,
    });
    const tags = parseTags(html);
    expect(findTag(tags, 'driver-receipt-payment-method').attrs['aria-label'])
      .toBe(`Payment method: ${CASH_LABEL}`);
    expect(findTag(tags, 'driver-receipt-payment-status').attrs['aria-label'])
      .toBe(`Rider payment: ${PAYMENT_RECEIVED_LABEL}`);
    expect(html).not.toContain('data-testid="driver-receipt-payment-received"');
    expect(html).not.toContain(COMPLETED_CASH_PENDING_COPY);
  });

  it('renders card/wallet labels and public failure copy read-only without leaking provider detail', () => {
    const cardPending = renderReceipt({
      paymentStatus: { status: 'pending', methodType: 'card' },
      onOpenPaymentReceived: () => undefined,
    });
    expect(cardPending).toContain(SAVED_PAYMENT_METHOD_LABEL);
    expect(cardPending).toContain(PAYMENT_PENDING_LABEL);
    expect(cardPending).not.toContain('data-testid="driver-receipt-payment-received"');

    const walletFailed = renderReceipt({
      paymentStatus: { status: 'failed', methodType: 'wallet', failureReason: 'insufficient_funds' },
    });
    expect(walletFailed).toContain(SAVED_PAYMENT_METHOD_LABEL);
    expect(walletFailed).toContain(PAYMENT_FAILED_LABEL);
    expect(walletFailed).toContain('Insufficient funds');
    expect(walletFailed).not.toContain('data-testid="driver-receipt-payment-received"');

    const rawUnknownFailure = renderReceipt({
      paymentStatus: {
        status: 'failed',
        methodType: 'card',
        failureReason: 'stripe: visa 4242 was declined by issuer-secret',
      },
      onOpenPaymentReceived: () => undefined,
    });
    expect(rawUnknownFailure).toContain('Payment could not be completed');
    expect(rawUnknownFailure).not.toContain('issuer-secret');
    expect(rawUnknownFailure).not.toContain('4242');
    expect(rawUnknownFailure).not.toContain('visa');
  });

  it('hides the method row/action for legacy or unknown method type and keeps legacy status copy', () => {
    const legacyPaid = renderReceipt({
      paymentStatus: { status: 'paid', methodType: 'unknown' },
      onOpenPaymentReceived: () => undefined,
    });
    const legacyTags = parseTags(legacyPaid);
    expect(legacyTags.some((tag) => tag.attrs['data-testid'] === 'driver-receipt-payment-method'))
      .toBe(false);
    expect(findTag(legacyTags, 'driver-receipt-payment-status').attrs['aria-label'])
      .toBe(`Rider payment: ${PAYMENT_PAID_LABEL}`);
    expect(legacyPaid).not.toContain('data-testid="driver-receipt-payment-received"');
    expect(legacyPaid).not.toContain(CASH_LABEL);

    const missing = renderReceipt({ paymentStatus: null });
    expect(findTag(parseTags(missing), 'driver-receipt-payment-status').attrs['aria-label'])
      .toBe(`Rider payment: ${PAYMENT_NOT_REPORTED_LABEL}`);
  });

  it('hides payment state/action entirely for non-completed Cash rides', () => {
    const snapshots: RidePaymentSnapshot[] = [
      { status: 'pending', methodType: 'cash' },
      { status: 'paid', methodType: 'cash' },
    ];
    for (const rideStatus of ['accepted', 'driver_arrived', 'in_progress', 'cancelled', 'no_driver_available']) {
      for (const paymentStatus of snapshots) {
        const html = renderReceipt({
          rideStatus,
          paymentStatus,
          onOpenPaymentReceived: () => undefined,
        });
        expect(html, `${rideStatus}/${paymentStatus.status}`)
          .not.toContain('data-testid="driver-receipt-payment-method"');
        expect(html, `${rideStatus}/${paymentStatus.status}`)
          .not.toContain('data-testid="driver-receipt-payment-status"');
        expect(html, `${rideStatus}/${paymentStatus.status}`)
          .not.toContain('data-testid="driver-receipt-payment-received"');
      }
    }
  });

  it('renders the payment section independently of a receipt load error', () => {
    const html = renderReceipt({
      paymentStatus: { status: 'pending', methodType: 'cash' },
      onOpenPaymentReceived: () => undefined,
      error: 'Could not load receipt',
    });
    const tags = parseTags(html);
    findTag(tags, 'driver-receipt-payment-method');
    expect(findTag(tags, 'driver-receipt-payment-status').attrs['aria-label'])
      .toBe(`Rider payment: ${PAYMENT_PENDING_LABEL}`);
    expect(findTag(tags, 'driver-receipt-payment-received').attrs['data-disabled']).toBe('false');
    expect(html).toContain('Could not load receipt');
  });

  it('scales payment copy and keeps 56px touch targets at 200% text', () => {
    const base = renderReceipt({
      paymentStatus: { status: 'pending', methodType: 'cash' },
      onOpenPaymentReceived: () => undefined,
    });
    fontScale = 2;
    const scaled = renderReceipt({
      paymentStatus: { status: 'pending', methodType: 'cash' },
      onOpenPaymentReceived: () => undefined,
    });
    const maxFontSize = (html: string): number =>
      Math.max(
        0,
        ...parseTags(html)
          .filter((tag) => tag.tag === 'span' && tag.attrs['data-style-font-size'] !== undefined)
          .map((tag) => numericAttr(tag, 'data-style-font-size')),
      );
    expect(maxFontSize(scaled)).toBeGreaterThan(maxFontSize(base));
    for (const tag of parseTags(scaled).filter((candidate) => candidate.attrs['data-interactive'] === 'true')) {
      const height = Math.max(
        numericAttr(tag, 'data-style-min-height'),
        numericAttr(tag, 'data-style-height'),
      );
      expect(height, tag.attrs['data-testid'] ?? tag.attrs['aria-label']).toBeGreaterThanOrEqual(56);
    }
  });
});
