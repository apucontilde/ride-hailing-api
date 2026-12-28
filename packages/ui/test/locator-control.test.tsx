import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LocatorControl, type LocatorControlCopy } from '../src/components/LocatorControl';

vi.mock('../src/icons/Icon', async () => {
  const React = await import('react');
  return {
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
    accessibilityHint?: string;
    accessibilityValue?: { text?: string };
    accessibilityState?: { selected?: boolean; busy?: boolean; disabled?: boolean };
    disabled?: boolean;
  }
  const Pressable = ({
    children,
    testID,
    accessibilityLabel,
    accessibilityHint,
    accessibilityValue,
    accessibilityState,
    disabled,
  }: MockProps) =>
    React.createElement(
      'button',
      {
        'data-testid': testID,
        'aria-label': accessibilityLabel,
        'data-hint': accessibilityHint,
        'data-value': accessibilityValue?.text,
        'data-selected': accessibilityState?.selected ? 'true' : 'false',
        'data-busy': accessibilityState?.busy ? 'true' : 'false',
        'data-disabled': disabled ? 'true' : 'false',
        disabled: Boolean(disabled),
      },
      children,
    );
  return { Pressable };
});

const READY: LocatorControlCopy = {
  label: 'Center on current location',
  hint: 'Centers the map on your current location.',
  icon: 'map-pin',
  selected: false,
  busy: false,
  unavailable: false,
};

function render(copy: Partial<LocatorControlCopy> = {}, testID = 'role-map-locator'): string {
  return renderToStaticMarkup(
    <LocatorControl testID={testID} copy={{ ...READY, ...copy }} onPress={() => undefined} />,
  );
}

function openTag(html: string): string {
  const match = /<button[^>]*>/.exec(html);
  expect(match?.[0]).toBeDefined();
  return match?.[0] ?? '';
}

describe('shared LocatorControl primitive', () => {
  it('passes caller labels, testID and accessibility state from props', () => {
    const html = render({ selected: true }, 'rider-map-locator');
    const tag = openTag(html);
    expect(tag).toContain('data-testid="rider-map-locator"');
    expect(tag).toContain('aria-label="Center on current location"');
    expect(tag).toContain('data-hint="Centers the map on your current location."');
    expect(tag).toContain('data-selected="true"');
    expect(tag).toContain('data-value="selected"');
    expect(tag).not.toContain('disabled=""');
    expect(html).toContain('data-icon="map-pin"');
  });

  it('uses the route icon for the next whole-trip action and caller testID', () => {
    const html = render(
      {
        label: 'Show whole trip',
        hint: 'Frames the whole trip on the map.',
        icon: 'route',
        selected: true,
      },
      'driver-map-locator',
    );
    expect(openTag(html)).toContain('data-testid="driver-map-locator"');
    expect(openTag(html)).toContain('aria-label="Show whole trip"');
    expect(html).toContain('data-icon="route"');
  });

  it('disables itself and reports busy while locating', () => {
    const html = render({
      label: 'Locating current location…',
      hint: 'Waiting for location permission and a current fix.',
      icon: 'refresh',
      busy: true,
    });
    const tag = openTag(html);
    expect(tag).toContain('data-busy="true"');
    expect(tag).toContain('data-disabled="true"');
    expect(tag).toContain('aria-label="Locating current location…"');
  });

  it('keeps an honest unavailable state without inventing a selected focus', () => {
    const html = render({
      label: 'Location unavailable',
      hint: 'No current location is available.',
      icon: 'alert-circle',
      unavailable: true,
    });
    const tag = openTag(html);
    expect(tag).toContain('data-value="unavailable"');
    expect(tag).toContain('data-selected="false"');
    expect(tag).toContain('aria-label="Location unavailable"');
  });
});
