import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '@poc/core';
import { themeFor } from '@poc/ui';
import {
  CASH_EARNINGS_PAID_NOTE,
  CASH_EARNINGS_SUPPORTING_COPY,
} from '../src/core/earnings';

(globalThis as { React?: typeof React }).React = React;

const mockApi = vi.hoisted(() => ({
  getEarningsConditional: vi.fn(),
  withdrawEarnings: vi.fn(),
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
    if (props.accessibilityState?.disabled !== undefined) {
      attrs['data-disabled'] = String(Boolean(props.accessibilityState.disabled));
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

const { EarningsScreen } = await import('../src/features/earnings/EarningsScreen');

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

function maxFontSize(html: string): number {
  return Math.max(
    0,
    ...parseTags(html)
      .filter((tag) => tag.tag === 'span' && tag.attrs['data-style-font-size'] !== undefined)
      .map((tag) => numericAttr(tag, 'data-style-font-size')),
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

function renderScreen(textScale?: number): string {
  if (!runtime) throw new Error('Hook runtime not initialized');
  runtime.index = 0;
  lastElement = EarningsScreen(textScale === undefined ? {} : { textScale }) as React.ReactElement;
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

async function loadEarnings(payload: unknown): Promise<string> {
  mockApi.getEarningsConditional.mockResolvedValue({ data: payload, notModified: false });
  renderScreen();
  await flush();
  return renderScreen();
}

const FULL_EARNINGS = {
  earnings: {
    currency: 'USD',
    today_cents: 1840,
    available_cents: 4500,
    month_total_cents: 8100,
    month_trips: 3,
    completed_trips: 3,
    cash_pending_cents: 1250,
    cash_confirmed_cents: 750,
    cash_total_cents: 2000,
  },
};

beforeEach(() => {
  mockApi.getEarningsConditional.mockReset();
  mockApi.withdrawEarnings.mockReset();
  runtime = null;
  lastElement = null;
  resetRuntime();
});

afterEach(() => {
  unmountScreen();
});

describe('EarningsScreen Cash split presentation', () => {
  it('renders the Cash split with unique selectors, exact copy, and platform-only Available/Withdraw', async () => {
    const html = await loadEarnings(FULL_EARNINGS);
    const tags = parseTags(html);
    const section = findTag(tags, 'driver-earnings-cash-section');
    expect(section.attrs['aria-label']).toBe('Cash');
    expect(findTag(tags, 'driver-earnings-cash-total').attrs['aria-label']).toBe('Cash total: $20.00');
    expect(findTag(tags, 'driver-earnings-cash-pending').attrs['aria-label']).toBe('Cash pending: $12.50');
    expect(findTag(tags, 'driver-earnings-cash-confirmed').attrs['aria-label']).toBe('Cash confirmed: $7.50');
    expect(tags.filter((tag) => tag.attrs['data-testid'] === 'driver-earnings-cash')).toHaveLength(0);
    expect(html).toContain(CASH_EARNINGS_SUPPORTING_COPY);
    expect(html).toContain(CASH_EARNINGS_PAID_NOTE);
    expect(html).toContain('$20.00');
    expect(html).toContain('$12.50');
    expect(html).toContain('$7.50');

    // Existing Today/Available/This month rows remain unchanged and Available is platform-only.
    expect(findTag(tags, 'driver-earnings-today').attrs['aria-label']).toBe('Today earnings: $18.40');
    expect(findTag(tags, 'driver-earnings').attrs['aria-label']).toBe('Available earnings: $45.00');
    expect(findTag(tags, 'driver-earnings-month').attrs['aria-label'])
      .toBe('This month earnings: $81.00, 3 trips');
    expect(html).toContain('Withdraw');
  });

  it('hides the Cash section for partial, malformed, negative, inconsistent, or missing-currency data', async () => {
    const variants: unknown[] = [
      { earnings: { currency: 'USD', available_cents: 4500 } },
      { earnings: { currency: 'USD', cash_pending_cents: 1250, cash_confirmed_cents: 750 } },
      { earnings: { currency: 'USD', cash_pending_cents: 1250, cash_confirmed_cents: 750, cash_total_cents: 2001 } },
      { earnings: { currency: 'USD', cash_pending_cents: -50, cash_confirmed_cents: 750, cash_total_cents: 700 } },
      { earnings: { currency: 'USD', cash_pending_cents: 12.5, cash_confirmed_cents: 7.5, cash_total_cents: 20 } },
      { earnings: { cash_pending_cents: 1250, cash_confirmed_cents: 750, cash_total_cents: 2000 } },
    ];
    for (const payload of variants) {
      unmountScreen();
      mockApi.getEarningsConditional.mockReset();
      resetRuntime();
      const html = await loadEarnings(payload);
      expect(html).not.toContain('data-testid="driver-earnings-cash-section"');
      expect(html).not.toContain('data-testid="driver-earnings-cash-total"');
      expect(html).not.toContain(CASH_EARNINGS_SUPPORTING_COPY);
      expect(html).toContain('data-testid="driver-earnings"');
    }
  });

  it('shows the complete zero Cash split rather than synthesizing or hiding it', async () => {
    const html = await loadEarnings({
      earnings: {
        currency: 'EUR',
        available_cents: 0,
        cash_pending_cents: 0,
        cash_confirmed_cents: 0,
        cash_total_cents: 0,
      },
    });
    const tags = parseTags(html);
    findTag(tags, 'driver-earnings-cash-section');
    expect(findTag(tags, 'driver-earnings-cash-total').attrs['aria-label']).toBe('Cash total: €0.00');
    expect(findTag(tags, 'driver-earnings-cash-pending').attrs['aria-label']).toBe('Cash pending: €0.00');
    expect(findTag(tags, 'driver-earnings-cash-confirmed').attrs['aria-label']).toBe('Cash confirmed: €0.00');
    expect(html).not.toContain('Withdraw');
  });

  it('withdraws only the platform available balance, never Cash', async () => {
    await loadEarnings(FULL_EARNINGS);
    const withdraw = findElement(lastElement, (props) => props.label === 'Withdraw');
    expect(withdraw).toBeDefined();
    (withdraw?.props.onPress as (() => void))();
    const opened = renderScreen();
    expect(opened).toContain('Confirm withdrawal');
    expect(opened).toContain('Withdraw $45.00 from your available balance?');

    mockApi.withdrawEarnings.mockResolvedValue({
      earnings: {
        currency: 'USD',
        today_cents: 1840,
        available_cents: 2500,
        month_total_cents: 8100,
        month_trips: 3,
        cash_pending_cents: 1250,
        cash_confirmed_cents: 750,
        cash_total_cents: 2000,
      },
    });
    const confirm = findElement(lastElement, (props) => props.label === 'Confirm withdrawal');
    expect(confirm).toBeDefined();
    (confirm?.props.onPress as (() => void))();
    expect(mockApi.withdrawEarnings).toHaveBeenCalledTimes(1);
    const [amount, key] = mockApi.withdrawEarnings.mock.calls[0] as [number, string];
    expect(amount).toBe(4500);
    expect(key).toMatch(/^withdraw-/);
    await flush();
    const done = renderScreen();
    expect(done).toContain('Withdrawal requested');
    // Cash split refreshes from the server response and remains distinct from Available.
    expect(findTag(parseTags(done), 'driver-earnings-cash-section')).toBeDefined();
    expect(findTag(parseTags(done), 'driver-earnings').attrs['aria-label']).toBe('Available earnings: $25.00');
  });

  it('scales Cash section text at 200% while keeping scroll/safe-area wrappers', async () => {
    const base = await loadEarnings(FULL_EARNINGS);
    unmountScreen();
    mockApi.getEarningsConditional.mockReset();
    resetRuntime();
    mockApi.getEarningsConditional.mockResolvedValue({ data: FULL_EARNINGS, notModified: false });
    renderScreen();
    await flush();
    const scaled = renderScreen(2);
    expect(maxFontSize(scaled)).toBeGreaterThan(maxFontSize(base));
    expect(scaled).toContain('data-scroll="true"');
    expect(scaled).toContain('data-safe-area="true"');
    expect(scaled).toContain('data-testid="driver-earnings-cash-section"');
  });

  it('preserves the earnings load error/retry surface', async () => {
    const failure = new ApiFailure({
      status: 500,
      code: 'INTERNAL',
      message: 'failed to load earnings',
      retryable: false,
    });
    mockApi.getEarningsConditional.mockRejectedValueOnce(failure);
    renderScreen();
    await flush();
    const html = renderScreen();
    expect(html).toContain('data-testid="driver-earnings-error"');
    expect(html).toContain('Retry');
    expect(html).not.toContain('data-testid="driver-earnings-cash-section"');
  });
});
