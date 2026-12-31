import { readFileSync } from 'node:fs';
import { URL as NodeURL } from 'node:url';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import {
  RiderAppMenu,
} from '../src/features/menu/AppMenu';
import PaymentsScreen from '../src/features/payments/PaymentsScreen';
import {
  PaymentMethodsSectionView,
  type PaymentMethodsSectionViewProps,
} from '../src/features/payments/PaymentMethodsSection';
import { isRiderMenuSection } from '../src/features/ride/state';
import ProfileScreen from '../src/features/profile/ProfileScreen';
import HomeScreen from '../src/features/home/HomeScreen';
import { RequestPaymentControl } from '../src/features/home/RequestPaymentControl';
import type {
  RequestPaymentSelection,
  RiderPaymentMethodView,
} from '../src/features/payments/payments';

(globalThis as { React?: typeof React }).React = React;

const viewport = vi.hoisted(() => ({
  width: 390,
  height: 844,
  fontScale: 1,
}));

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: React.ReactNode }) =>
    React.createElement('svg', null, children);
  const shape = (name: string) => (props: Record<string, unknown>) =>
    React.createElement(name, props);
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
    if (typeof style === 'function') {
      return flattenStyle(style({ pressed: false }) as StyleValue);
    }
    if (style && typeof style === 'object') return style as Record<string, unknown>;
    return {};
  }

  function styleAttrs(style: StyleValue): Record<string, string> {
    const attrs: Record<string, string> = {};
    for (const [key, value] of Object.entries(flattenStyle(style))) {
      if (typeof value === 'number' || typeof value === 'string') {
        attrs[`data-style-${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`] =
          String(value);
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
    accessibilityState?: {
      selected?: boolean;
      disabled?: boolean;
      expanded?: boolean;
    };
    disabled?: boolean;
    editable?: boolean;
    value?: string;
    placeholder?: string;
    style?: StyleValue;
    [key: string]: unknown;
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
    if (props.accessibilityState?.disabled !== undefined) {
      attrs['data-disabled'] = String(Boolean(props.accessibilityState.disabled));
    }
    if (props.accessibilityState?.expanded !== undefined) {
      attrs['data-expanded'] = String(Boolean(props.accessibilityState.expanded));
    }
    if (props.disabled !== undefined) attrs['data-disabled'] = String(Boolean(props.disabled));
    return attrs;
  }

  const View = ({ children, ...props }: MockProps) =>
    React.createElement('div', baseAttrs(props), children);
  const Text = ({ children, ...props }: MockProps) =>
    React.createElement('span', baseAttrs(props), children);
  const Pressable = ({ children, ...props }: MockProps) =>
    React.createElement(
      'button',
      { ...baseAttrs(props), 'data-interactive': 'true', disabled: Boolean(props.disabled) },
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

vi.mock('../src/features/map/MapView', async () => {
  const React = await import('react');
  return {
    default: (props: Record<string, unknown>) => {
      const { testID } = props;
      return React.createElement('div', { 'data-testid': testID });
    },
  };
});

beforeEach(() => {
  viewport.fontScale = 1;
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
    while ((attrMatch = attrRe.exec(match[2] ?? '')) !== null) {
      attrs[attrMatch[1] ?? ''] = (attrMatch[2] ?? '')
        .replaceAll('&quot;', '"')
        .replaceAll('&amp;', '&')
        .replaceAll('&#x27;', "'");
    }
    tags.push({ attrs });
  }
  return tags;
}

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(
    <TokenProvider mode="rider" appearance="light">
      {node}
    </TokenProvider>,
  );
}

function findTag(tags: readonly ParsedTag[], testID: string): ParsedTag {
  const tag = tags.find((candidate) => candidate.attrs['data-testid'] === testID);
  expect(tag, `missing testID ${testID}`).toBeDefined();
  return tag as ParsedTag;
}

function hasTestID(html: string, testID: string): boolean {
  return parseTags(html).some((tag) => tag.attrs['data-testid'] === testID);
}

function methodView(id: string, isDefault: boolean): RiderPaymentMethodView {
  return {
    id,
    methodType: 'card',
    brand: 'visa',
    last4: '4242',
    expMonth: 12,
    expYear: 2030,
    createdAt: '2026-12-28T00:00:00Z',
    isDefault,
  };
}

const SECTION_VALUE_PROPS: PaymentMethodsSectionViewProps = {
  methods: [methodView('pm1', true), methodView('pm2', false)],
  loading: false,
  loadError: undefined,
  actionError: undefined,
  defaultStatus: undefined,
  pendingAction: undefined,
  methodType: 'card',
  brand: '',
  last4: '',
  expMonth: '',
  expYear: '',
  onRetryLoad: () => undefined,
  onRetryAction: undefined,
  onSwitchType: () => undefined,
  onBrandChange: () => undefined,
  onLast4Change: () => undefined,
  onExpMonthChange: () => undefined,
  onExpYearChange: () => undefined,
  onAdd: () => undefined,
  onRemove: () => undefined,
  onSetDefault: () => undefined,
};

function renderSection(overrides: Partial<PaymentMethodsSectionViewProps> = {}): string {
  return render(<PaymentMethodsSectionView {...SECTION_VALUE_PROPS} {...overrides} />);
}

interface RenderHomeOptions {
  readonly selection?: RequestPaymentSelection;
  readonly methods?: readonly RiderPaymentMethodView[];
  readonly loading?: boolean;
  readonly error?: string | undefined;
  readonly ready?: boolean;
}

function renderHome(options: RenderHomeOptions = {}): string {
  return render(
    <HomeScreen
      pickup={{ lat: 40.71, lng: -74 }}
      dropoff={{ lat: 40.75, lng: -73.98 }}
      routeState={{ status: 'ready', coordinates: [] }}
      estimates={options.ready
        ? [{ vehicle_type: 'sedan', total: 7.5, currency: 'USD' }]
        : []}
      currency="USD"
      etaSeconds={undefined}
      selectedTier={options.ready ? 'sedan' : undefined}
      loading={false}
      quoteError={undefined}
      requestBusy={false}
      onPickupPress={() => undefined}
      onDropoffPress={() => undefined}
      onSelectTier={() => undefined}
      onRetryQuote={() => undefined}
      onReview={() => undefined}
      paymentMethods={options.methods ?? [methodView('pm1', true), methodView('pm2', false)]}
      paymentMethodsLoading={options.loading ?? false}
      paymentMethodsError={options.error}
      paymentSelection={options.selection ?? { kind: 'auto' }}
      onSelectPayment={() => undefined}
      onRetryPaymentMethods={() => undefined}
    />,
  );
}

describe('rider Payments menu and screen composition', () => {
  it('adds the Payments menu item with ordering, description and active state', () => {
    const html = render(
      <RiderAppMenu
        open
        stage="home"
        section="payments"
        appearancePreference="system"
        onClose={() => undefined}
        onHome={() => undefined}
        onNavigate={() => undefined}
        onAppearanceChange={() => undefined}
        onSignOut={() => undefined}
      />,
    );
    const tags = parseTags(html);
    const item = findTag(tags, 'rider-menu-item-payments');
    expect(item.attrs['aria-label']).toBe('Payment methods');
    expect(item.attrs['data-selected']).toBe('true');
    expect(item.attrs['data-disabled']).toBe('false');
    expect(html).toContain('Saved methods and default');
    const historyIndex = html.indexOf('data-testid="rider-menu-item-history"');
    const profileIndex = html.indexOf('data-testid="rider-menu-item-profile"');
    const paymentsIndex = html.indexOf('data-testid="rider-menu-item-payments"');
    const safetyIndex = html.indexOf('data-testid="rider-menu-item-safety"');
    expect(historyIndex).toBeGreaterThan(-1);
    expect(profileIndex).toBeGreaterThan(historyIndex);
    expect(paymentsIndex).toBeGreaterThan(profileIndex);
    expect(safetyIndex).toBeGreaterThan(paymentsIndex);
  });

  it('treats payments as a first-class rider menu section/stage', () => {
    expect(isRiderMenuSection('payments')).toBe(true);
    expect(isRiderMenuSection('profile')).toBe(true);
    expect(isRiderMenuSection('history')).toBe(true);
    expect(isRiderMenuSection('safety')).toBe(true);
    expect(isRiderMenuSection('feedback')).toBe(true);
    expect(isRiderMenuSection('home')).toBe(false);
    expect(isRiderMenuSection('trip')).toBe(false);
  });

  it('renders the dedicated Payments screen root inside the safe frame with an initial loading state', () => {
    const html = render(<PaymentsScreen />);
    expect(hasTestID(html, 'rider-payments')).toBe(true);
    expect(hasTestID(html, 'rider-payment-methods')).toBe(true);
    expect(html).toContain('data-safe-area="true"');
    expect(html).toContain('data-keyboard-avoiding="true"');
    expect(html).toContain('Payment methods');
    expect(html).toContain('PAYMENTS');
    expect(html).toContain('Loading payment methods…');
    expect(hasTestID(html, 'rider-payment-method-add')).toBe(false);
  });

  it('removes payment management from Profile', () => {
    const html = render(<ProfileScreen />);
    expect(hasTestID(html, 'rider-profile')).toBe(true);
    expect(hasTestID(html, 'rider-payments')).toBe(false);
    expect(hasTestID(html, 'rider-payment-methods')).toBe(false);
    expect(hasTestID(html, 'rider-payment-method-add')).toBe(false);
    expect(html).not.toContain('Add payment method');
  });

  it('wires the history payment-methods callback into the payments menu section', () => {
    const appSource = readFileSync(new NodeURL('../App.tsx', import.meta.url), 'utf8');
    expect(appSource).toContain(
      "onOpenPaymentMethods={() => dispatch({ type: 'setMenuSection', section: 'payments' })}",
    );
    expect(appSource).toContain("{menuSection === 'payments' ? <PaymentsScreen /> : null}");
  });
});

describe('PaymentMethodsSectionView states and default marker', () => {
  it('marks only API is_default=true rows and disables repeating the current default', () => {
    const html = renderSection({
      defaultStatus: 'Visa ending in 4242 is now your default payment method.',
    });
    const tags = parseTags(html);
    for (const testID of [
      'rider-payment-methods',
      'rider-payment-method-pm1',
      'rider-payment-method-pm2',
      'rider-payment-method-default-pm1',
      'rider-payment-method-default-pm2',
      'rider-payment-method-default-badge-pm1',
      'rider-payment-method-remove',
      'rider-payment-method-add',
    ]) {
      findTag(tags, testID);
    }
    expect(hasTestID(html, 'rider-payment-method-default-badge-pm2')).toBe(false);
    expect(findTag(tags, 'rider-payment-method-default-pm1').attrs['data-disabled']).toBe('true');
    expect(findTag(tags, 'rider-payment-method-default-pm2').attrs['data-disabled']).toBe('false');
    expect(findTag(tags, 'rider-payment-method-default-pm1').attrs['aria-label'])
      .toBe('Default payment method: Visa ending in 4242');
    expect(findTag(tags, 'rider-payment-method-default-pm2').attrs['aria-label'])
      .toBe('Set Visa ending in 4242 as default');
    const status = findTag(tags, 'rider-payment-default-status');
    expect(status.attrs['aria-live']).toBe('polite');
    expect(html).toContain('is now your default payment method.');
  });

  it('never invents a default when no row is marked', () => {
    const html = renderSection({
      methods: [methodView('pm1', false), methodView('pm2', false)],
    });
    const tags = parseTags(html);
    expect(hasTestID(html, 'rider-payment-method-default-badge-pm1')).toBe(false);
    expect(hasTestID(html, 'rider-payment-method-default-badge-pm2')).toBe(false);
    expect(findTag(tags, 'rider-payment-method-default-pm1').attrs['data-disabled']).toBe('false');
    expect(findTag(tags, 'rider-payment-method-default-pm2').attrs['data-disabled']).toBe('false');
    expect(html).not.toContain('Default');
  });

  it('renders loading, empty, load-error/retry and action-error/retry states', () => {
    const loading = renderSection({ loading: true, methods: [] });
    expect(loading).toContain('Loading payment methods…');
    expect(hasTestID(loading, 'rider-payment-method-pm1')).toBe(false);
    expect(hasTestID(loading, 'rider-payment-method-add')).toBe(false);

    const empty = renderSection({ methods: [] });
    expect(empty).toContain('No payment methods saved.');
    expect(hasTestID(empty, 'rider-payment-method-add')).toBe(true);

    const loadError = renderSection({
      methods: [],
      loadError: 'Payment methods could not be loaded.',
    });
    const loadTags = parseTags(loadError);
    expect(findTag(loadTags, 'rider-payment-error').attrs['data-testid']).toBe('rider-payment-error');
    expect(loadError).toContain('Payment methods could not be loaded.');
    expect(loadTags.some((tag) => tag.attrs['aria-label'] === 'Retry')).toBe(true);
    expect(hasTestID(loadError, 'rider-payment-method-add')).toBe(false);

    const actionError = renderSection({
      actionError: 'Payment default failed.',
      onRetryAction: () => undefined,
    });
    expect(actionError).toContain('Payment default failed.');
    expect(parseTags(actionError).some((tag) => tag.attrs['aria-label'] === 'Retry')).toBe(true);
    expect(hasTestID(actionError, 'rider-payment-method-pm1')).toBe(true);

    const inUse = renderSection({
      actionError: 'That payment method is in use by an active ride.',
    });
    expect(inUse).toContain('That payment method is in use by an active ride.');
    expect(hasTestID(inUse, 'rider-payment-method-pm1')).toBe(true);
  });

  it('disables every action while a default change is single-flight busy', () => {
    const html = renderSection({ pendingAction: { kind: 'default', id: 'pm2' } });
    const tags = parseTags(html);
    expect(findTag(tags, 'rider-payment-method-default-pm2').attrs['data-disabled']).toBe('true');
    expect(findTag(tags, 'rider-payment-method-default-pm1').attrs['data-disabled']).toBe('true');
    expect(findTag(tags, 'rider-payment-method-remove').attrs['data-disabled']).toBe('true');
    expect(findTag(tags, 'rider-payment-method-add').attrs['data-disabled']).toBe('true');
    expect(html).toContain('Setting default…');
  });

  it('stacks payment rows and scales text at 200%', () => {
    viewport.fontScale = 2;
    const html = renderSection();
    const tags = parseTags(html);
    const row = findTag(tags, 'rider-payment-method-pm1');
    expect(row.attrs['data-style-flex-direction']).toBe('column');
    const brand = findTag(tags, 'rider-payment-method-brand');
    expect(Number(brand.attrs['data-style-font-size'])).toBe(32);
    expect(html).toMatch(/data-testid="rider-payment-method-add"[^>]*/);
    const addOpenTag = /<[^>]*data-testid="rider-payment-method-add"[^>]*>/.exec(html)?.[0] ?? '';
    expect(addOpenTag).toContain('data-style-min-height="48"');
  });
});

describe('request payment picker collapsed summary, menu and state matrix', () => {
  it('shows only the resolved default saved method with its Default marker when collapsed', () => {
    const html = renderHome({ selection: { kind: 'method', id: 'pm1' } });
    const tags = parseTags(html);
    const selected = findTag(tags, 'rider-request-payment-selected');
    expect(selected.attrs['aria-label']).toBe('Visa ending in 4242, Default');
    expect(selected.attrs.role).toBe('button');
    expect(selected.attrs['data-expanded']).toBe('false');
    expect(selected.attrs['data-disabled']).toBe('false');
    expect(html).toContain('Default');
    expect(hasTestID(html, 'rider-request-payment-menu')).toBe(false);
    expect(hasTestID(html, 'rider-request-payment-none')).toBe(false);
    expect(hasTestID(html, 'rider-request-payment-option-pm1')).toBe(false);
    expect(hasTestID(html, 'rider-request-payment-backdrop')).toBe(false);
  });

  it('resolves auto to Cash when no saved default exists and keeps an explicit Cash override', () => {
    const noDefault = renderHome({
      methods: [methodView('pm1', false), methodView('pm2', false)],
    });
    const cashSelected = findTag(parseTags(noDefault), 'rider-request-payment-selected');
    expect(cashSelected.attrs['aria-label']).toBe('Cash, Default');
    expect(noDefault).toContain('Cash');
    expect(hasTestID(noDefault, 'rider-request-payment-option-cash')).toBe(false);

    const override = renderHome({ selection: { kind: 'cash' } });
    const overrideSelected = findTag(parseTags(override), 'rider-request-payment-selected');
    expect(overrideSelected.attrs['aria-label']).toBe('Cash');

    const explicitNonDefault = renderHome({ selection: { kind: 'method', id: 'pm2' } });
    const nonDefaultSelected = findTag(
      parseTags(explicitNonDefault),
      'rider-request-payment-selected',
    );
    expect(nonDefaultSelected.attrs['aria-label']).toBe('Visa ending in 4242');
  });

  it('opens the controlled menu with Cash first, supporting copy and server Default marker only', () => {
    const html = render(
      <RequestPaymentControl
        selection={{ kind: 'auto' }}
        methods={[methodView('pm1', true), methodView('pm2', false)]}
        loading={false}
        onSelect={() => undefined}
        onRetry={() => undefined}
        initialOpen
      />,
    );
    const tags = parseTags(html);
    const selected = findTag(tags, 'rider-request-payment-selected');
    expect(selected.attrs['data-expanded']).toBe('true');
    expect(selected.attrs['aria-label']).toBe('Visa ending in 4242, Default');
    expect(hasTestID(html, 'rider-request-payment-menu')).toBe(true);
    const backdrop = findTag(tags, 'rider-request-payment-backdrop');
    expect(backdrop.attrs['aria-label']).toBe('Close payment method menu');
    expect(backdrop.attrs.role).toBe('button');
    expect(backdrop.attrs['data-style-position']).toBe('absolute');
    expect(findTag(tags, 'rider-request-payment').attrs['data-style-z-index']).toBe('2');
    const cash = findTag(tags, 'rider-request-payment-option-cash');
    const defaultOption = findTag(tags, 'rider-request-payment-option-pm1');
    const otherOption = findTag(tags, 'rider-request-payment-option-pm2');
    expect(cash.attrs['aria-label']).toBe('Cash');
    expect(cash.attrs['data-selected']).toBe('false');
    expect(defaultOption.attrs['aria-label']).toBe('Visa ending in 4242, Default');
    expect(defaultOption.attrs['data-selected']).toBe('true');
    expect(otherOption.attrs['data-selected']).toBe('false');
    expect(html).toContain(
      'Pay the driver directly. The app only records that payment was received.',
    );
    expect(html).not.toContain('No payment method');
    expect(html.indexOf('rider-request-payment-option-cash'))
      .toBeLessThan(html.indexOf('rider-request-payment-option-pm1'));
    expect(html.indexOf('rider-request-payment-option-pm1'))
      .toBeLessThan(html.indexOf('rider-request-payment-option-pm2'));
  });

  it('shows loading/error inline and blocks the collapsed control and request submit', () => {
    const loading = renderHome({ loading: true, ready: true });
    const loadingSelected = findTag(parseTags(loading), 'rider-request-payment-selected');
    expect(loadingSelected.attrs['data-disabled']).toBe('true');
    expect(loadingSelected.attrs['data-expanded']).toBe('false');
    expect(loadingSelected.attrs['aria-label']).toBe('Payment method, loading');
    expect(loading).toContain('Loading payment methods…');
    expect(hasTestID(loading, 'rider-request-payment-menu')).toBe(false);
    expect(findTag(parseTags(loading), 'rider-request').attrs['data-disabled']).toBe('true');

    const failed = renderHome({ error: 'Payment methods unavailable.', ready: true });
    const failedSelected = findTag(parseTags(failed), 'rider-request-payment-selected');
    expect(failedSelected.attrs['data-disabled']).toBe('true');
    expect(failedSelected.attrs['aria-label']).toBe('Payment method unavailable');
    expect(hasTestID(failed, 'rider-request-payment-error')).toBe(true);
    expect(failed).toContain('Payment methods unavailable.');
    expect(failed).toContain('Retry');
    expect(hasTestID(failed, 'rider-request-payment-menu')).toBe(false);
    expect(findTag(parseTags(failed), 'rider-request').attrs['data-disabled']).toBe('true');

    const ready = renderHome({ ready: true });
    expect(findTag(parseTags(ready), 'rider-request').attrs['data-disabled']).toBe('false');
  });

  it('scales the payment control at 200% text', () => {
    viewport.fontScale = 2;
    const html = render(
      <RequestPaymentControl
        selection={{ kind: 'auto' }}
        methods={[methodView('pm1', true), methodView('pm2', false)]}
        loading={false}
        onSelect={() => undefined}
        onRetry={() => undefined}
        initialOpen
      />,
    );
    const tags = parseTags(html);
    const selected = findTag(tags, 'rider-request-payment-selected');
    expect(selected.attrs['data-style-min-height']).toBe('48');
    const cashOption = findTag(tags, 'rider-request-payment-option-cash');
    expect(cashOption.attrs['data-style-min-height']).toBe('48');
    expect(html).toContain('data-style-font-size="32"');
    const menu = findTag(tags, 'rider-request-payment-menu');
    expect(Number(menu.attrs['data-style-max-height'])).toBeGreaterThan(0);
    expect(menu.attrs['data-scroll']).toBe('true');
  });
});
