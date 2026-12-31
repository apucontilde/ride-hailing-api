import * as ReactRuntime from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import HomeScreen from '../src/features/home/HomeScreen';
import type { NearbyDriversState } from '../src/features/home/useNearbyDrivers';

(globalThis as { React?: typeof ReactRuntime }).React = ReactRuntime;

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

vi.mock('react-native', async () => await import('./react-native-mock'));

vi.mock('../src/features/map/MapView', async () => {
  const React = await import('react');
  return {
    default: (props: Record<string, unknown>) => {
      const { testID } = props;
      return React.createElement('div', { 'data-testid': testID });
    },
  };
});

const NOOP = () => undefined;
const READY_ROUTE = { status: 'ready' as const, coordinates: [] };

function renderHome(overrides: Partial<Parameters<typeof HomeScreen>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(
      TokenProvider,
      {
        mode: 'rider',
        appearance: 'light',
        children: createElement(HomeScreen, {
          pickup: { lat: 40.7128, lng: -74.006, label: 'Pickup Plaza' },
          dropoff: { lat: 40.758, lng: -73.9855, label: 'Destination Plaza' },
          stops: [],
          routeState: READY_ROUTE,
          estimates: [],
          currency: 'USD',
          etaSeconds: undefined,
          selectedTier: undefined,
          loading: false,
          quoteError: undefined,
          requestBusy: false,
          onPickupPress: NOOP,
          onDropoffPress: NOOP,
          onSelectTier: NOOP,
          onRetryQuote: NOOP,
          onReview: NOOP,
          onRetryNearbyDrivers: NOOP,
          ...overrides,
        }),
      },
    ),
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
    while ((attrMatch = attrRe.exec(match[2] ?? '')) !== null) {
      attrs[attrMatch[1] ?? ''] = (attrMatch[2] ?? '')
        .replaceAll('&quot;', '"')
        .replaceAll('&amp;', '&')
        .replaceAll('&#x27;', "'");
    }
    tags.push({ tag: match[1] ?? '', attrs });
  }
  return tags;
}

function innerMarkup(html: string, testID: string): string {
  const escaped = testID.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(
    `data-testid="${escaped}"[^>]*>(.*?)</(?:div|span|button)>`,
    's',
  ).exec(html);
  expect(match?.[1], `missing inner markup for ${testID}`).toBeDefined();
  return match?.[1] ?? '';
}

function findTag(html: string, testID: string): ParsedTag {
  const tag = parseTags(html).find((candidate) => candidate.attrs['data-testid'] === testID);
  expect(tag, `missing testID ${testID}`).toBeDefined();
  return tag as ParsedTag;
}

const READY_STATE: NearbyDriversState = {
  status: 'ready',
  count: 3,
  error: undefined,
  refreshInSeconds: 8,
};

describe('production HomeScreen nearby-drivers notice', () => {
  it('renders one row: notice + icon-only refresh + zero-padded timer', () => {
    const html = renderHome({ nearbyDrivers: READY_STATE });
    const root = findTag(html, 'rider-nearby-drivers');
    expect(root.attrs['data-style-flex-direction']).toBe('row');
    expect(root.attrs['data-style-align-items']).toBe('center');
    expect(root.attrs['data-style-justify-content']).toBe('space-between');
    expect(html).toContain('Nearby drivers available');
    expect(html).not.toMatch(/3 nearby drivers/);

    const retry = findTag(html, 'rider-nearby-drivers-retry');
    expect(retry.tag).toBe('button');
    expect(retry.attrs['aria-label']).toBe('Refresh nearby drivers');
    expect(retry.attrs['aria-description']).toBe(
      'Refreshes nearby drivers. Automatic refresh runs every 10 seconds.',
    );
    expect(retry.attrs['data-busy']).toBe('false');
    expect(retry.attrs['data-disabled']).toBe('false');
    expect(Number(retry.attrs['data-style-min-height'])).toBeGreaterThanOrEqual(48);
    expect(Number(retry.attrs['data-style-min-width'])).toBeGreaterThanOrEqual(48);
    const retryMarkup = innerMarkup(html, 'rider-nearby-drivers-retry');
    expect(retryMarkup).not.toContain('Retry');
    expect(parseTags(html).some(
      (tag) => tag.tag === 'button' && tag.attrs['aria-label'] === 'Retry',
    )).toBe(false);
    expect(html).not.toMatch(/>\s*Retry\s*</);

    const timer = findTag(html, 'rider-nearby-drivers-timer');
    expect(timer.tag).toBe('span');
    expect(timer.attrs['data-style-flex-direction']).toBeUndefined();
    expect(innerMarkup(html, 'rider-nearby-drivers-timer')).toBe('08s');
    expect(Number(timer.attrs['data-style-font-size'])).toBeLessThanOrEqual(14);
    expect(timer.attrs['data-style-font-weight']).toBe('700');
    expect(timer.attrs['data-style-letter-spacing']).toBeDefined();
    expect(timer.attrs['data-accessibility-elements-hidden']).toBe('true');
    expect(timer.attrs['data-important-for-accessibility']).toBe('no');
    expect(timer.attrs['aria-live']).toBeUndefined();
  });

  it('renders the zero-count copy and loading copy with busy state', () => {
    const zero = renderHome({
      nearbyDrivers: { status: 'ready', count: 0, error: undefined, refreshInSeconds: 10 },
    });
    expect(zero).toContain('No nearby drivers');
    expect(zero).not.toContain('Nearby drivers available');

    const loading = renderHome({
      nearbyDrivers: { status: 'loading', count: undefined, error: undefined, refreshInSeconds: 10 },
    });
    expect(loading).toContain('Loading nearby drivers…');
    expect(findTag(loading, 'rider-nearby-drivers-retry').attrs['data-busy']).toBe('true');
    expect(findTag(loading, 'rider-nearby-drivers-retry').attrs['data-disabled']).toBe('false');
    expect(innerMarkup(loading, 'rider-nearby-drivers-timer')).toBe('10s');
  });

  it('renders error copy verbatim as plain polite notice beside the control', () => {
    const html = renderHome({
      nearbyDrivers: {
        status: 'error',
        count: undefined,
        error: 'Nearby lookup failed.',
        refreshInSeconds: 3,
      },
    });
    expect(html).toContain('Nearby lookup failed.');
    const notice = parseTags(html).find((tag) => tag.attrs['aria-live'] === 'polite'
      && tag.tag === 'span');
    expect(notice?.attrs['aria-live']).toBe('polite');
    expect(html).not.toContain('ErrorRow');
    const retry = findTag(html, 'rider-nearby-drivers-retry');
    expect(retry.attrs['aria-label']).toBe('Refresh nearby drivers');
    expect(innerMarkup(html, 'rider-nearby-drivers-timer')).toBe('03s');
    expect(html).not.toMatch(/>\s*Retry\s*</);
    expect(parseTags(html).some(
      (tag) => tag.tag === 'button' && tag.attrs['aria-label'] === 'Retry',
    )).toBe(false);

    const fallback = renderHome({
      nearbyDrivers: { status: 'error', count: undefined, error: undefined, refreshInSeconds: 0 },
    });
    expect(fallback).toContain('Nearby drivers unavailable');
    expect(innerMarkup(fallback, 'rider-nearby-drivers-timer')).toBe('00s');
  });

  it('renders a disabled icon-only control when the retry callback is absent and hides row without pickup', () => {
    const html = renderHome({ onRetryNearbyDrivers: undefined, nearbyDrivers: READY_STATE });
    const retry = findTag(html, 'rider-nearby-drivers-retry');
    expect(retry.attrs['data-disabled']).toBe('true');
    expect(retry.attrs['aria-label']).toBe('Refresh nearby drivers');
    expect(html).not.toMatch(/>\s*Retry\s*</);

    const noPickup = renderHome({
      pickup: null,
      nearbyDrivers: READY_STATE,
      onRetryNearbyDrivers: NOOP,
    });
    expect(parseTags(noPickup).some((tag) => tag.attrs['data-testid'] === 'rider-nearby-drivers'))
      .toBe(false);
  });

  it('renders a request error notice on Home after terminal dispatch', () => {
    const html = renderHome({ requestError: 'No driver available' });
    expect(findTag(html, 'rider-request-error')).toBeDefined();
    expect(html).toContain('No driver available');
    expect(renderHome({ requestError: undefined })).not.toContain('data-testid="rider-request-error"');
  });
});
