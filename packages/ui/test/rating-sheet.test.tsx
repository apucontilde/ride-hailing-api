import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { RatingSheet, type RatingSheetProps } from '../src/components/RatingSheet';

vi.mock('../src/icons/Icon', async () => {
  const React = await import('react');
  return {
    ICON_NAMES: ['alert-circle', 'check', 'refresh', 'star'],
    Icon: ({ name }: { name?: string }) =>
      React.createElement('span', { 'data-icon': name }),
  };
});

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
  return { View, Text, Pressable, TextInput, Platform: { OS: 'web' } };
});

const baseProps: RatingSheetProps = {
  title: 'Rate this trip',
  testIDPrefix: 'trip-rating',
  onSubmit: () => true,
};

function renderRating(overrides: Partial<RatingSheetProps> = {}): string {
  return renderToStaticMarkup(<RatingSheet {...baseProps} {...overrides} />);
}

function openTag(html: string, testID: string): string {
  const match = new RegExp(`<button[^>]*data-testid="${testID}"[^>]*>`).exec(html);
  expect(match?.[0]).toBeDefined();
  return match?.[0] ?? '';
}

describe('shared RatingSheet component states', () => {
  it('starts with no score, an eyebrow, all selectors, and a disabled submit', () => {
    const html = renderRating();
    expect(html).toContain('data-testid="trip-rating"');
    expect(html).toContain('TRIP RATING');
    expect(html).toContain('Rate this trip');
    expect(html).toContain('Optional comment');
    expect(html).toContain('What should we know?');
    expect(html).toContain('Submit rating');
    expect(html).toContain('data-testid="trip-rating-comment"');
    for (const score of [1, 2, 3, 4, 5]) {
      const tag = openTag(html, `trip-rating-score-${String(score)}`);
      expect(tag).toContain(`aria-label="${String(score)} of 5 stars"`);
      expect(tag).toContain('data-selected="false"');
      expect(tag).toContain('data-disabled="false"');
    }
    expect(openTag(html, 'trip-rating-submit')).toContain('data-disabled="true"');
    expect(html).not.toContain('trip-rating-submitted');
    expect(html).not.toContain('trip-rating-error');
  });

  it('locks the controls and switches to busy copy while submitting', () => {
    const html = renderRating({ busy: true, busyLabel: 'Sending…' });
    expect(html).toContain('Sending…');
    expect(openTag(html, 'trip-rating-submit')).toContain('data-disabled="true"');
    for (const score of [1, 2, 3, 4, 5]) {
      expect(openTag(html, `trip-rating-score-${String(score)}`)).toContain(
        'data-disabled="true"',
      );
    }
    expect(html).toMatch(/<input[^>]*data-testid="trip-rating-comment"[^>]*disabled=""/);
  });

  it('keeps the form retryable and shows the error slot on failure', () => {
    const html = renderRating({
      error: 'Rating could not be submitted. Please try again.',
      testIDs: { error: 'trip-rating-error' },
    });
    expect(html).toContain('Rating could not be submitted. Please try again.');
    expect(html).toContain('data-testid="trip-rating-error"');
    expect(html).toContain('data-testid="trip-rating-submit"');
    expect(html).toContain('data-testid="trip-rating-comment"');
    expect(html).not.toContain('trip-rating-submitted');
  });

  it('shows the submitted live region and locks the form', () => {
    for (const state of [
      { submitted: true, submittedLabel: 'Thanks for rating' },
      { submittedScore: 4 },
    ]) {
      const html = renderRating(state);
      expect(html).toContain('data-testid="trip-rating-submitted"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain(
        'submittedLabel' in state ? 'Thanks for rating' : 'Rating submitted',
      );
      expect(html).not.toContain('data-testid="trip-rating-submit"');
      expect(html).not.toContain('data-testid="trip-rating-score-1"');
      expect(html).not.toContain('data-testid="trip-rating-comment"');
    }
  });
});

describe('shared RatingSheet selector and copy props', () => {
  it('preserves an explicit non-uniform selector mapping without a prefix', () => {
    const html = renderRating({
      testIDPrefix: undefined,
      testIDs: {
        scorePrefix: 'trip-rate',
        comment: 'trip-rate-comment',
        submit: 'trip-rate-submit',
        submitted: 'trip-rating-submitted',
        error: 'trip-rating-error',
      },
      error: 'Retry rating.',
    });
    expect(html).not.toContain('data-testid="undefined"');
    expect(html).toContain('data-testid="trip-rate-score-1"');
    expect(html).toContain('data-testid="trip-rate-score-5"');
    expect(html).toContain('data-testid="trip-rate-comment"');
    expect(html).toContain('data-testid="trip-rate-submit"');
    expect(html).toContain('data-testid="trip-rating-error"');

    const submitted = renderRating({
      testIDPrefix: undefined,
      testIDs: {
        scorePrefix: 'trip-rate',
        submitted: 'trip-rating-submitted',
      },
      submitted: true,
    });
    expect(submitted).toContain('data-testid="trip-rating-submitted"');
  });

  it('renders every role-neutral copy prop from the caller', () => {
    const html = renderRating({
      title: 'Rate the host',
      eyebrow: 'YOUR RATING',
      commentLabel: 'Leave a note',
      commentPlaceholder: 'Anything to add?',
      submitLabel: 'Send rating',
      scoreAccessibilityLabel: (score) => `Select ${String(score)} stars`,
    });
    expect(html).toContain('YOUR RATING');
    expect(html).toContain('Rate the host');
    expect(html).toContain('Leave a note');
    expect(html).toContain('Anything to add?');
    expect(html).toContain('Send rating');
    expect(html).toContain('aria-label="Select 3 stars"');
  });

  it('accepts density, textScale, and mode without role branching', () => {
    const html = renderRating({
      density: 'comfortable',
      textScale: 2,
      mode: 'driver',
    });
    expect(html).toContain('data-testid="trip-rating"');
    expect(html).toContain('Submit rating');
  });
});
