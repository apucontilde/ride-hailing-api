import { readFileSync } from 'node:fs';
import { URL as NodeURL, fileURLToPath } from 'node:url';
import * as ReactRuntime from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import HomeScreen from '../src/features/home/HomeScreen';
import { ItineraryEditorSheet } from '../src/features/home/ItineraryEditorSheet';
import { RIDE_MAX_STOPS } from '../src/features/ride/itinerary';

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
const PICKUP = { lat: 40.7128, lng: -74.006, label: 'Pickup Plaza' };
const DESTINATION = { lat: 40.758, lng: -73.9855, label: 'Destination Plaza' };
const STOP_ONE = { lat: 40.73, lng: -73.99, label: 'Transit Center' };
const STOP_TWO = { lat: 40.74, lng: -73.98, label: 'Museum' };

function render(node: React.ReactNode): string {
  return renderToStaticMarkup(
    createElement(TokenProvider, {
      mode: 'rider',
      appearance: 'light',
      children: node,
    }),
  );
}

function renderHome(overrides: Partial<Parameters<typeof HomeScreen>[0]> = {}): string {
  return render(createElement(HomeScreen, {
    pickup: PICKUP,
    dropoff: DESTINATION,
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
    onAddStop: NOOP,
    onRemoveStop: NOOP,
    onSwap: NOOP,
    ...overrides,
  }));
}

function renderEditor(
  overrides: Partial<Parameters<typeof ItineraryEditorSheet>[0]> = {},
): string {
  return render(createElement(ItineraryEditorSheet, {
    pickup: PICKUP,
    stops: [STOP_ONE, STOP_TWO],
    destination: DESTINATION,
    loading: false,
    quoteError: undefined,
    onClose: NOOP,
    onAddStop: NOOP,
    onChangeDestination: NOOP,
    onRemoveStop: NOOP,
    onMoveStop: NOOP,
    onRetryQuote: NOOP,
    ...overrides,
  }));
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

function hasTestID(html: string, testID: string): boolean {
  return parseTags(html).some((tag) => tag.attrs['data-testid'] === testID);
}

function findTag(html: string, testID: string): ParsedTag {
  const tag = parseTags(html).find((candidate) => candidate.attrs['data-testid'] === testID);
  expect(tag, `missing testID ${testID}`).toBeDefined();
  return tag as ParsedTag;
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

describe('Home destination wording and gated Add stop', () => {
  it('uses Destination copy and keeps stable testIDs', () => {
    const html = renderHome({ stops: [STOP_ONE] });
    expect(html).toContain('Destination');
    expect(html).not.toMatch(/Dropoff|Drop-off|drop-off/);
    expect(findTag(html, 'rider-dropoff')).toBeDefined();
    expect(html).toContain('Swap pickup and destination');
    expect(html).toContain('data-testid="rider-stop-add"');
    expect(html).not.toContain('rider-stop-reorder');
  });

  it('hides stops and Add stop while destination is missing, preserving hidden stops on restore', () => {
    const withoutDestination = renderHome({ dropoff: null, stops: [STOP_ONE, STOP_TWO] });
    expect(hasTestID(withoutDestination, 'rider-stops')).toBe(false);
    expect(hasTestID(withoutDestination, 'rider-stop-add')).toBe(false);
    expect(withoutDestination).not.toContain('Transit Center');

    const restored = renderHome({ dropoff: DESTINATION, stops: [STOP_ONE, STOP_TWO] });
    expect(hasTestID(restored, 'rider-stops')).toBe(true);
    expect(hasTestID(restored, 'rider-stop-add')).toBe(true);
    expect(restored).toContain('Transit Center');
    expect(restored).toContain('Museum');
  });

  it('disables Add stop at the cap and disables Confirm ride while the editor is open', () => {
    const atCap = renderHome({
      stops: Array.from({ length: RIDE_MAX_STOPS }, (_, index) => ({
        lat: 1 + index,
        lng: 2,
        label: `Stop place ${index + 1}`,
      })),
    });
    expect(findTag(atCap, 'rider-stop-add').attrs['data-disabled']).toBe('true');

    const editorOpen = renderHome({ itineraryEditorOpen: true });
    expect(findTag(editorOpen, 'rider-request').attrs['data-disabled']).toBe('true');
    const hiddenWrapper = parseTags(editorOpen).find(
      (tag) => tag.attrs['data-important-for-accessibility'] === 'no-hide-descendants',
    );
    expect(hiddenWrapper?.attrs['aria-hidden']).toBe('true');
  });
});

describe('Itinerary editor composition', () => {
  it('shows pickup, ordered stops, move/remove controls, destination last and add/change actions', () => {
    const html = renderEditor();
    for (const testID of [
      'rider-itinerary-editor',
      'rider-itinerary-editor-close',
      'rider-itinerary-editor-stops',
      'rider-itinerary-editor-stop-0',
      'rider-itinerary-editor-stop-1',
      'rider-itinerary-editor-move-up-0',
      'rider-itinerary-editor-move-down-0',
      'rider-itinerary-editor-remove-0',
      'rider-itinerary-editor-move-up-1',
      'rider-itinerary-editor-move-down-1',
      'rider-itinerary-editor-remove-1',
      'rider-itinerary-editor-add-stop',
      'rider-itinerary-editor-destination',
      'rider-itinerary-editor-change-destination',
    ]) {
      expect(hasTestID(html, testID), testID).toBe(true);
    }
    expect(html.indexOf('rider-itinerary-editor-stops'))
      .toBeLessThan(html.indexOf('rider-itinerary-editor-destination'));
    expect(innerMarkup(html, 'rider-itinerary-editor-destination')).toContain('Destination');
    expect(html).toContain('Destination Plaza');
    expect(html.indexOf('Destination Plaza'))
      .toBeGreaterThan(html.indexOf('rider-itinerary-editor-stops'));

    const stopZero = findTag(html, 'rider-itinerary-editor-stop-0');
    expect(stopZero.attrs['aria-label']).toBe('Stop 1: Transit Center');
    expect(findTag(html, 'rider-itinerary-editor-move-up-0').attrs['aria-label'])
      .toBe('Move stop 1 up');
    expect(innerMarkup(html, 'rider-itinerary-editor-move-up-0')).toContain('Move up');
    expect(findTag(html, 'rider-itinerary-editor-move-up-0').attrs['data-disabled']).toBe('true');
    expect(findTag(html, 'rider-itinerary-editor-move-down-0').attrs['data-disabled']).toBe('false');
    expect(findTag(html, 'rider-itinerary-editor-move-up-1').attrs['data-disabled']).toBe('false');
    expect(findTag(html, 'rider-itinerary-editor-move-down-1').attrs['data-disabled']).toBe('true');
    expect(findTag(html, 'rider-itinerary-editor-move-down-1').attrs['aria-label'])
      .toBe('Move stop 2 down');
    expect(findTag(html, 'rider-itinerary-editor-remove-0').attrs['aria-label'])
      .toBe('Remove stop 1');
    expect(innerMarkup(html, 'rider-itinerary-editor-remove-0')).toContain('Remove');
  });

  it('shows empty-stop destination view without fake stop rows and disables Add stop at cap', () => {
    const empty = renderEditor({ stops: [] });
    expect(hasTestID(empty, 'rider-itinerary-editor-stop-0')).toBe(false);
    expect(hasTestID(empty, 'rider-itinerary-editor-add-stop')).toBe(true);
    expect(hasTestID(empty, 'rider-itinerary-editor-change-destination')).toBe(true);
    expect(empty).toContain('Destination Plaza');

    const atCap = renderEditor({
      stops: Array.from({ length: RIDE_MAX_STOPS }, (_, index) => ({
        lat: 1 + index,
        lng: 2,
        label: `Stop place ${index + 1}`,
      })),
    });
    expect(findTag(atCap, 'rider-itinerary-editor-add-stop').attrs['data-disabled']).toBe('true');
    expect(findTag(atCap, 'rider-itinerary-editor-move-up-7').attrs['data-disabled']).toBe('false');
    expect(findTag(atCap, 'rider-itinerary-editor-move-down-7').attrs['data-disabled']).toBe('true');
  });

  it('shows Choose pickup placeholder when pickup is null and allows editing with destination only', () => {
    const html = renderEditor({ pickup: null });
    expect(html).toContain('Choose pickup');
    expect(hasTestID(html, 'rider-itinerary-editor')).toBe(true);
    expect(findTag(html, 'rider-itinerary-editor-add-stop').attrs['data-disabled']).toBe('false');
  });

  it('renders inline quote loading and error/retry honesty inside the editor footer', () => {
    const loading = renderEditor({ loading: true });
    expect(loading).toContain('Updating quote…');
    expect(hasTestID(loading, 'rider-route-retry')).toBe(false);

    const failed = renderEditor({ quoteError: 'Route unavailable.' });
    expect(failed).toContain('Route unavailable.');
    expect(hasTestID(failed, 'rider-route-retry')).toBe(true);
    expect(findTag(failed, 'rider-route-retry').attrs['aria-label']).toBe('Retry');
  });

  it('keeps close/backdrop affordances without rolling back applied edits', () => {
    const html = renderEditor();
    expect(hasTestID(html, 'rider-itinerary-editor-close')).toBe(true);
    const backdrop = parseTags(html).find(
      (tag) => tag.attrs['aria-label'] === 'Close itinerary editor',
    );
    expect(backdrop?.attrs['role']).toBe('button');
    expect(findTag(html, 'rider-itinerary-editor').attrs['data-style-z-index']).toBe('20');
  });

  it('flex-shrinks the sheet inside the KAV instead of capping from full window height', () => {
    const html = renderEditor({ stops: [STOP_ONE, STOP_TWO] });
    const tags = parseTags(html);
    expect(html).not.toContain('data-style-max-height="780"');
    const kav = tags.find(
      (tag) => tag.attrs['data-keyboard-avoiding'] === 'true'
        && tag.attrs['data-style-max-height'] === '94%',
    );
    expect(kav).toBeDefined();
    expect(kav?.attrs['data-style-flex-shrink']).toBe('1');
    expect(kav?.attrs['data-style-min-height']).toBe('0');
    const scroll = tags.find((tag) => tag.attrs['data-scroll'] === 'true');
    expect(scroll?.attrs['data-style-flex-shrink']).toBe('1');
    expect(scroll?.attrs['data-style-min-height']).toBe('0');
  });
});

describe('App-owned itinerary editor/search-origin contract', () => {
  const appSource = readFileSync(
    fileURLToPath(new NodeURL('../App.tsx', import.meta.url)),
    'utf8',
  );

  it('keeps editor/search-origin state in App with immediate edits and destination gating', () => {
    expect(appSource).toContain("type SearchOrigin");
    expect(appSource).toContain("'editor-add-stop'");
    expect(appSource).toContain("'editor-change-destination'");
    expect(appSource).toContain("'trip-destination'");
    expect(appSource).toContain('const [itineraryEditorOpen, setItineraryEditorOpen] = useState(false)');
    expect(appSource).toContain('onAddStop={openItineraryEditor}');
    expect(appSource).toContain('ItineraryEditorSheet');
    expect(appSource).toContain('moveStop(current, index, direction)');
    expect(appSource).not.toContain('reorderStop');
    expect(appSource).not.toContain('onReorderStop');
  });

  it('guards editor/confirmation exclusivity and keeps hidden stops across clear destination', () => {
    expect(appSource).toContain('if (itineraryEditorOpen || requestConfirmRef.current !== undefined) return;');
    expect(appSource).toContain('if (dropoff === null || requestConfirm !== undefined || requestConfirmRef.current !== undefined)');
    const clearStart = appSource.indexOf('const handleClearDropoff = useCallback');
    const clearEnd = appSource.indexOf('}, []);', clearStart);
    const clearHandler = clearStart >= 0 && clearEnd > clearStart
      ? appSource.slice(clearStart, clearEnd + '}, []);'.length)
      : '';
    expect(clearHandler).toContain('setItineraryEditorOpen(false)');
    expect(clearHandler).toContain('setDropoff(null)');
    expect(clearHandler).not.toContain('setIntermediateStops');
    const addBranch = /if \(origin === 'editor-add-stop'\) \{[\s\S]*?\n\s{4}\}/.exec(appSource)?.[0] ?? '';
    expect(addBranch).toContain('addStop(current, selected)');
    expect(addBranch).toContain('setItineraryEditorOpen(dropoffRef.current !== null)');
    const changeBranch = /if \(origin === 'editor-change-destination'\) \{[\s\S]*?\n\s{4}\}/.exec(appSource)?.[0] ?? '';
    expect(changeBranch).toContain('dropoffRef.current = selected');
    expect(changeBranch).toContain('setItineraryEditorOpen(true)');
    expect(changeBranch).not.toContain('setIntermediateStops');
  });
});
