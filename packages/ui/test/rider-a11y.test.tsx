import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ComponentType, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '../src/theme/TokenProvider';
import { AppearanceControl } from '../src/components/AppearanceControl';
import { BackButton } from '../src/components/BackButton';
import { Button } from '../src/components/Button';
import { ErrorRow } from '../src/components/ErrorRow';
import { LocatorControl, type LocatorControlCopy } from '../src/components/LocatorControl';
import { PlaceResultRow } from '../src/components/PlaceResultRow';
import { RatingSheet } from '../src/components/RatingSheet';
import { SidebarMenu } from '../src/components/SidebarMenu';
import { StatusChip } from '../src/components/StatusChip';
import { TextField } from '../src/components/TextField';
import { TierRow } from '../src/components/TierRow';
import { Toast } from '../src/components/Toast';
import { StoryLiveStatus, storyTripStatusCopy } from '../src/components/RiderCompositionFixtures';
import authMeta, {
  Login,
  LoginError,
  TextScale200 as AuthTextScale200,
} from '../src/components/RiderAuthStates.stories';
import homeMeta, {
  EtaUnavailable,
  Estimated,
  NearbyError,
  NearbyRefreshing,
  PaymentCashDefault,
  PaymentError,
  PaymentLoading,
  PaymentMenuOpen,
  PaymentSavedDefault,
  Ready,
  RouteFailed,
  TextScale200 as HomeTextScale200,
} from '../src/components/RiderHomeStates.stories';
import itineraryEditorMeta, {
  DestinationMissing as ItineraryDestinationMissing,
  DestinationPicked as ItineraryDestinationPicked,
  EditorAtCap as ItineraryEditorAtCap,
  EditorEmptyStops as ItineraryEditorEmptyStops,
  EditorWithStops as ItineraryEditorWithStops,
  TextScale200 as ItineraryTextScale200,
} from '../src/components/RiderItineraryEditorStates.stories';
import searchMeta, {
  Detail,
  DetailEmpty,
  DetailError,
  Results,
  TextScale200 as SearchTextScale200,
} from '../src/components/RiderPlaceSearchStates.stories';
import tripMeta, {
  Accepted,
  Arrived,
  CashPending as TripCashPending,
  InProgress,
  Matching,
  RouteFailed as TripRouteFailed,
  TextScale200 as TripTextScale200,
} from '../src/components/RiderActiveTripStates.stories';
import receiptMeta, {
  CashPending as ReceiptCashPending,
  CashReceived as ReceiptCashReceived,
  PaymentRefunded,
  RatingOpen,
  Receipt,
  ReceiptError,
  TextScale200 as ReceiptTextScale200,
  TipError,
} from '../src/components/RiderReceiptStates.stories';
import accountMeta, {
  PaymentMethods,
  PaymentMethodsEmpty,
  PaymentMethodsError,
  PaymentMethodsLoadError,
  PaymentMethodsLoading,
  Preferences,
  PreferencesError,
  Profile,
  TextScale200 as AccountTextScale200,
  TextScale200Payments,
  TextScale200Preferences,
} from '../src/components/RiderAccountStates.stories';
import cancellationMeta, {
  Chargeable as CancellationChargeable,
  DriverFaultDisclosure as CancellationDriverFault,
  Free as CancellationFree,
  Loading as CancellationLoading,
  PreviewError as CancellationPreviewError,
  SubmitError as CancellationSubmitError,
  TextScale200 as CancellationTextScale200,
} from '../src/components/CancellationSheet.stories';
import riderCancellationMeta, {
  HistoryCancelled as RiderCancellationHistory,
  ReceiptFailed as RiderCancellationReceiptFailed,
  ReceiptPaid as RiderCancellationReceiptPaid,
  ReceiptPending as RiderCancellationReceiptPending,
  Success as RiderCancellationSuccess,
  TextScale200 as RiderCancellationTextScale200,
} from '../src/components/RiderCancellationStates.stories';
import rideConfirmMeta, {
  Busy as RideConfirmBusy,
  CashPayment as RideConfirmCashPayment,
  Error as RideConfirmError,
  Loading as RideConfirmLoading,
  Stale as RideConfirmStale,
  TextScale200 as RideConfirmTextScale200,
  UnknownPrice as RideConfirmUnknownPrice,
  WithStops as RideConfirmWithStops,
  WithoutStops as RideConfirmWithoutStops,
} from '../src/components/RideConfirmSheet.stories';
import riderRequestConfirmMeta, {
  CashPayment as RiderRequestConfirmCashPayment,
  Stale as RiderRequestConfirmStale,
  WithStops as RiderRequestConfirmWithStops,
} from '../src/components/RiderRequestConfirmStates.stories';

vi.mock('../src/icons/Icon', async () => {
  const React = await import('react');
  return {
    ICON_NAMES: [
      'alert-circle',
      'arrow-left',
      'car',
      'card',
      'check',
      'circle-dot',
      'clock',
      'home',
      'info',
      'log-out',
      'map-pin',
      'menu',
      'message-square',
      'monitor',
      'moon',
      'refresh',
      'route',
      'search',
      'shield',
      'star',
      'sun',
      'user',
      'x',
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
      expanded?: boolean;
    };
    accessibilityValue?: { text?: string };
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
    if (props.accessibilityValue?.text !== undefined) {
      attrs['aria-valuetext'] = props.accessibilityValue.text;
    }
    if (state?.selected !== undefined) attrs['data-selected'] = String(Boolean(state.selected));
    if (state?.disabled !== undefined) attrs['data-disabled'] = String(Boolean(state.disabled));
    if (state?.busy !== undefined) attrs['data-busy'] = String(Boolean(state.busy));
    if (state?.expanded !== undefined) attrs['data-expanded'] = String(Boolean(state.expanded));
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

function renderNode(node: ReactNode, appearance: 'light' | 'dark' = 'light'): string {
  return renderToStaticMarkup(
    <TokenProvider mode="rider" appearance={appearance}>
      {node}
    </TokenProvider>,
  );
}

interface StoryMetaShape {
  readonly component?: ComponentType<Record<string, unknown>>;
}

function renderStory(
  meta: unknown,
  story: { readonly args?: Record<string, unknown> },
  appearance: 'light' | 'dark' = 'light',
): string {
  const Component = (meta as StoryMetaShape).component;
  expect(Component).toBeDefined();
  if (!Component) throw new Error('Story meta component missing');
  return renderNode(<Component {...(story.args ?? {})} />, appearance);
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

function isFullScreenScrim(tag: ParsedTag): boolean {
  const attrs = tag.attrs;
  return attrs['data-style-position'] === 'absolute'
    && attrs['data-style-top'] === '0'
    && attrs['data-style-bottom'] === '0'
    && attrs['data-style-left'] === '0'
    && attrs['data-style-right'] === '0'
    && numericAttr(tag, 'data-style-width') === 0
    && numericAttr(tag, 'data-style-height') === 0;
}

function interactiveTags(html: string): ParsedTag[] {
  return parseTags(html)
    .filter((tag) => tag.attrs['data-interactive'] === 'true')
    .filter((tag) => !isFullScreenScrim(tag));
}

function assertTouchTargets(html: string): void {
  const targets = interactiveTags(html);
  expect(targets.length).toBeGreaterThan(0);
  for (const target of targets) {
    expect(
      minDimension(target, 'height'),
      `${target.tag} ${target.attrs['data-testid'] ?? target.attrs['aria-label'] ?? '(unnamed)'} height`,
    ).toBeGreaterThanOrEqual(48);
  }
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

function elementMarkupByTestID(html: string, testID: string, tagName = 'button'): string {
  const match = new RegExp(
    `<${tagName}[^>]*data-testid="${testID}"[^>]*>(.*?)</${tagName}>`,
    's',
  ).exec(html);
  expect(match?.[1], `missing inner markup for ${testID}`).toBeDefined();
  return match?.[1] ?? '';
}

const LOCATOR_COPY: LocatorControlCopy = {
  label: 'Center on current location',
  hint: 'Centers the map on your current location.',
  icon: 'map-pin',
  selected: false,
  busy: false,
  unavailable: false,
};

describe('shared rider primitives meet 48px touch and semantic contracts', () => {
  it('keeps every interactive shared primitive at least 48px tall in light and dark', () => {
    const scenes: Array<[string, ReactNode]> = [
      ['button primary', <Button label="Confirm ride" />],
      ['button compact secondary', <Button label="Retry" variant="secondary" density="compact" />],
      ['button quiet', <Button label="Cancel ride" variant="quiet" />],
      ['icon button', <Button label="Add" icon="check" density="compact" />],
      ['back button', <BackButton label="Back" />],
      ['locator control', <LocatorControl testID="rider-map-locator" copy={LOCATOR_COPY} onPress={() => undefined} />],
      ['text field', <TextField label="Email" value="" testID="rider-login-email" />],
      ['place result row', <PlaceResultRow name="Escazú" address="San José" onPress={() => undefined} />],
      ['tier row', <TierRow label="Standard" total="₡ 4,250" onPress={() => undefined} />],
      ['appearance control', <AppearanceControl value="system" onChange={() => undefined} />],
      ['error retry', <ErrorRow message="Route unavailable." onRetry={() => undefined} />],
      ['rating sheet', <RatingSheet title="Rate your driver" testIDPrefix="rider-rating" onSubmit={() => true} />],
      ['sidebar menu', <SidebarMenu open items={[
        { id: 'home', label: 'Request a ride', state: 'available', onPress: () => undefined },
        { id: 'history', label: 'Ride history', state: 'planned' },
      ]} onClose={() => undefined} testID="rider-menu" />],
    ];

    for (const appearance of ['light', 'dark'] as const) {
      for (const [label, scene] of scenes) {
        let html: string;
        try {
          html = renderNode(scene, appearance);
        } catch (error) {
          throw new Error(`${label} failed to render in ${appearance}: ${String(error)}`);
        }
        assertTouchTargets(html);
      }
    }

    const iconOnlyScenes: ReactNode[] = [
      <BackButton label="Back" />,
      <LocatorControl testID="rider-map-locator" copy={LOCATOR_COPY} onPress={() => undefined} />,
      <SidebarMenu open items={[]} onClose={() => undefined} testID="rider-menu" />,
      <AppearanceControl value="system" onChange={() => undefined} />,
    ];
    const iconLabels = new Set(['Back', 'Center on current location', 'Close', 'Close menu', 'System', 'Light', 'Dark']);
    const iconTargets = iconOnlyScenes
      .flatMap((scene) => interactiveTags(renderNode(scene)))
      .filter((tag) => iconLabels.has(tag.attrs['aria-label'] ?? ''));
    expect(iconTargets.length).toBeGreaterThan(0);
    for (const target of iconTargets) {
      expect(minDimension(target, 'width')).toBeGreaterThanOrEqual(48);
      expect(minDimension(target, 'height')).toBeGreaterThanOrEqual(48);
    }
  });

  it('preserves semantic labels, roles, state and live regions on controls', () => {
    const button = findTag(
      parseTags(renderNode(<Button label="Confirm ride" testID="rider-request" />)),
      'rider-request',
    );
    expect(button.attrs.role).toBe('button');
    expect(button.attrs['aria-label']).toBe('Confirm ride');

    const back = findTag(
      parseTags(renderNode(<BackButton label="Back to map" testID="rider-place-back" />)),
      'rider-place-back',
    );
    expect(back.attrs.role).toBe('button');
    expect(back.attrs['aria-label']).toBe('Back to map');

    const field = findTag(
      parseTags(renderNode(<TextField label="Email" value="" testID="rider-login-email" />)),
      'rider-login-email',
    );
    expect(field.tag).toBe('input');
    expect(field.attrs['aria-label']).toBe('Email');

    const placeTags = parseTags(
      renderNode(<PlaceResultRow testID="rider-place-result-1" name="Escazú" address="San José" onPress={() => undefined} />),
    );
    const place = findTag(placeTags, 'rider-place-result-1');
    expect(place.attrs.role).toBe('button');
    expect(place.attrs['aria-label']).toBe('Escazú, San José');

    const tier = findTag(
      parseTags(renderNode(<TierRow testID="rider-tier-standard" label="Standard" total="₡ 4,250" selected onPress={() => undefined} />)),
      'rider-tier-standard',
    );
    expect(tier.attrs.role).toBe('button');
    expect(tier.attrs['aria-label']).toBe('Standard: ₡ 4,250');
    expect(tier.attrs['data-selected']).toBe('true');

    const chip = findTag(
      parseTags(renderNode(<StatusChip testID="rider-eta-unavailable" label="ETA unavailable" />)),
      'rider-eta-unavailable',
    );
    expect(chip.attrs['aria-live']).toBe('polite');

    const toastTags = parseTags(
      renderNode(<Toast testID="rider-login-error" message="Incorrect email or password." tone="error" durationMs={0} />),
    );
    const toast = findTag(toastTags, 'rider-login-error');
    expect(toast.attrs.role).toBe('alert');
    expect(toast.attrs['aria-live']).toBe('assertive');

    const errorTags = parseTags(
      renderNode(<ErrorRow message="Route unavailable." onRetry={() => undefined} />),
    );
    const retry = errorTags.find((tag) => tag.attrs.role === 'button');
    expect(retry?.attrs['aria-label']).toBe('Retry');

    const menuTags = parseTags(
      renderNode(
        <SidebarMenu
          open
          items={[
            { id: 'home', label: 'Request a ride', state: 'available', onPress: () => undefined },
            { id: 'history', label: 'Ride history', state: 'planned' },
          ]}
          onClose={() => undefined}
          testID="rider-menu"
          closeTestID="rider-menu-close"
        />,
      ),
    );
    const close = findTag(menuTags, 'rider-menu-close');
    expect(close.attrs['aria-label']).toBe('Close');
    const homeItem = findTag(menuTags, 'rider-menu-item-home');
    expect(homeItem.attrs.role).toBe('button');
    expect(homeItem.attrs['aria-label']).toBe('Request a ride');
    const plannedItem = findTag(menuTags, 'rider-menu-item-history');
    expect(plannedItem.attrs['data-disabled']).toBe('true');
    const scrim = menuTags.find((tag) => tag.attrs['aria-label'] === 'Close menu');
    expect(scrim?.attrs.role).toBe('button');
  });

  it('keeps RatingSheet labels, disabled submit, error slot and submitted live region', () => {
    const idle = renderNode(
      <RatingSheet title="Rate your driver" testIDPrefix="rider-rating" onSubmit={() => true} />,
    );
    const idleTags = parseTags(idle);
    for (const score of [1, 2, 3, 4, 5]) {
      const button = findTag(idleTags, `rider-rating-score-${String(score)}`);
      expect(button.attrs['aria-label']).toBe(`${String(score)} of 5 stars`);
    }
    expect(findTag(idleTags, 'rider-rating-submit').attrs['data-disabled']).toBe('true');
    expect(findTag(idleTags, 'rider-rating-comment').attrs['aria-label']).toBe('Optional comment');

    const errorTags = parseTags(
      renderNode(
        <RatingSheet
          title="Rate your driver"
          testIDPrefix="rider-rating"
          error="Rating could not be submitted. Please try again."
          onSubmit={() => false}
        />,
      ),
    );
    expect(findTag(errorTags, 'rider-rating-error').attrs['aria-label']).toBeUndefined();
    expect(errorTags.some((tag) => tag.attrs['data-testid'] === 'rider-rating-error')).toBe(true);
    expect(findTag(errorTags, 'rider-rating-submit').attrs['data-disabled']).toBe('true');

    const submittedTags = parseTags(
      renderNode(
        <RatingSheet
          title="Rate your driver"
          testIDPrefix="rider-rating"
          submitted
          onSubmit={() => true}
        />,
      ),
    );
    const submitted = findTag(submittedTags, 'rider-rating-submitted');
    expect(submitted.attrs['aria-live']).toBe('polite');
    expect(submittedTags.some((tag) => tag.attrs['data-testid'] === 'rider-rating-submit')).toBe(false);
  });
});

const ALL_COMPOSED_STORIES: ReadonlyArray<{ readonly id: string; readonly meta: unknown; readonly story: { readonly args?: Record<string, unknown> } }> = [
  { id: 'auth/login', meta: authMeta, story: Login },
  { id: 'auth/login-error', meta: authMeta, story: LoginError },
  { id: 'auth/text-scale-200', meta: authMeta, story: AuthTextScale200 },
  { id: 'home/ready', meta: homeMeta, story: Ready },
  { id: 'home/estimated', meta: homeMeta, story: Estimated },
  { id: 'home/route-failed', meta: homeMeta, story: RouteFailed },
  { id: 'home/eta-unavailable', meta: homeMeta, story: EtaUnavailable },
  { id: 'home/nearby-refreshing', meta: homeMeta, story: NearbyRefreshing },
  { id: 'home/nearby-error', meta: homeMeta, story: NearbyError },
  { id: 'home/payment-cash', meta: homeMeta, story: PaymentCashDefault },
  { id: 'home/payment-saved', meta: homeMeta, story: PaymentSavedDefault },
  { id: 'home/payment-menu-open', meta: homeMeta, story: PaymentMenuOpen },
  { id: 'home/payment-loading', meta: homeMeta, story: PaymentLoading },
  { id: 'home/payment-error', meta: homeMeta, story: PaymentError },
  { id: 'home/text-scale-200', meta: homeMeta, story: HomeTextScale200 },
  { id: 'itinerary/destination-missing', meta: itineraryEditorMeta, story: ItineraryDestinationMissing },
  { id: 'itinerary/destination-picked', meta: itineraryEditorMeta, story: ItineraryDestinationPicked },
  { id: 'itinerary/editor-with-stops', meta: itineraryEditorMeta, story: ItineraryEditorWithStops },
  { id: 'itinerary/editor-empty-stops', meta: itineraryEditorMeta, story: ItineraryEditorEmptyStops },
  { id: 'itinerary/editor-at-cap', meta: itineraryEditorMeta, story: ItineraryEditorAtCap },
  { id: 'itinerary/text-scale-200', meta: itineraryEditorMeta, story: ItineraryTextScale200 },
  { id: 'search/results', meta: searchMeta, story: Results },
  { id: 'search/detail', meta: searchMeta, story: Detail },
  { id: 'search/detail-empty', meta: searchMeta, story: DetailEmpty },
  { id: 'search/detail-error', meta: searchMeta, story: DetailError },
  { id: 'search/text-scale-200', meta: searchMeta, story: SearchTextScale200 },
  { id: 'trip/matching', meta: tripMeta, story: Matching },
  { id: 'trip/accepted', meta: tripMeta, story: Accepted },
  { id: 'trip/arrived', meta: tripMeta, story: Arrived },
  { id: 'trip/cash-pending', meta: tripMeta, story: TripCashPending },
  { id: 'trip/in-progress', meta: tripMeta, story: InProgress },
  { id: 'trip/route-failed', meta: tripMeta, story: TripRouteFailed },
  { id: 'trip/text-scale-200', meta: tripMeta, story: TripTextScale200 },
  { id: 'receipt/receipt', meta: receiptMeta, story: Receipt },
  { id: 'receipt/error', meta: receiptMeta, story: ReceiptError },
  { id: 'receipt/rating-open', meta: receiptMeta, story: RatingOpen },
  { id: 'receipt/tip-error', meta: receiptMeta, story: TipError },
  { id: 'receipt/payment-refunded', meta: receiptMeta, story: PaymentRefunded },
  { id: 'receipt/cash-pending', meta: receiptMeta, story: ReceiptCashPending },
  { id: 'receipt/cash-received', meta: receiptMeta, story: ReceiptCashReceived },
  { id: 'receipt/text-scale-200', meta: receiptMeta, story: ReceiptTextScale200 },
  { id: 'account/profile', meta: accountMeta, story: Profile },
  { id: 'account/preferences', meta: accountMeta, story: Preferences },
  { id: 'account/preferences-error', meta: accountMeta, story: PreferencesError },
  { id: 'account/payment-methods', meta: accountMeta, story: PaymentMethods },
  { id: 'account/payment-methods-loading', meta: accountMeta, story: PaymentMethodsLoading },
  { id: 'account/payment-methods-empty', meta: accountMeta, story: PaymentMethodsEmpty },
  { id: 'account/payment-methods-load-error', meta: accountMeta, story: PaymentMethodsLoadError },
  { id: 'account/payment-methods-error', meta: accountMeta, story: PaymentMethodsError },
  { id: 'account/text-scale-200', meta: accountMeta, story: AccountTextScale200 },
  { id: 'account/text-scale-200-preferences', meta: accountMeta, story: TextScale200Preferences },
  { id: 'account/text-scale-200-payments', meta: accountMeta, story: TextScale200Payments },
  { id: 'cancellation/free', meta: cancellationMeta, story: CancellationFree },
  { id: 'cancellation/chargeable', meta: cancellationMeta, story: CancellationChargeable },
  { id: 'cancellation/driver-fault', meta: cancellationMeta, story: CancellationDriverFault },
  { id: 'cancellation/loading', meta: cancellationMeta, story: CancellationLoading },
  { id: 'cancellation/preview-error', meta: cancellationMeta, story: CancellationPreviewError },
  { id: 'cancellation/submit-error', meta: cancellationMeta, story: CancellationSubmitError },
  { id: 'cancellation/text-scale-200', meta: cancellationMeta, story: CancellationTextScale200 },
  { id: 'cancellation/success', meta: riderCancellationMeta, story: RiderCancellationSuccess },
  { id: 'cancellation/receipt-failed', meta: riderCancellationMeta, story: RiderCancellationReceiptFailed },
  { id: 'cancellation/receipt-pending', meta: riderCancellationMeta, story: RiderCancellationReceiptPending },
  { id: 'cancellation/receipt-paid', meta: riderCancellationMeta, story: RiderCancellationReceiptPaid },
  { id: 'cancellation/history', meta: riderCancellationMeta, story: RiderCancellationHistory },
  { id: 'cancellation/composed-text-scale-200', meta: riderCancellationMeta, story: RiderCancellationTextScale200 },
  { id: 'confirmation/with-stops', meta: rideConfirmMeta, story: RideConfirmWithStops },
  { id: 'confirmation/without-stops', meta: rideConfirmMeta, story: RideConfirmWithoutStops },
  { id: 'confirmation/cash-payment', meta: rideConfirmMeta, story: RideConfirmCashPayment },
  { id: 'confirmation/unknown-price', meta: rideConfirmMeta, story: RideConfirmUnknownPrice },
  { id: 'confirmation/loading', meta: rideConfirmMeta, story: RideConfirmLoading },
  { id: 'confirmation/error', meta: rideConfirmMeta, story: RideConfirmError },
  { id: 'confirmation/busy', meta: rideConfirmMeta, story: RideConfirmBusy },
  { id: 'confirmation/stale', meta: rideConfirmMeta, story: RideConfirmStale },
  { id: 'confirmation/text-scale-200', meta: rideConfirmMeta, story: RideConfirmTextScale200 },
  { id: 'confirmation/rider-with-stops', meta: riderRequestConfirmMeta, story: RiderRequestConfirmWithStops },
  { id: 'confirmation/rider-cash-payment', meta: riderRequestConfirmMeta, story: RiderRequestConfirmCashPayment },
  { id: 'confirmation/rider-stale', meta: riderRequestConfirmMeta, story: RiderRequestConfirmStale },
];

describe('composed rider Storybook states cover the planned surfaces', () => {
  it('renders every composed state in light and dark with 48px touch targets', () => {
    for (const entry of ALL_COMPOSED_STORIES) {
      for (const appearance of ['light', 'dark'] as const) {
        let html: string;
        try {
          html = renderStory(entry.meta, entry.story, appearance);
        } catch (error) {
          throw new Error(`${entry.id} failed in ${appearance}: ${String(error)}`);
        }
        assertTouchTargets(html);
      }
    }
  });

  it('covers login, home, route honesty, place details and favorites', () => {
    const login = renderStory(authMeta, Login);
    const loginTags = expectTestIDs(login, [
      'rider-login',
      'rider-login-map',
      'rider-login-map-chips',
      'rider-login-email',
      'rider-login-password',
      'rider-login-submit',
      'rider-register',
      'rider-forgot-password',
    ]);
    expectNoTestID(login, 'rider-login-error');
    expect(loginTags.filter((tag) => tag.attrs['aria-label'] === 'Pickup')).toHaveLength(1);
    expect(loginTags.filter((tag) => tag.attrs['aria-label'] === 'You')).toHaveLength(1);
    expect(findTag(loginTags, 'rider-login-marker').attrs['aria-label']).toBe('You');
    expect(findTag(loginTags, 'rider-login-marker').attrs.role).toBe('image');
    const loginChips = findTag(loginTags, 'rider-login-map-chips');
    expect(loginChips.attrs['data-pointer-events']).toBe('none');
    expect(loginChips.attrs['aria-hidden']).toBe('true');
    expect(loginChips.attrs['data-accessible']).toBe('false');
    expect(loginChips.attrs['data-important-for-accessibility']).toBe('no-hide-descendants');
    expect(loginChips.attrs['data-accessibility-elements-hidden']).toBe('true');
    expect(loginChips.attrs['data-interactive']).toBeUndefined();
    expect(loginChips.attrs.role).toBeUndefined();
    expect(loginChips.attrs['aria-live']).toBeUndefined();
    expect(login).toContain('Upfront price estimate');

    const loginError = renderStory(authMeta, LoginError);
    const errorToast = findTag(parseTags(loginError), 'rider-login-error');
    expect(errorToast.attrs.role).toBe('alert');
    expect(loginError).toContain('Incorrect email or password.');

    const ready = renderStory(homeMeta, Ready);
    const readyTags = expectTestIDs(ready, [
      'rider-home',
      'rider-home-map',
      'rider-home-marker',
      'rider-pickup',
      'rider-place-search',
      'rider-route-summary',
      'rider-nearby-drivers',
      'rider-nearby-drivers-retry',
      'rider-nearby-drivers-timer',
      'rider-quote',
      'rider-tier-standard',
      'rider-tier-comfort',
      'rider-request',
    ]);
    expectNoTestID(ready, 'rider-route-banner');
    expectNoTestID(ready, 'rider-eta-unavailable');
    expect(readyTags.some((tag) => tag.attrs['aria-label'] === 'Destination')).toBe(true);
    expect(readyTags.some((tag) => tag.attrs['aria-label'] === 'Pickup')).toBe(true);
    expect(findTag(readyTags, 'rider-home-marker').attrs['aria-label']).toBe('You');
    expect(ready).toContain('Nearby drivers available');
    expect(ready).not.toMatch(/Dropoff|Drop-off/);
    const readyNearby = findTag(readyTags, 'rider-nearby-drivers');
    expect(readyNearby.attrs['data-style-flex-direction']).toBe('row');
    const nearbyRetry = findTag(readyTags, 'rider-nearby-drivers-retry');
    expect(nearbyRetry.attrs['aria-label']).toBe('Refresh nearby drivers');
    expect(nearbyRetry.attrs['aria-description']).toBe(
      'Refreshes nearby drivers. Automatic refresh runs every 10 seconds.',
    );
    expect(nearbyRetry.attrs['data-busy']).toBe('false');
    expect(elementMarkupByTestID(ready, 'rider-nearby-drivers-retry', 'button')).not.toMatch(/Retry/);
    const nearbyTimer = findTag(readyTags, 'rider-nearby-drivers-timer');
    expect(elementMarkupByTestID(ready, 'rider-nearby-drivers-timer', 'span')).toBe('08s');
    expect(nearbyTimer.attrs['data-accessibility-elements-hidden']).toBe('true');
    expect(nearbyTimer.attrs['data-important-for-accessibility']).toBe('no');
    expect(nearbyTimer.attrs['data-style-font-weight']).toBe('700');
    expect(nearbyTimer.attrs['data-style-letter-spacing']).toBeDefined();
    expect(nearbyTimer.attrs['aria-live']).toBeUndefined();

    const nearbyRefreshing = renderStory(homeMeta, NearbyRefreshing);
    expectTestIDs(nearbyRefreshing, [
      'rider-nearby-drivers',
      'rider-nearby-drivers-retry',
      'rider-nearby-drivers-timer',
    ]);
    expect(nearbyRefreshing).toContain('Loading nearby drivers…');
    expect(findTag(parseTags(nearbyRefreshing), 'rider-nearby-drivers-retry').attrs['data-busy'])
      .toBe('true');
    expect(elementMarkupByTestID(nearbyRefreshing, 'rider-nearby-drivers-timer', 'span')).toBe('10s');

    const nearbyError = renderStory(homeMeta, NearbyError);
    expectTestIDs(nearbyError, [
      'rider-nearby-drivers',
      'rider-nearby-drivers-retry',
      'rider-nearby-drivers-timer',
    ]);
    expect(nearbyError).toContain('Nearby drivers unavailable.');
    const nearbyErrorTags = parseTags(nearbyError);
    expect(nearbyErrorTags.some((tag) => tag.attrs['aria-live'] === 'polite')).toBe(true);
    expect(elementMarkupByTestID(nearbyError, 'rider-nearby-drivers', 'div')).not.toMatch(/>\s*Retry\s*</);

    const missingDestination = renderStory(itineraryEditorMeta, ItineraryDestinationMissing);
    expectTestIDs(missingDestination, ['rider-home', 'rider-dropoff', 'rider-place-search']);
    expectNoTestID(missingDestination, 'rider-stops');
    expectNoTestID(missingDestination, 'rider-stop-add');
    expect(missingDestination).toContain('Destination');
    expect(missingDestination).not.toMatch(/Dropoff|Drop-off/);

    const destinationPicked = renderStory(itineraryEditorMeta, ItineraryDestinationPicked);
    expectTestIDs(destinationPicked, [
      'rider-home',
      'rider-stops',
      'rider-stop-add',
      'rider-stop-remove-0',
      'rider-request',
    ]);
    expectNoTestID(destinationPicked, 'rider-stop-reorder-0');
    expect(findTag(parseTags(destinationPicked), 'rider-request').attrs['data-disabled']).toBe('false');

    const editorWithStops = renderStory(itineraryEditorMeta, ItineraryEditorWithStops);
    expectTestIDs(editorWithStops, [
      'rider-itinerary-editor',
      'rider-itinerary-editor-close',
      'rider-itinerary-editor-stops',
      'rider-itinerary-editor-stop-0',
      'rider-itinerary-editor-stop-1',
      'rider-itinerary-editor-move-up-0',
      'rider-itinerary-editor-move-down-0',
      'rider-itinerary-editor-remove-0',
      'rider-itinerary-editor-add-stop',
      'rider-itinerary-editor-destination',
      'rider-itinerary-editor-change-destination',
    ]);
    const editorTags = parseTags(editorWithStops);
    expect(findTag(editorTags, 'rider-itinerary-editor-move-up-0').attrs['aria-label'])
      .toBe('Move stop 1 up');
    expect(findTag(editorTags, 'rider-itinerary-editor-move-up-0').attrs['data-disabled'])
      .toBe('true');
    expect(findTag(editorTags, 'rider-itinerary-editor-move-down-1').attrs['data-disabled'])
      .toBe('true');
    expect(findTag(editorTags, 'rider-itinerary-editor-remove-0').attrs['aria-label'])
      .toBe('Remove stop 1');
    expect(findTag(editorTags, 'rider-itinerary-editor').attrs['data-style-z-index']).toBe('20');
    expect(editorWithStops).toContain('Destination');
    expect(editorWithStops.indexOf('rider-itinerary-editor-stops'))
      .toBeLessThan(editorWithStops.indexOf('rider-itinerary-editor-destination'));
    expect(editorWithStops).not.toMatch(/Dropoff|Drop-off/);

    const editorEmpty = renderStory(itineraryEditorMeta, ItineraryEditorEmptyStops);
    expectTestIDs(editorEmpty, [
      'rider-itinerary-editor',
      'rider-itinerary-editor-add-stop',
      'rider-itinerary-editor-destination',
      'rider-itinerary-editor-change-destination',
    ]);
    expectNoTestID(editorEmpty, 'rider-itinerary-editor-stop-0');

    const editorAtCap = renderStory(itineraryEditorMeta, ItineraryEditorAtCap);
    expectTestIDs(editorAtCap, [
      'rider-itinerary-editor-stop-7',
      'rider-itinerary-editor-move-down-7',
      'rider-itinerary-editor-add-stop',
    ]);
    expect(findTag(parseTags(editorAtCap), 'rider-itinerary-editor-add-stop').attrs['data-disabled'])
      .toBe('true');
    expect(findTag(parseTags(editorAtCap), 'rider-itinerary-editor-move-down-7').attrs['data-disabled'])
      .toBe('true');

    const hiddenHome = editorTags.find(
      (tag) => tag.attrs['aria-hidden'] === 'true'
        && tag.attrs['data-important-for-accessibility'] === 'no-hide-descendants',
    );
    expect(hiddenHome).toBeDefined();
    expect(editorWithStops).toContain('rider-home-map');
    expect(editorWithStops).toContain('rider-home-marker');
    expect(hiddenHome?.attrs['data-style-display']).toBeUndefined();
    expect(hiddenHome?.attrs['data-style-flex']).toBe('1');
    const editorKav = editorTags.find(
      (tag) => tag.attrs['data-keyboard-avoiding'] === 'true'
        && tag.attrs['data-style-max-height'] === '94%',
    );
    expect(editorKav).toBeDefined();
    expect(editorKav?.attrs['data-style-flex-shrink']).toBe('1');
    expect(editorKav?.attrs['data-style-min-height']).toBe('0');

    const estimated = renderStory(homeMeta, Estimated);
    expectTestIDs(estimated, ['rider-route-banner', 'rider-route-summary']);
    expect(estimated).toContain('Estimated · not fully road-routed');
    expectNoTestID(estimated, 'rider-eta-unavailable');

    const failed = renderStory(homeMeta, RouteFailed);
    expectTestIDs(failed, ['rider-route-retry', 'rider-home']);
    expect(failed).toContain('Route unavailable.');
    expectNoTestID(failed, 'rider-route-banner');
    expectNoTestID(failed, 'rider-route-summary');
    expect(findTag(parseTags(failed), 'rider-request').attrs['data-disabled']).toBe('true');

    const eta = renderStory(homeMeta, EtaUnavailable);
    expectTestIDs(eta, ['rider-eta-unavailable']);
    expect(eta).toContain('ETA unavailable');
    expectNoTestID(eta, 'rider-route-banner');

    const paymentCash = renderStory(homeMeta, PaymentCashDefault);
    const paymentCashTags = expectTestIDs(paymentCash, [
      'rider-request-payment',
      'rider-request-payment-selected',
    ]);
    expect(findTag(paymentCashTags, 'rider-request-payment-selected').attrs['aria-label'])
      .toBe('Cash, Default');
    expect(findTag(paymentCashTags, 'rider-request-payment-selected').attrs['data-expanded'])
      .toBe('false');
    expect(findTag(paymentCashTags, 'rider-request-payment-selected').attrs['data-disabled'])
      .toBe('false');
    expectNoTestID(paymentCash, 'rider-request-payment-menu');
    expectNoTestID(paymentCash, 'rider-request-payment-none');
    expect(paymentCash).toContain('Default');

    const paymentSaved = renderStory(homeMeta, PaymentSavedDefault);
    expect(findTag(parseTags(paymentSaved), 'rider-request-payment-selected').attrs['aria-label'])
      .toBe('Visa ending in 4242, Default');
    expectNoTestID(paymentSaved, 'rider-request-payment-menu');

    const paymentOpen = renderStory(homeMeta, PaymentMenuOpen);
    const paymentOpenTags = expectTestIDs(paymentOpen, [
      'rider-request-payment-menu',
      'rider-request-payment-option-cash',
      'rider-request-payment-option-pm1',
      'rider-request-payment-option-pm2',
    ]);
    expect(findTag(paymentOpenTags, 'rider-request-payment-selected').attrs['data-expanded'])
      .toBe('true');
    expect(findTag(paymentOpenTags, 'rider-request-payment-option-cash').attrs['aria-label'])
      .toBe('Cash');
    expect(findTag(paymentOpenTags, 'rider-request-payment-option-pm1').attrs['aria-label'])
      .toBe('Visa ending in 4242, Default');
    expect(
      paymentOpenTags.some(
        (tag) => tag.attrs['aria-label'] === 'Selected' && tag.attrs.role === 'image',
      ),
    ).toBe(true);
    expect(elementMarkupByTestID(paymentOpen, 'rider-request-payment-option-pm1', 'button'))
      .not.toMatch(/>\s*Selected\s*</);
    expect(elementMarkupByTestID(paymentOpen, 'rider-request-payment-option-pm1', 'button'))
      .toContain('data-icon="check"');
    expect(findTag(paymentOpenTags, 'rider-request-payment-menu').attrs['data-style-max-height'])
      .toBe('336');
    expect(paymentOpen).toContain(
      'Pay the driver directly. The app only records that payment was received.',
    );
    expect(paymentOpen).not.toContain('No payment method');
    expect(paymentOpen.indexOf('rider-request-payment-option-cash'))
      .toBeLessThan(paymentOpen.indexOf('rider-request-payment-option-pm1'));

    const paymentLoading = renderStory(homeMeta, PaymentLoading);
    const paymentLoadingTags = expectTestIDs(paymentLoading, [
      'rider-request-payment',
      'rider-request-payment-selected',
    ]);
    expect(findTag(paymentLoadingTags, 'rider-request-payment-selected').attrs['data-disabled'])
      .toBe('true');
    expect(findTag(paymentLoadingTags, 'rider-request-payment-selected').attrs['aria-label'])
      .toBe('Payment method, loading');
    expect(paymentLoading).toContain('Loading payment methods…');
    expectNoTestID(paymentLoading, 'rider-request-payment-menu');

    const paymentError = renderStory(homeMeta, PaymentError);
    const paymentErrorTags = expectTestIDs(paymentError, [
      'rider-request-payment',
      'rider-request-payment-selected',
      'rider-request-payment-error',
    ]);
    expect(findTag(paymentErrorTags, 'rider-request-payment-selected').attrs['data-disabled'])
      .toBe('true');
    expect(paymentError).toContain('Payment methods unavailable.');
    expect(paymentErrorTags.some((tag) => tag.attrs['aria-label'] === 'Retry')).toBe(true);
    expectNoTestID(paymentError, 'rider-request-payment-menu');

    const results = renderStory(searchMeta, Results);
    expectTestIDs(results, [
      'rider-place-search',
      'rider-place-map',
      'rider-place-query',
      'rider-favorites',
      'rider-favorite-home',
      'rider-favorite-remove',
      'rider-favorite-save',
      'rider-place-result-p1',
      'rider-place-details-p1',
      'rider-place-result-p2',
      'rider-place-details-p2',
    ]);
    expectNoTestID(results, 'rider-place-detail');
    expect(findTag(parseTags(results), 'rider-place-details-p1').attrs['aria-label']).toBe(
      'Details for Escazú Village',
    );

    const detail = renderStory(searchMeta, Detail);
    expectTestIDs(detail, [
      'rider-place-detail',
      'rider-place-detail-close',
      'rider-place-detail-select',
      'rider-confirm-destination',
    ]);
    expect(detail).toContain('Escazú Village');

    const detailEmpty = renderStory(searchMeta, DetailEmpty);
    expectTestIDs(detailEmpty, ['rider-place-detail', 'rider-place-detail-retry']);
    expect(detailEmpty).toContain('Place details unavailable');

    const detailError = renderStory(searchMeta, DetailError);
    expectTestIDs(detailError, ['rider-place-detail', 'rider-place-detail-error', 'rider-place-detail-retry']);
    expect(detailError).toContain('Place details unavailable. Please try again.');
  });

  it('covers matching, active-trip stages, receipt, receipt error, profile, payments, tips and preferences', () => {
    const matching = renderStory(tripMeta, Matching);
    const matchingTags = expectTestIDs(matching, [
      'rider-matching',
      'rider-matching-status',
      'rider-cancel-ride',
      'rider-ride-payment-status',
    ]);
    expectNoTestID(matching, 'rider-driver-marker');
    expectNoTestID(matching, 'rider-home-marker');
    expect(matching).not.toContain('aria-label="You"');
    const matchingStatus = findTag(matchingTags, 'rider-matching-status');
    expect(matchingStatus.attrs['aria-live']).toBe('polite');
    expect(matchingStatus.attrs.role).toBe('header');
    expect(matching).toContain('Finding a driver');

    const accepted = renderStory(tripMeta, Accepted);
    const acceptedTags = expectTestIDs(accepted, [
      'rider-trip',
      'rider-trip-status',
      'rider-driver-marker',
      'rider-change-destination',
      'rider-cancel-ride',
      'rider-ride-payment-change',
    ]);
    expect(findTag(acceptedTags, 'rider-driver-marker').attrs['aria-label']).toBe('Vehicle');
    expect(findTag(acceptedTags, 'rider-trip-status').attrs['aria-live']).toBe('polite');
    expect(accepted).toContain('Driver on the way');
    expect(accepted).toContain('ETA 4 min');

    const arrived = renderStory(tripMeta, Arrived);
    expect(arrived).toContain('Driver arrived');
    expect(arrived).not.toContain('Waiting at pickup');
    expect(arrived).not.toContain('PICKUP');

    const tripCashPending = renderStory(tripMeta, TripCashPending);
    expectTestIDs(tripCashPending, [
      'rider-ride-payment-summary',
      'rider-ride-payment-method',
      'rider-ride-payment-status',
      'rider-ride-payment-change',
      'rider-ride-payment-refresh',
    ]);
    expect(tripCashPending).toContain('Cash');
    expect(tripCashPending).toContain('Payment pending');
    expect(tripCashPending).not.toContain(
      'Pay the driver directly. The app only records that payment was received.',
    );

    const inProgress = renderStory(tripMeta, InProgress);
    const inProgressTags = expectTestIDs(inProgress, [
      'rider-trip-status',
      'rider-driver-marker',
      'rider-change-destination',
    ]);
    expect(findTag(inProgressTags, 'rider-driver-marker').attrs['aria-label']).toBe('Vehicle');
    expectNoTestID(inProgress, 'rider-cancel-ride');
    expect(inProgress).toContain('On the way');
    expect(inProgress).toContain('Destination · Escazú');

    const tripFailed = renderStory(tripMeta, TripRouteFailed);
    expectTestIDs(tripFailed, ['rider-trip', 'rider-route-retry']);
    expectNoTestID(tripFailed, 'rider-change-destination');
    expect(tripFailed).toContain('Route unavailable.');

    const receipt = renderStory(receiptMeta, Receipt);
    expectTestIDs(receipt, [
      'rider-receipt',
      'rider-receipt-total',
      'rider-receipt-base',
      'rider-receipt-distance',
      'rider-receipt-time',
      'rider-receipt-conditions',
      'rider-receipt-subtotal',
      'rider-receipt-tax',
      'rider-receipt-tax-vat',
      'rider-receipt-fees',
      'rider-receipt-fee-platform_fee',
      'rider-receipt-discount',
      'rider-receipt-tip',
      'rider-receipt-fare-total',
      'rider-receipt-grand-total',
      'rider-receipt-payment-summary',
      'rider-receipt-payment-status',
      'rider-receipt-payment-amount',
      'rider-receipt-payment-captured',
      'rider-receipt-payment-net',
      'rider-ride-payment-status',
      'rider-ride-payment-retry',
      'rider-tip',
      'rider-tip-amount-200',
      'rider-tip-amount-400',
      'rider-tip-amount-600',
      'rider-tip-custom',
      'rider-tip-submit',
      'rider-receipt-rate',
      'rider-receipt-done',
    ]);
    expect(receipt).toContain('USD 18.50');
    expect(receipt).toContain('USD 21.50');
    expectNoTestID(receipt, 'rider-receipt-error');
    expectNoTestID(receipt, 'rider-rating');

    const refunded = renderStory(receiptMeta, PaymentRefunded);
    expectTestIDs(refunded, ['rider-receipt-payment-summary', 'rider-receipt-payment-refunded']);
    expect(refunded).toContain('Partially refunded');
    expect(refunded).toContain('USD 16.50');

    const receiptCashPending = renderStory(receiptMeta, ReceiptCashPending);
    expectTestIDs(receiptCashPending, [
      'rider-receipt-payment-method',
      'rider-receipt-payment-status',
      'rider-receipt-payment-refresh',
      'rider-ride-payment-method',
      'rider-ride-payment-status',
      'rider-ride-payment-refresh',
    ]);
    expect(receiptCashPending).toContain('Cash');
    expect(receiptCashPending).toContain('Payment pending');
    expect(receiptCashPending).toContain(
      'Pay the driver directly. The driver confirms receipt in their app.',
    );
    expectNoTestID(receiptCashPending, 'rider-ride-payment-retry');
    expect(receiptCashPending).not.toContain('Attempt payment');
    expectNoTestID(receiptCashPending, 'rider-ride-payment-change');

    const receiptCashReceived = renderStory(receiptMeta, ReceiptCashReceived);
    const receiptCashReceivedTags = expectTestIDs(receiptCashReceived, [
      'rider-receipt-payment-method',
      'rider-receipt-payment-status',
      'rider-ride-payment-status',
    ]);
    expect((receiptCashReceived.match(/Payment received/g) ?? []).length)
      .toBeGreaterThanOrEqual(2);
    expectNoTestID(receiptCashReceived, 'rider-ride-payment-retry');
    expect(findTag(receiptCashReceivedTags, 'rider-receipt-payment-method')).toBeDefined();

    const receiptError = renderStory(receiptMeta, ReceiptError);
    expectTestIDs(receiptError, ['rider-receipt-error', 'rider-receipt-retry', 'rider-receipt-done']);
    expect(receiptError).toContain('Receipt unavailable.');
    expectNoTestID(receiptError, 'rider-tip');

    const ratingOpen = renderStory(receiptMeta, RatingOpen);
    expectTestIDs(ratingOpen, [
      'rider-rating',
      'rider-rating-comment',
      'rider-rating-submit',
      'rider-receipt-rate',
      'rider-receipt-done',
    ]);
    expect(elementMarkupByTestID(ratingOpen, 'rider-receipt-rate')).toContain('Close rating');

    const tipError = renderStory(receiptMeta, TipError);
    expectTestIDs(tipError, ['rider-tip-error', 'rider-tip-submit']);
    expect(tipError).toContain('Tip could not be saved. Please try again.');

    const profile = renderStory(accountMeta, Profile);
    const profileTags = expectTestIDs(profile, [
      'rider-profile',
      'rider-profile-name',
      'rider-profile-email',
      'rider-profile-save',
      'rider-profile-saved',
    ]);
    expect(findTag(profileTags, 'rider-profile-saved').attrs['aria-live']).toBe('polite');

    const preferences = renderStory(accountMeta, Preferences);
    expectTestIDs(preferences, [
      'rider-preferences',
      'rider-preferences-json',
      'rider-preferences-save',
      'rider-preferences-saved',
    ]);
    expect(findTag(parseTags(preferences), 'rider-preferences-saved').attrs['aria-live']).toBe('polite');

    const preferencesError = renderStory(accountMeta, PreferencesError);
    expectTestIDs(preferencesError, ['rider-preferences-error']);
    expect(preferencesError).toContain('Preferences could not be saved.');

    const payments = renderStory(accountMeta, PaymentMethods);
    const paymentTags = expectTestIDs(payments, [
      'rider-payments',
      'rider-payment-methods',
      'rider-payment-method-pm1',
      'rider-payment-method-pm2',
      'rider-payment-method-remove',
      'rider-payment-method-default-pm1',
      'rider-payment-method-default-pm2',
      'rider-payment-method-default-badge-pm1',
      'rider-payment-default-status',
      'rider-payment-method-type-card',
      'rider-payment-method-type-wallet',
      'rider-payment-method-brand',
      'rider-payment-method-last4',
      'rider-payment-method-exp-month',
      'rider-payment-method-exp-year',
      'rider-payment-method-add',
    ]);
    expectNoTestID(payments, 'rider-payment-method-default-badge-pm2');
    expect(findTag(paymentTags, 'rider-payment-method-default-pm1').attrs['data-disabled']).toBe('true');
    expect(findTag(paymentTags, 'rider-payment-method-default-pm2').attrs['data-disabled']).toBe('false');
    expect(findTag(paymentTags, 'rider-payment-default-status').attrs['aria-live']).toBe('polite');
    expect(payments).toContain('Default');

    const paymentsLoading = renderStory(accountMeta, PaymentMethodsLoading);
    expectTestIDs(paymentsLoading, ['rider-payments', 'rider-payment-methods']);
    expectNoTestID(paymentsLoading, 'rider-payment-method-pm1');
    expect(paymentsLoading).toContain('Loading payment methods…');

    const paymentsEmpty = renderStory(accountMeta, PaymentMethodsEmpty);
    expectTestIDs(paymentsEmpty, ['rider-payments', 'rider-payment-methods', 'rider-payment-method-add']);
    expectNoTestID(paymentsEmpty, 'rider-payment-method-pm1');
    expect(paymentsEmpty).toContain('No payment methods saved.');

    const paymentsLoadError = renderStory(accountMeta, PaymentMethodsLoadError);
    expectTestIDs(paymentsLoadError, ['rider-payments', 'rider-payment-methods', 'rider-payment-error']);
    expectNoTestID(paymentsLoadError, 'rider-payment-method-add');
    expect(paymentsLoadError).toContain('Payment methods could not be loaded.');

    const paymentsError = renderStory(accountMeta, PaymentMethodsError);
    expectTestIDs(paymentsError, ['rider-payment-error', 'rider-payment-method-pm1']);
    expect(paymentsError).toContain('That payment method is in use by an active ride.');
  });

  it('announces one polite status header per ride stage without embedding location markers', () => {
    const copyByStage = {
      matching: storyTripStatusCopy('matching', { etaLabel: '4 min', destination: 'Escazú' }),
      accepted: storyTripStatusCopy('accepted', { etaLabel: '4 min', destination: 'Escazú' }),
      arrived: storyTripStatusCopy('arrived', { etaLabel: '4 min', destination: 'Escazú' }),
      in_progress: storyTripStatusCopy('in_progress', { etaLabel: '4 min', destination: 'Escazú' }),
      completed: storyTripStatusCopy('completed', { etaLabel: '4 min', destination: 'Escazú' }),
    };
    expect(copyByStage.matching.primary).toBe('Finding a driver');
    expect(copyByStage.accepted.primary).toBe('Driver on the way');
    expect(copyByStage.arrived.primary).toBe('Driver arrived');
    expect(copyByStage.in_progress.primary).toBe('On the way');
    expect(copyByStage.completed.primary).toBe('Ride complete');
    expect(storyTripStatusCopy('accepted', { etaLabel: '4 min' })).toEqual(
      storyTripStatusCopy('accepted', { etaLabel: '4 min' }),
    );

    const live = renderNode(
      <StoryLiveStatus
        testID="rider-trip-status"
        title={copyByStage.accepted.primary}
        eyebrow={copyByStage.accepted.eyebrow}
        supporting={copyByStage.accepted.supporting}
      />,
    );
    const liveTags = parseTags(live);
    const status = findTag(liveTags, 'rider-trip-status');
    expect(status.attrs['aria-live']).toBe('polite');
    expect(status.attrs.role).toBe('header');
    expect(liveTags.filter((tag) => tag.attrs['aria-live'] !== undefined)).toHaveLength(1);
    expect(live).toContain('Driver on the way');
    expect(live).toContain('ETA 4 min');
    expect(live).not.toContain('Vehicle');

    const accepted = renderStory(tripMeta, Accepted);
    const acceptedStatus = findTag(parseTags(accepted), 'rider-trip-status');
    const acceptedWithPaymentError = renderStory(tripMeta, {
      args: { stage: 'accepted', route: 'ready', paymentError: 'Retry payment.' },
    });
    const nextStatus = findTag(parseTags(acceptedWithPaymentError), 'rider-trip-status');
    expect(nextStatus.attrs['aria-live']).toBe(acceptedStatus.attrs['aria-live']);
    expect(acceptedWithPaymentError).toContain('Driver on the way');
    expect(acceptedWithPaymentError).toContain('ETA 4 min');
    expect(acceptedWithPaymentError.indexOf('rider-driver-marker')).toBeGreaterThan(-1);
  });

  it('keeps 200% text scaled, scrollable, safe-area and keyboard-wrapped with visible primary actions', () => {
    const login = renderStory(authMeta, AuthTextScale200);
    expect(login).toContain('data-safe-area="true"');
    expect(login).toContain('data-keyboard-avoiding="true"');
    expect(login).toContain('data-scroll="true"');
    expect(login).toContain('Keyboard open');
    const loginEmail = findTag(parseTags(login), 'rider-login-email');
    expect(numericAttr(loginEmail, 'data-style-font-size')).toBe(32);
    expect(loginEmail.attrs['data-style-min-width']).toBe('0');
    expect(elementMarkupByTestID(login, 'rider-login-submit')).toContain('data-style-font-size="32"');

    const home = renderStory(homeMeta, HomeTextScale200);
    expect(home).toContain('data-safe-area="true"');
    expect(home).toContain('data-scroll="true"');
    expect(elementMarkupByTestID(home, 'rider-request')).toContain('data-style-font-size="32"');
    expect(findTag(parseTags(home), 'rider-nearby-drivers-timer').attrs['data-style-font-size'])
      .toBe('28');
    const homeTags200 = expectTestIDs(home, [
      'rider-request-payment-menu',
      'rider-request-payment-option-cash',
    ]);
    const paymentMenu200 = findTag(homeTags200, 'rider-request-payment-menu');
    expect(paymentMenu200.attrs['data-style-max-height']).toBe('672');
    expect(paymentMenu200.attrs['data-scroll']).toBe('true');

    const itinerary200 = renderStory(itineraryEditorMeta, ItineraryTextScale200);
    expect(itinerary200).toContain('data-safe-area="true"');
    expect(itinerary200).toContain('data-scroll="true"');
    expect(elementMarkupByTestID(itinerary200, 'rider-itinerary-editor-close'))
      .toContain('data-style-font-size="32"');
    expect(elementMarkupByTestID(itinerary200, 'rider-itinerary-editor-move-up-0'))
      .toContain('data-style-font-size="32"');
    const itineraryStopButtons = parseTags(itinerary200).filter(
      (tag) => tag.attrs['data-testid'] === 'rider-itinerary-editor-move-up-0',
    );
    expect(itineraryStopButtons).toHaveLength(1);

    const search = renderStory(searchMeta, SearchTextScale200);
    expect(search).toContain('data-safe-area="true"');
    expect(search).toContain('data-keyboard-avoiding="true"');
    expect(search).toContain('data-scroll="true"');
    expect(search).toContain('Keyboard open');
    expect(numericAttr(findTag(parseTags(search), 'rider-place-query'), 'data-style-font-size')).toBe(32);
    expect(elementMarkupByTestID(search, 'rider-place-result-p1', 'button')).toContain('data-style-font-size="32"');

    const trip = renderStory(tripMeta, TripTextScale200);
    expect(trip).toContain('data-safe-area="true"');
    expect(trip).toContain('data-scroll="true"');
    expect(elementMarkupByTestID(trip, 'rider-change-destination')).toContain('data-style-font-size="32"');
    expect(findTag(parseTags(trip), 'rider-trip-status').attrs['aria-live']).toBe('polite');

    const receiptRating = renderStory(receiptMeta, RatingOpen);
    expect(receiptRating).toContain('data-safe-area="true"');
    expect(receiptRating).toContain('data-keyboard-avoiding="true"');
    expect(receiptRating).toContain('data-scroll="true"');
    expect(receiptRating).toContain('Keyboard open');

    const receipt200 = renderStory(receiptMeta, ReceiptTextScale200);
    expect(receipt200).toContain('data-safe-area="true"');
    expect(receipt200).toContain('data-scroll="true"');
    expect(numericAttr(findTag(parseTags(receipt200), 'rider-rating-comment'), 'data-style-font-size')).toBe(32);
    expect(elementMarkupByTestID(receipt200, 'rider-receipt-done')).toContain('data-style-font-size="32"');

    const account = renderStory(accountMeta, AccountTextScale200);
    expect(account).toContain('data-safe-area="true"');
    expect(account).toContain('data-scroll="true"');
    expect(numericAttr(findTag(parseTags(account), 'rider-profile-name'), 'data-style-font-size')).toBe(32);
    expect(elementMarkupByTestID(account, 'rider-profile-save')).toContain('data-style-font-size="32"');

    const accountPreferences = renderStory(accountMeta, TextScale200Preferences);
    expect(accountPreferences).toContain('data-safe-area="true"');
    expect(accountPreferences).toContain('data-scroll="true"');
    expect(numericAttr(findTag(parseTags(accountPreferences), 'rider-preferences-json'), 'data-style-font-size')).toBe(32);
    expect(elementMarkupByTestID(accountPreferences, 'rider-preferences-save')).toContain('data-style-font-size="32"');

    const accountPayments = renderStory(accountMeta, TextScale200Payments);
    expect(accountPayments).toContain('data-safe-area="true"');
    expect(accountPayments).toContain('data-scroll="true"');
    expect(numericAttr(findTag(parseTags(accountPayments), 'rider-payment-method-brand'), 'data-style-font-size')).toBe(32);
    expect(elementMarkupByTestID(accountPayments, 'rider-payment-method-add')).toContain('data-style-font-size="32"');
    expect(findTag(parseTags(accountPayments), 'rider-payment-method-pm1').attrs['data-style-flex-direction'])
      .toBe('column');
  });
});

describe('rider composition regression gates', () => {
  const componentsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'components');
  const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
      const full = join(dir, entry);
      return statSync(full).isDirectory() ? walk(full) : [full];
    });
  }

  it('contains no raw color literals, app imports or role branches in shared sources', () => {
    const files = walk(srcDir).filter((file) => /\.(ts|tsx)$/.test(file));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source, `${file} has a raw hex color`).not.toMatch(/#(?:[0-9a-f]{3,8})\b/i);
      expect(source, `${file} has a raw rgb/hsl color`).not.toMatch(/\b(?:rgba?|hsla?)\s*\(/i);
      expect(source, `${file} imports an app`).not.toMatch(/apps\/(?:rider|driver)/);
    }
  });

  it('keeps composed rider fixtures role-agnostic and token-only', () => {
    const fixtureFiles = readdirSync(componentsDir).filter((name) =>
      name === 'RiderCompositionFixtures.tsx'
      || /^Rider(?:Auth|Home|PlaceSearch|ActiveTrip|Receipt|Account|ItineraryEditor)States\.stories\.tsx$/.test(name),
    );
    expect(fixtureFiles).toHaveLength(8);
    for (const name of fixtureFiles) {
      const source = readFileSync(join(componentsDir, name), 'utf8');
      expect(source, `${name} has a raw color`).not.toMatch(/#(?:[0-9a-f]{3,8})\b|\b(?:rgba?|hsla?)\s*\(/i);
      expect(source, `${name} imports an app`).not.toMatch(/apps\/(?:rider|driver)/);
      expect(source, `${name} imports an app-local shim`).not.toMatch(/from ['"]@poc\/(?:ui|theme|mapkit)['"]/);
      expect(source, `${name} branches on role`).not.toMatch(/\b(?:mode|role|app)\s*===\s*['"](?:rider|driver)['"]/);
      expect(source, `${name} invents a non-contract selector`).not.toContain('rider-payment-methods-list');
    }
    const homeStorySource = readFileSync(
      join(componentsDir, 'RiderHomeStates.stories.tsx'),
      'utf8',
    );
    expect(homeStorySource).toMatch(
      /Math\.max\([\s\S]*?t\.size\.touchMin \* 4[\s\S]*?height \* 0\.4[\s\S]*?t\.size\.touchMin \* 7[\s\S]*?\) \* textScale/,
    );
    expect(homeStorySource).toContain('nestedScrollEnabled');
    expect(homeStorySource).toContain('keyboardShouldPersistTaps="handled"');
    expect(homeStorySource).not.toMatch(/>\s*Selected\s*</);
  });
});
