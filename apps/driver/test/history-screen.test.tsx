import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import { themeFor } from '@poc/ui';
import {
  COMPLETED_CASH_PENDING_COPY,
  PAYMENT_RECEIVED_LABEL,
  type RidePaymentSnapshot,
} from '../src/core/receipt';
import { HISTORY_PAGE_LIMIT } from '../src/core/history';

(globalThis as { React?: typeof React }).React = React;

const mockApi = vi.hoisted(() => ({
  getDriverHistoryConditional: vi.fn(),
  getReceiptConditional: vi.fn(),
}));

vi.mock('../src/api/client', () => ({
  driverApi: mockApi,
}));

interface EffectRecord {
  readonly deps?: readonly unknown[];
  readonly cleanup?: () => void;
}

interface HookRuntime {
  index: number;
  slots: unknown[];
  effects: Map<number, EffectRecord>;
  theme: ReturnType<typeof themeFor>;
}

let runtime: HookRuntime | null = null;

function depsChanged(
  previous: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined,
): boolean {
  if (previous === undefined || next === undefined) return true;
  if (previous.length !== next.length) return true;
  return previous.some((value, index) => !Object.is(value, next[index]));
}

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)) => {
      if (!runtime) return actual.useState(initial);
      const hook = runtime;
      const slot = hook.index++;
      if (!(slot in hook.slots)) {
        hook.slots[slot] =
          typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((previous: T) => T)): void => {
        const previous = hook.slots[slot] as T;
        hook.slots[slot] =
          typeof next === 'function' ? (next as (previous: T) => T)(previous) : next;
      };
      return [hook.slots[slot] as T, setState] as const;
    },
    useRef: <T,>(initial: T) => {
      if (!runtime) return actual.useRef(initial);
      const hook = runtime;
      const slot = hook.index++;
      if (!(slot in hook.slots)) hook.slots[slot] = { current: initial };
      return hook.slots[slot] as { current: T };
    },
    useCallback: <T extends (...args: never[]) => unknown>(callback: T, deps: readonly unknown[]) => {
      if (!runtime) return actual.useCallback(callback, deps);
      const hook = runtime;
      const slot = hook.index++;
      const previous = hook.slots[slot] as { callback: T; deps: readonly unknown[] } | undefined;
      if (!previous || depsChanged(previous.deps, deps)) {
        hook.slots[slot] = { callback, deps };
      }
      return (hook.slots[slot] as { callback: T }).callback;
    },
    useEffect: (effect: () => void | (() => void), deps?: readonly unknown[]) => {
      if (!runtime) return actual.useEffect(effect, deps);
      const hook = runtime;
      const slot = hook.index++;
      const previous = hook.effects.get(slot);
      if (previous && !depsChanged(previous.deps, deps)) return;
      previous?.cleanup?.();
      const cleanup = effect();
      hook.effects.set(slot, {
        deps,
        cleanup: typeof cleanup === 'function' ? cleanup : undefined,
      });
    },
    useContext: <T,>(context: T) => {
      if (!runtime) return actual.useContext(context as never);
      return runtime.theme as unknown as T;
    },
  };
});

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
    accessibilityState?: Record<string, unknown>;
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
    if (props.accessibilityState?.disabled !== undefined) {
      attrs['data-disabled'] = String(Boolean(props.accessibilityState.disabled));
    }
    if (props.accessibilityState?.busy !== undefined) {
      attrs['data-busy'] = String(Boolean(props.accessibilityState.busy));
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

const { HistoryScreen } = await import('../src/features/history/HistoryScreen');

interface DomNode {
  readonly tag: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly ancestors: readonly string[];
}

function parseDom(html: string): DomNode[] {
  const nodes: DomNode[] = [];
  const stack: { tag: string; testID?: string }[] = [];
  const tagRe = /<(\/?)([a-zA-Z0-9]+)([^>]*?)(\/?)>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(html)) !== null) {
    const closing = match[1] === '/';
    const tag = match[2] ?? '';
    const attributeText = match[3] ?? '';
    const selfClosing = match[4] === '/';
    if (closing) {
      for (let index = stack.length - 1; index >= 0; index -= 1) {
        if (stack[index]?.tag === tag) {
          stack.splice(index);
          break;
        }
      }
      continue;
    }
    const attrs: Record<string, string> = {};
    const attrRe = /([a-zA-Z0-9:-]+)="([^"]*)"/g;
    let attrMatch: RegExpExecArray | null;
    while ((attrMatch = attrRe.exec(attributeText)) !== null) {
      attrs[attrMatch[1] ?? ''] = (attrMatch[2] ?? '')
        .replaceAll('&quot;', '"')
        .replaceAll('&amp;', '&')
        .replaceAll('&#x27;', "'");
    }
    const ancestors = stack
      .map((entry) => entry.testID)
      .filter((value): value is string => value !== undefined);
    nodes.push({ tag, attrs, ancestors });
    if (!selfClosing) {
      stack.push({
        tag,
        ...(attrs['data-testid'] !== undefined ? { testID: attrs['data-testid'] } : {}),
      });
    }
  }
  return nodes;
}

function findTag(nodes: readonly DomNode[], testID: string): DomNode {
  const node = nodes.find((candidate) => candidate.attrs['data-testid'] === testID);
  expect(node, `missing testID ${testID}`).toBeDefined();
  return node as DomNode;
}

function numericAttr(node: DomNode, attr: string): number {
  const value = Number.parseFloat(node.attrs[attr] ?? '');
  return Number.isFinite(value) ? value : 0;
}

function maxFontSize(html: string): number {
  return Math.max(
    0,
    ...parseDom(html)
      .filter((node) => node.tag === 'span' && node.attrs['data-style-font-size'] !== undefined)
      .map((node) => numericAttr(node, 'data-style-font-size')),
  );
}

function findElement(
  node: React.ReactNode,
  predicate: (props: Record<string, unknown>) => boolean,
): React.ReactElement<Record<string, unknown>> | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child as React.ReactNode, predicate);
      if (found) return found;
    }
    return undefined;
  }
  if (!React.isValidElement(node)) return undefined;
  const props = node.props as Record<string, unknown>;
  if (predicate(props)) return node as React.ReactElement<Record<string, unknown>>;
  return findElement(props.children as React.ReactNode, predicate);
}

interface RenderOptions {
  readonly textScale?: number;
  readonly onOpenPaymentReceived?: (ride: { id: string }) => void;
  readonly isPaymentActionDisabled?: (rideId: string) => boolean;
  readonly confirmedPayments?: ReadonlyMap<string, RidePaymentSnapshot>;
  readonly refreshSignal?: number;
}

function resetRuntime(): void {
  runtime?.effects.forEach((record) => record.cleanup?.());
  runtime = {
    index: 0,
    slots: [],
    effects: new Map(),
    theme: themeFor('driver'),
  };
}

let lastElement: React.ReactElement | null = null;
let currentOptions: RenderOptions = {};

function renderScreen(options: RenderOptions = currentOptions): string {
  if (!runtime) throw new Error('Hook runtime not initialized');
  currentOptions = options;
  runtime.index = 0;
  lastElement = HistoryScreen(options) as React.ReactElement;
  return renderToStaticMarkup(lastElement);
}

function unmountScreen(): void {
  runtime?.effects.forEach((record) => record.cleanup?.());
  runtime = null;
  lastElement = null;
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function apiFailure(message: string): ApiFailure {
  return new ApiFailure({ status: 500, code: 'INTERNAL', message, retryable: false });
}

interface RideFixture {
  readonly id: string;
  readonly status?: string;
  readonly payment_status?: string;
  readonly payment_method_type?: string;
  readonly payment_failure_reason?: string;
  readonly total_fare?: number;
  readonly fare_currency?: string;
}

function historyRide(fixture: RideFixture): Record<string, unknown> {
  return {
    id: fixture.id,
    status: fixture.status ?? 'completed',
    pickup_address: '1 E2E Way',
    dropoff_address: 'E2E Destination Plaza',
    completed_at: '2026-12-30T10:00:00Z',
    total_fare: fixture.total_fare ?? 18.4,
    fare_currency: fixture.fare_currency ?? 'USD',
    ...(fixture.payment_status !== undefined ? { payment_status: fixture.payment_status } : {}),
    ...(fixture.payment_method_type !== undefined
      ? { payment_method_type: fixture.payment_method_type }
      : {}),
    ...(fixture.payment_failure_reason !== undefined
      ? { payment_failure_reason: fixture.payment_failure_reason }
      : {}),
    version: 1,
  };
}

const RIDE_FIXTURES: RideFixture[] = [
  { id: 'r-cash-pending', payment_status: 'pending', payment_method_type: 'cash' },
  { id: 'r-cash-paid', payment_status: 'paid', payment_method_type: 'cash' },
  { id: 'r-card-pending', payment_status: 'pending', payment_method_type: 'card' },
  {
    id: 'r-card-failed',
    payment_status: 'failed',
    payment_method_type: 'wallet',
    payment_failure_reason: 'card_declined',
  },
  { id: 'r-legacy-paid', payment_status: 'paid' },
  { id: 'r-unknown' },
  { id: 'r-active-cash', status: 'in_progress', payment_status: 'pending', payment_method_type: 'cash' },
  { id: 'r-cancelled-cash', status: 'cancelled', payment_status: 'pending', payment_method_type: 'cash' },
];

function pageResponse(
  fixtures: readonly RideFixture[],
  options: { readonly nextCursor?: string; readonly hasMore?: boolean; readonly notModified?: boolean } = {},
) {
  return {
    data: {
      rides: fixtures.map(historyRide),
      next_cursor: options.nextCursor,
      has_more: options.hasMore ?? false,
    },
    notModified: options.notModified ?? false,
  };
}

const RECEIPT_PAYLOAD = {
  receipt: {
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
};

beforeEach(() => {
  mockApi.getDriverHistoryConditional.mockReset();
  mockApi.getReceiptConditional.mockReset();
  runtime = null;
  lastElement = null;
  currentOptions = {};
  resetRuntime();
});

afterEach(() => {
  unmountScreen();
});

describe('HistoryScreen payment status and per-trip action', () => {
  it('renders per-row payment state, sibling action, accessibility labels, and hides ineligible states', async () => {
    mockApi.getDriverHistoryConditional.mockResolvedValue(pageResponse(RIDE_FIXTURES));
    const openSpy = vi.fn();
    renderScreen({ onOpenPaymentReceived: openSpy });
    expect(renderScreen({ onOpenPaymentReceived: openSpy })).toContain('Loading…');
    await flush();
    const html = renderScreen({ onOpenPaymentReceived: openSpy });
    const nodes = parseDom(html);

    // Cash pending: status + action as siblings of the row body, never nested inside it.
    expect(findTag(nodes, 'driver-history-payment-status-r-cash-pending').attrs['aria-label'])
      .toBeUndefined();
    expect(html).toContain('Cash · Payment pending');
    const actionNode = findTag(nodes, 'driver-history-payment-received-r-cash-pending');
    expect(actionNode.attrs['data-disabled']).toBe('false');
    expect(actionNode.attrs['aria-label']).toBe(PAYMENT_RECEIVED_LABEL);
    const statusNode = findTag(nodes, 'driver-history-payment-status-r-cash-pending');
    expect(statusNode.ancestors).not.toContain('driver-history-row-r-cash-pending');
    expect(actionNode.ancestors).not.toContain('driver-history-row-r-cash-pending');
    expect(findTag(nodes, 'driver-history-row-r-cash-pending').attrs['aria-label'])
      .toContain('Cash · Payment pending');

    // Cash confirmed: read-only, no action.
    expect(html).toContain('Cash · Payment received');
    expect(nodes.some((node) => node.attrs['data-testid'] === 'driver-history-payment-status-r-cash-paid'))
      .toBe(true);
    expect(nodes.some((node) => node.attrs['data-testid'] === 'driver-history-payment-received-r-cash-paid'))
      .toBe(false);

    // Card/wallet: read-only labels; failure uses mapped public copy.
    expect(html).toContain('Saved payment method · Payment pending');
    expect(html).toContain('Saved payment method · Payment failed');
    expect(nodes.some((node) => node.attrs['data-testid'] === 'driver-history-payment-received-r-card-pending'))
      .toBe(false);
    expect(findTag(nodes, 'driver-history-row-r-card-failed').attrs['aria-label'])
      .toContain('Saved payment method · Payment failed');

    // Legacy paid: existing Paid copy, no method label or action.
    expect(findTag(nodes, 'driver-history-payment-status-r-legacy-paid').attrs['aria-label']).toBeUndefined();
    expect(html).toContain('Paid');

    // Unknown/missing state and non-completed Cash rows show no payment state/action.
    for (const hiddenId of ['r-unknown', 'r-active-cash', 'r-cancelled-cash']) {
      expect(nodes.some((node) => node.attrs['data-testid'] === `driver-history-payment-status-${hiddenId}`))
        .toBe(false);
      expect(nodes.some((node) => node.attrs['data-testid'] === `driver-history-payment-received-${hiddenId}`))
        .toBe(false);
      expect(findTag(nodes, `driver-history-row-${hiddenId}`).attrs['aria-label'])
        .not.toContain('Cash ·');
    }

    // Action callback opens the window for that ride.
    const action = findElement(
      lastElement,
      (props) => props.testID === 'driver-history-payment-received-r-cash-pending',
    );
    expect(action).toBeDefined();
    (action?.props.onPress as () => void)();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0]?.[0]).toMatchObject({ id: 'r-cash-pending' });
  });

  it('merges confirmed payment snapshots monotonically and refreshes without regressing paid', async () => {
    mockApi.getDriverHistoryConditional.mockResolvedValueOnce(
      pageResponse([RIDE_FIXTURES[0] as RideFixture]),
    );
    const confirmed = new Map<string, RidePaymentSnapshot>([[
      'r-cash-pending',
      {
        status: 'paid',
        methodType: 'cash',
        paidAt: '2026-12-30T10:00:00Z',
        version: 5,
      },
    ]]);
    const openSpy = vi.fn();
    renderScreen({ onOpenPaymentReceived: openSpy });
    await flush();
    renderScreen({
      onOpenPaymentReceived: openSpy,
      confirmedPayments: confirmed,
    });
    await flush();
    const paidHtml = renderScreen({
      onOpenPaymentReceived: openSpy,
      confirmedPayments: confirmed,
    });
    expect(paidHtml).toContain('Cash · Payment received');
    expect(paidHtml).not.toContain('data-testid="driver-history-payment-received-r-cash-pending"');

    // A stale pending refresh after confirmation must not regress the row.
    mockApi.getDriverHistoryConditional.mockResolvedValueOnce(
      pageResponse([RIDE_FIXTURES[0] as RideFixture]),
    );
    renderScreen({
      onOpenPaymentReceived: openSpy,
      confirmedPayments: confirmed,
      refreshSignal: 1,
    });
    await flush();
    const refreshedHtml = renderScreen({
      onOpenPaymentReceived: openSpy,
      confirmedPayments: confirmed,
      refreshSignal: 1,
    });
    expect(mockApi.getDriverHistoryConditional).toHaveBeenCalledTimes(2);
    expect(refreshedHtml).toContain('Cash · Payment received');
    expect(refreshedHtml).not.toContain('data-testid="driver-history-payment-received-r-cash-pending"');
  });

  it('disables the action without a callback or when the ride action is locked', async () => {
    mockApi.getDriverHistoryConditional.mockResolvedValue(pageResponse([RIDE_FIXTURES[0] as RideFixture]));
    renderScreen();
    await flush();
    const noHandler = renderScreen();
    expect(findTag(parseDom(noHandler), 'driver-history-payment-received-r-cash-pending')
      .attrs['data-disabled']).toBe('true');

    const locked = renderScreen({
      onOpenPaymentReceived: () => undefined,
      isPaymentActionDisabled: (rideId) => rideId === 'r-cash-pending',
    });
    expect(findTag(parseDom(locked), 'driver-history-payment-received-r-cash-pending')
      .attrs['data-disabled']).toBe('true');
  });

  it('shows selected-ride detail payment selectors outside the receipt loading/error gate', async () => {
    mockApi.getDriverHistoryConditional.mockResolvedValue(pageResponse([RIDE_FIXTURES[0] as RideFixture]));
    mockApi.getReceiptConditional.mockReturnValue(new Promise(() => undefined));
    const openSpy = vi.fn();
    renderScreen({ onOpenPaymentReceived: openSpy });
    await flush();
    renderScreen({ onOpenPaymentReceived: openSpy });

    const row = findElement(lastElement, (props) => props.testID === 'driver-history-row-r-cash-pending');
    expect(row).toBeDefined();
    (row?.props.onPress as () => void)();
    const loadingHtml = renderScreen({ onOpenPaymentReceived: openSpy });
    const loadingNodes = parseDom(loadingHtml);
    expect(loadingHtml).toContain('Loading receipt…');
    expect(findTag(loadingNodes, 'driver-history-detail-payment-method').attrs['aria-label'])
      .toBe('Payment method: Cash');
    expect(findTag(loadingNodes, 'driver-history-detail-payment-status').attrs['aria-label'])
      .toBe('Payment status: Payment pending');
    expect(findTag(loadingNodes, 'driver-history-detail-payment-received').attrs['data-disabled'])
      .toBe('false');
    expect(loadingHtml).toContain(COMPLETED_CASH_PENDING_COPY);

    // Detail action opens the window for the selected ride.
    const detailAction = findElement(
      lastElement,
      (props) => props.testID === 'driver-history-detail-payment-received',
    );
    (detailAction?.props.onPress as () => void)();
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0]?.[0]).toMatchObject({ id: 'r-cash-pending' });

    // Receipt load error stays independent from the payment section.
    const receiptFailure = apiFailure('receipt unavailable');
    mockApi.getReceiptConditional.mockRejectedValueOnce(receiptFailure);
    (row?.props.onPress as () => void)();
    await flush();
    const errorHtml = renderScreen({ onOpenPaymentReceived: openSpy });
    const errorNodes = parseDom(errorHtml);
    expect(errorHtml).toContain('receipt unavailable');
    expect(errorHtml).toContain('Retry receipt');
    expect(findTag(errorNodes, 'driver-history-detail-payment-method').attrs['aria-label'])
      .toBe('Payment method: Cash');
    expect(findTag(errorNodes, 'driver-history-detail-payment-status').attrs['aria-label'])
      .toBe('Payment status: Payment pending');
    expect(findTag(errorNodes, 'driver-history-detail-payment-received').attrs['data-disabled'])
      .toBe('false');
  });

  it('renders resolved receipt totals alongside detail payment and read-only card detail without action', async () => {
    const fixtures: RideFixture[] = [
      { id: 'r-cash-pending', payment_status: 'pending', payment_method_type: 'cash' },
      {
        id: 'r-card-failed',
        payment_status: 'failed',
        payment_method_type: 'card',
        payment_failure_reason: 'insufficient_funds',
      },
      { id: 'r-active-cash', status: 'in_progress', payment_status: 'pending', payment_method_type: 'cash' },
    ];
    mockApi.getDriverHistoryConditional.mockResolvedValue(pageResponse(fixtures));
    mockApi.getReceiptConditional.mockResolvedValue({ data: RECEIPT_PAYLOAD, notModified: false });
    renderScreen({ onOpenPaymentReceived: () => undefined });
    await flush();
    renderScreen({ onOpenPaymentReceived: () => undefined });

    const cashRow = findElement(lastElement, (props) => props.testID === 'driver-history-row-r-cash-pending');
    (cashRow?.props.onPress as () => void)();
    await flush();
    const resolvedHtml = renderScreen({ onOpenPaymentReceived: () => undefined });
    const resolvedNodes = parseDom(resolvedHtml);
    expect(resolvedHtml).toContain('$19.50');
    findTag(resolvedNodes, 'driver-history-detail-payment-method');
    findTag(resolvedNodes, 'driver-history-detail-payment-received');

    // Card failed detail: Saved payment method + public failure copy, no action.
    const cardRow = findElement(lastElement, (props) => props.testID === 'driver-history-row-r-card-failed');
    (cardRow?.props.onPress as () => void)();
    await flush();
    const cardHtml = renderScreen({ onOpenPaymentReceived: () => undefined });
    const cardNodes = parseDom(cardHtml);
    expect(findTag(cardNodes, 'driver-history-detail-payment-method').attrs['aria-label'])
      .toBe('Payment method: Saved payment method');
    expect(findTag(cardNodes, 'driver-history-detail-payment-status').attrs['aria-label'])
      .toBe('Payment status: Payment failed');
    expect(cardHtml).toContain('Insufficient funds');
    expect(cardNodes.some((node) => node.attrs['data-testid'] === 'driver-history-detail-payment-received'))
      .toBe(false);

    // Non-completed Cash detail hides payment state/action entirely.
    const activeRow = findElement(lastElement, (props) => props.testID === 'driver-history-row-r-active-cash');
    (activeRow?.props.onPress as () => void)();
    await flush();
    const activeHtml = renderScreen({ onOpenPaymentReceived: () => undefined });
    const activeNodes = parseDom(activeHtml);
    expect(activeNodes.some((node) => node.attrs['data-testid'] === 'driver-history-detail-payment-method'))
      .toBe(false);
    expect(activeNodes.some((node) => node.attrs['data-testid'] === 'driver-history-detail-payment-status'))
      .toBe(false);
    expect(activeNodes.some((node) => node.attrs['data-testid'] === 'driver-history-detail-payment-received'))
      .toBe(false);
  });
});

describe('HistoryScreen loading, error, pagination, and 200% text', () => {
  it('shows the initial error/retry state and recovers on explicit retry', async () => {
    mockApi.getDriverHistoryConditional
      .mockRejectedValueOnce(apiFailure('history unavailable'))
      .mockResolvedValueOnce(pageResponse([RIDE_FIXTURES[0] as RideFixture]));
    renderScreen();
    await flush();
    const errorHtml = renderScreen();
    expect(errorHtml).toContain('data-testid="driver-history-error"');
    expect(errorHtml).toContain('history unavailable');
    const retry = findElement(lastElement, (props) => props.testID === 'driver-history-retry');
    expect(retry).toBeDefined();
    (retry?.props.onPress as () => void)();
    await flush();
    const recovered = renderScreen();
    expect(recovered).not.toContain('data-testid="driver-history-error"');
    expect(recovered).toContain('data-testid="driver-history-row-r-cash-pending"');
  });

  it('preserves load-more pagination, append, and load-more error/retry', async () => {
    mockApi.getDriverHistoryConditional
      .mockResolvedValueOnce(pageResponse([RIDE_FIXTURES[0] as RideFixture], {
        nextCursor: 'cursor-1',
        hasMore: true,
      }))
      .mockRejectedValueOnce(apiFailure('page unavailable'))
      .mockResolvedValueOnce(pageResponse([RIDE_FIXTURES[1] as RideFixture]));
    renderScreen();
    await flush();
    const first = renderScreen();
    expect(findTag(parseDom(first), 'driver-history-load-more').attrs['data-disabled']).toBe('false');
    expect(first).not.toContain('No more trips');

    const loadMore = findElement(lastElement, (props) => props.testID === 'driver-history-load-more');
    (loadMore?.props.onPress as () => void)();
    expect(mockApi.getDriverHistoryConditional).toHaveBeenLastCalledWith({
      cursor: 'cursor-1',
      limit: HISTORY_PAGE_LIMIT,
    });
    await flush();
    const failed = renderScreen();
    expect(failed).toContain('data-testid="driver-history-load-more-error"');
    expect(failed).toContain('page unavailable');
    expect(failed).toContain('data-testid="driver-history-row-r-cash-pending"');

    const retry = findElement(lastElement, (props) => props.testID === 'driver-history-load-more-retry');
    (retry?.props.onPress as () => void)();
    await flush();
    const loaded = renderScreen();
    expect(loaded).toContain('data-testid="driver-history-row-r-cash-pending"');
    expect(loaded).toContain('data-testid="driver-history-row-r-cash-paid"');
    expect(loaded).toContain('No more trips');
    expect(loaded).not.toContain('data-testid="driver-history-load-more-error"');
  });

  it('scales text at 200% while keeping scroll/safe-area wrappers and 56px targets', async () => {
    mockApi.getDriverHistoryConditional.mockResolvedValue(pageResponse([RIDE_FIXTURES[0] as RideFixture]));
    renderScreen();
    await flush();
    const base = renderScreen();

    unmountScreen();
    mockApi.getDriverHistoryConditional.mockReset();
    resetRuntime();
    mockApi.getDriverHistoryConditional.mockResolvedValue(pageResponse([RIDE_FIXTURES[0] as RideFixture]));
    renderScreen({ textScale: 2 });
    await flush();
    const scaled = renderScreen({ textScale: 2 });
    expect(maxFontSize(scaled)).toBeGreaterThan(maxFontSize(base));
    expect(scaled).toContain('data-scroll="true"');
    expect(scaled).toContain('data-safe-area="true"');
    for (const node of parseDom(scaled).filter((candidate) => candidate.attrs['data-interactive'] === 'true')) {
      const height = Math.max(
        numericAttr(node, 'data-style-min-height'),
        numericAttr(node, 'data-style-height'),
      );
      expect(height, node.attrs['data-testid'] ?? node.attrs['aria-label']).toBeGreaterThanOrEqual(56);
    }
  });
});
