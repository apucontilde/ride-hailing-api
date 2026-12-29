import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  RATING_SCORES,
  ratingScoreTestID,
  resolveRatingTestIDs,
} from '@poc/ui';
import { DriverRating } from '../src/features/payment/DriverRating';
import { ReceiptScreen } from '../src/features/payment/ReceiptScreen';
import {
  DRIVER_RATING_TEST_IDS,
  driverRatingEntryHint,
  driverRatingEntryIcon,
  driverRatingEntryLabel,
  isDriverRatingEntryDisabled,
} from '../src/features/payment/rating';

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: import('react').ReactNode }) =>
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
  interface MockProps {
    children?: import('react').ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityLiveRegion?: string;
    accessibilityHint?: string;
    accessibilityState?: { selected?: boolean; disabled?: boolean };
    disabled?: boolean;
    editable?: boolean;
    value?: string;
    placeholder?: string;
  }
  const View = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  const Text = ({ children, testID, accessibilityLiveRegion }: MockProps) =>
    React.createElement(
      'span',
      { 'data-testid': testID, 'aria-live': accessibilityLiveRegion },
      children,
    );
  const Pressable = ({
    children,
    testID,
    accessibilityLabel,
    accessibilityHint,
    accessibilityState,
    disabled,
  }: MockProps) =>
    React.createElement(
      'button',
      {
        'data-testid': testID,
        'aria-label': accessibilityLabel,
        'aria-description': accessibilityHint,
        'data-selected': accessibilityState?.selected ? 'true' : 'false',
        'data-disabled': disabled ? 'true' : 'false',
        disabled: Boolean(disabled),
      },
      children,
    );
  const TextInput = ({ testID, accessibilityLabel, placeholder, value, editable }: MockProps) =>
    React.createElement('input', {
      'data-testid': testID,
      'aria-label': accessibilityLabel,
      placeholder,
      value,
      readOnly: true,
      disabled: editable === false,
    });
  const ScrollView = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  const SafeAreaView = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
  const KeyboardAvoidingView = ({ children, testID }: MockProps) =>
    React.createElement('div', { 'data-testid': testID }, children);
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
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});

function openTag(html: string, testID: string): string {
  const match = new RegExp(`<button[^>]*data-testid="${testID}"[^>]*>`).exec(html);
  expect(match?.[0]).toBeDefined();
  return match?.[0] ?? '';
}

describe('driver receipt rating wiring', () => {
  it('starts with no default score and renders every committed driver selector', () => {
    const html = renderToStaticMarkup(
      <DriverRating busy={false} submitted={false} onSubmit={() => true} />,
    );

    expect(html).toContain('Rate rider');
    expect(html).toContain('TRIP RATING');
    expect(html).toContain('What should the rider know?');
    expect(html).toContain('data-testid="driver-rate-comment"');
    expect(html).toContain('data-testid="driver-rate-submit"');
    expect(html).not.toContain('data-testid="undefined"');
    for (const score of RATING_SCORES) {
      const tag = openTag(html, `driver-rate-score-${String(score)}`);
      expect(tag).toContain(`aria-label="${String(score)} of 5 stars"`);
      expect(tag).toContain('data-selected="false"');
      expect(tag).toContain('data-disabled="false"');
    }
    expect(openTag(html, 'driver-rate-submit')).toContain('data-disabled="true"');
    expect(html).not.toContain('driver-rating-submitted');
    expect(html).not.toContain('driver-rating-error');
  });

  it('maps the driver selector contract explicitly', () => {
    const resolved = resolveRatingTestIDs(undefined, DRIVER_RATING_TEST_IDS);
    expect(resolved).toEqual({
      root: undefined,
      scorePrefix: 'driver-rate',
      comment: 'driver-rate-comment',
      submit: 'driver-rate-submit',
      submitted: 'driver-rating-submitted',
      error: 'driver-rating-error',
    });
    expect(RATING_SCORES.map((score) => ratingScoreTestID(resolved, score))).toEqual([
      'driver-rate-score-1',
      'driver-rate-score-2',
      'driver-rate-score-3',
      'driver-rate-score-4',
      'driver-rate-score-5',
    ]);
  });

  it('renders a failed rating error inside the rating surface and keeps the form retryable', () => {
    const html = renderToStaticMarkup(
      <DriverRating
        busy={false}
        submitted={false}
        error="Could not submit rating"
        onSubmit={() => false}
      />,
    );
    expect(html).toContain('data-testid="driver-rating-error"');
    expect(html).toContain('Could not submit rating');
    expect(html).toContain('data-testid="driver-rate-submit"');
    expect(html).toContain('data-testid="driver-rate-comment"');
    expect(html).not.toContain('driver-rating-submitted');
  });

  it('shows the shared submitted live region and hides the form once submitted', () => {
    const html = renderToStaticMarkup(
      <DriverRating busy={false} submitted onSubmit={() => true} />,
    );
    expect(html).toContain('data-testid="driver-rating-submitted"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Rating submitted');
    expect(html).not.toContain('data-testid="driver-rate-submit"');
    expect(html).not.toContain('data-testid="driver-rate-score-1"');
    expect(html).not.toContain('data-testid="driver-rate-comment"');
  });

  it('keeps the entry action labels and locked submitted state stable', () => {
    expect(driverRatingEntryLabel(false, false)).toBe('Rate rider');
    expect(driverRatingEntryLabel(false, true)).toBe('Close rating');
    expect(driverRatingEntryLabel(true, true)).toBe('Rating submitted');
    expect(driverRatingEntryIcon(false, false)).toBe('star');
    expect(driverRatingEntryIcon(false, true)).toBe('x');
    expect(driverRatingEntryIcon(true, true)).toBe('check');
    expect(isDriverRatingEntryDisabled(false, false)).toBe(false);
    expect(isDriverRatingEntryDisabled(true, false)).toBe(true);
    expect(isDriverRatingEntryDisabled(false, true)).toBe(true);
    expect(driverRatingEntryHint(false)).toBe('Opens a 1 to 5 star rating');
    expect(driverRatingEntryHint(true)).toBe('The rider rating was submitted');
  });

  it('keeps Done available and completion errors separate from a failed rating', () => {
    const html = renderToStaticMarkup(
      <ReceiptScreen
        receipt={{ currency: 'USD', minorUnitExponent: 2, totalMinor: 1840 }}
        earnings={null}
        paymentStatus={null}
        error="Could not load receipt"
        ratingError="Could not submit rating"
        busy={false}
        ratingBusy={false}
        onRetry={() => undefined}
        onSubmitRating={() => Promise.resolve(false)}
        onDone={() => undefined}
      />,
    );
    expect(openTag(html, 'driver-receipt-done')).toContain('data-disabled="false"');
    expect(openTag(html, 'driver-rate-rider')).toContain('data-disabled="false"');
    expect(html).toContain('Could not load receipt');
    expect(html).not.toContain('driver-rating-error');
    expect(html).not.toContain('Could not submit rating');
  });
});
