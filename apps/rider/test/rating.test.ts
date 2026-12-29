import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CallArgs, OperationDescriptor } from '@ride-hailing/api-client';
import {
  RATING_SCORES,
  RatingSheet,
  canSubmitRating,
  createRatingSubmitGate,
  isValidRatingScore,
  normalizeRatingComment,
  ratingRequestBody,
  ratingScoreTestID,
  resolveRatingTestIDs,
} from '@poc/ui';
import { RiderApi } from '../src/services/api';

vi.mock('react-native', async () => {
  const React = await import('react');
  interface MockProps {
    children?: import('react').ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityLiveRegion?: string;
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
    accessibilityState,
    disabled,
  }: MockProps) =>
    React.createElement(
      'button',
      {
        'data-testid': testID,
        'aria-label': accessibilityLabel,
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
  return {
    View,
    Text,
    Pressable,
    TextInput,
    ScrollView,
    SafeAreaView,
    Platform: { OS: 'web' },
  };
});

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({ children }: { children?: import('react').ReactNode }) =>
    React.createElement('svg', null, children);
  const Shape = () => React.createElement('span');
  return {
    default: Svg,
    Circle: Shape,
    Line: Shape,
    Path: Shape,
    Polygon: Shape,
    Polyline: Shape,
    Rect: Shape,
  };
});

function openTag(html: string, testID: string): string {
  const match = new RegExp(`<button[^>]*data-testid="${testID}"[^>]*>`).exec(html);
  expect(match?.[0]).toBeDefined();
  return match?.[0] ?? '';
}

function renderRiderRating(overrides: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    createElement(RatingSheet, {
      title: 'Rate your driver',
      commentPlaceholder: 'What should we know about the ride?',
      testIDPrefix: 'rider-rating',
      onSubmit: () => true,
      ...overrides,
    }),
  );
}

describe('rider rating helper contract', () => {
  it('accepts only integer scores from 1 through 5', () => {
    expect(RATING_SCORES).toEqual([1, 2, 3, 4, 5]);
    for (const score of RATING_SCORES) {
      expect(isValidRatingScore(score)).toBe(true);
    }
    for (const score of [0, 6, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY, '5', undefined, null]) {
      expect(isValidRatingScore(score)).toBe(false);
    }
  });

  it('omits empty or whitespace-only comments and trims provided ones', () => {
    expect(normalizeRatingComment(undefined)).toBeUndefined();
    expect(normalizeRatingComment('')).toBeUndefined();
    expect(normalizeRatingComment('   ')).toBeUndefined();
    expect(normalizeRatingComment('  Great ride  ')).toBe('Great ride');
    expect(ratingRequestBody(4)).toEqual({ score: 4 });
    expect(ratingRequestBody(4, '')).toEqual({ score: 4 });
    expect(ratingRequestBody(4, '  ')).toEqual({ score: 4 });
    expect(ratingRequestBody(4, '  Great ride  ')).toEqual({ score: 4, comment: 'Great ride' });
  });

  it('blocks submit while in flight, after submission, or without a valid score', () => {
    expect(canSubmitRating(5, false, false)).toBe(true);
    expect(canSubmitRating(undefined, false, false)).toBe(false);
    expect(canSubmitRating(0, false, false)).toBe(false);
    expect(canSubmitRating(6, false, false)).toBe(false);
    expect(canSubmitRating(5, true, false)).toBe(false);
    expect(canSubmitRating(5, false, true)).toBe(false);

    const gate = createRatingSubmitGate();
    expect(gate.tryLock()).toBe(true);
    expect(gate.tryLock()).toBe(false);
    gate.release();
    expect(gate.tryLock()).toBe(true);
    gate.release();
  });

  it('maps the rider rating prefix to the committed e2e selectors', () => {
    const ids = resolveRatingTestIDs('rider-rating', undefined);
    expect(ids).toEqual({
      root: 'rider-rating',
      scorePrefix: 'rider-rating',
      comment: 'rider-rating-comment',
      submit: 'rider-rating-submit',
      submitted: 'rider-rating-submitted',
      error: 'rider-rating-error',
    });
    expect(RATING_SCORES.map((score) => ratingScoreTestID(ids, score))).toEqual([
      'rider-rating-score-1',
      'rider-rating-score-2',
      'rider-rating-score-3',
      'rider-rating-score-4',
      'rider-rating-score-5',
    ]);
  });

  it('sends the shared rate payload through the rider rate endpoint', async () => {
    class RecordingApi extends RiderApi {
      readonly calls: Array<{ id: string; args: CallArgs }> = [];
      override async call<T>(operation: OperationDescriptor<T>, args: CallArgs = {}): Promise<T> {
        this.calls.push({ id: operation.id, args });
        return {} as T;
      }
    }
    const api = new RecordingApi();

    await api.rate('ride-1', ratingRequestBody(4, '  Great ride  '), 'idem-rate-1');
    await api.rate('ride-1', ratingRequestBody(5, '   '), 'idem-rate-2');

    expect(api.calls).toEqual([
      {
        id: 'postRidesByIdRate',
        args: {
          body: { score: 4, comment: 'Great ride' },
          path: { id: 'ride-1' },
          headers: { 'Idempotency-Key': 'idem-rate-1' },
        },
      },
      {
        id: 'postRidesByIdRate',
        args: {
          body: { score: 5 },
          path: { id: 'ride-1' },
          headers: { 'Idempotency-Key': 'idem-rate-2' },
        },
      },
    ]);
  });
});

describe('rider shared RatingSheet wiring', () => {
  it('renders rider selectors with no default score and a disabled submit', () => {
    const html = renderRiderRating();
    expect(html).toContain('data-testid="rider-rating"');
    expect(html).toContain('Rate your driver');
    expect(html).toContain('TRIP RATING');
    expect(html).toContain('Optional comment');
    expect(html).toContain('What should we know about the ride?');
    expect(html).toContain('data-testid="rider-rating-comment"');
    for (const score of [1, 2, 3, 4, 5]) {
      const tag = openTag(html, `rider-rating-score-${String(score)}`);
      expect(tag).toContain('data-selected="false"');
      expect(tag).toContain('data-disabled="false"');
    }
    expect(openTag(html, 'rider-rating-submit')).toContain('data-disabled="true"');
    expect(html).not.toContain('rider-rating-submitted');
    expect(html).not.toContain('rider-rating-error');
  });

  it('shows the rider error slot and keeps the form retryable', () => {
    const html = renderRiderRating({ error: 'Rating could not be submitted. Please try again.' });
    expect(html).toContain('data-testid="rider-rating-error"');
    expect(html).toContain('Rating could not be submitted. Please try again.');
    expect(html).toContain('data-testid="rider-rating-submit"');
    expect(html).not.toContain('rider-rating-submitted');
  });

  it('renders the submitted live region when the rider has already rated', () => {
    const html = renderRiderRating({ submitted: true });
    expect(html).toContain('data-testid="rider-rating-submitted"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('Rating submitted');
    expect(html).not.toContain('data-testid="rider-rating-submit"');
    expect(html).not.toContain('data-testid="rider-rating-comment"');
  });
});
