import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import { cancelledTripResetState } from '../src/core/cancellation';
import { completedTripResetState } from '../src/core/tripExit';
import {
  DRIVER_VEHICLE_TYPES,
  draftFromVehicle,
  emptyDriverVehicleDraft,
  type DriverVehicle,
  type DriverVehicleDraft,
} from '../src/core/vehicle';
import { DriverAppMenu, type DriverSection } from '../src/features/menu/AppMenu';
import { ProfileScreen } from '../src/features/profile/ProfileScreen';
import {
  VehicleScreenView,
  type VehicleScreenViewProps,
} from '../src/features/vehicle/VehicleScreen';

(globalThis as { React?: typeof React }).React = React;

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
    accessibilityHint?: string;
    accessibilityLiveRegion?: string;
    accessibilityState?: { selected?: boolean; disabled?: boolean };
    disabled?: boolean;
    editable?: boolean;
    value?: string;
    placeholder?: string;
    style?: StyleValue;
    [key: string]: unknown;
  }

  const baseAttrs = (props: MockProps): Record<string, unknown> => ({
    ...styleAttrs(props.style),
    ...(props.testID ? { 'data-testid': props.testID } : {}),
    ...(props.accessibilityLabel ? { 'aria-label': props.accessibilityLabel } : {}),
    ...(props.accessibilityRole ? { role: props.accessibilityRole } : {}),
    ...(props.accessibilityHint ? { 'aria-description': props.accessibilityHint } : {}),
    ...(props.accessibilityLiveRegion ? { 'aria-live': props.accessibilityLiveRegion } : {}),
    ...(props.accessibilityState?.selected !== undefined
      ? { 'data-selected': String(Boolean(props.accessibilityState.selected)) }
      : {}),
    ...(props.disabled !== undefined ? { 'data-disabled': String(Boolean(props.disabled)) } : {}),
  });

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
    React.createElement('div', baseAttrs(props), children);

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

const VEHICLE: DriverVehicle = {
  id: 'vehicle-1',
  make: 'Toyota',
  model: 'Camry',
  color: 'White',
  year: 2020,
  plateNumber: 'ABC123',
  vehicleType: 'sedan',
  version: 1,
};

function renderView(overrides: Partial<VehicleScreenViewProps> = {}): string {
  const props: VehicleScreenViewProps = {
    vehicle: VEHICLE,
    draft: draftFromVehicle(VEHICLE),
    loading: false,
    loaded: true,
    saving: false,
    saved: false,
    staleConflict: false,
    onChange: () => undefined,
    onSelectType: () => undefined,
    onSave: () => undefined,
    onRetry: () => undefined,
    ...overrides,
  };
  return renderToStaticMarkup(
    <TokenProvider mode="driver" appearance="dark">
      <VehicleScreenView {...props} />
    </TokenProvider>,
  );
}

function renderMenu(section: DriverSection): string {
  return renderToStaticMarkup(
    <TokenProvider mode="driver" appearance="dark">
      <DriverAppMenu
        open
        stage="none"
        section={section}
        appearancePreference="system"
        onClose={() => undefined}
        onNavigate={() => undefined}
        onAppearanceChange={() => undefined}
        onSignOut={() => undefined}
      />
    </TokenProvider>,
  );
}

function openingTag(html: string, testID: string): string {
  const match = new RegExp(`<[^>]*data-testid="${testID}"[^>]*>`).exec(html);
  expect(match?.[0], `missing ${testID}`).toBeDefined();
  return match?.[0] ?? '';
}

function inputValue(html: string, testID: string): string | undefined {
  const match = new RegExp(`<input[^>]*data-testid="${testID}"[^>]*>`).exec(html);
  const value = /value="([^"]*)"/.exec(match?.[0] ?? '');
  return value?.[1];
}

describe('driver vehicle screen states', () => {
  it('renders the loaded vehicle with title, eyebrow, fields, all seven types, selected state and 56px targets', () => {
    const html = renderView();
    expect(html).toContain('data-testid="driver-vehicle"');
    expect(html).toContain('DRIVER VEHICLE');
    expect(html).toContain('Vehicle');
    expect(inputValue(html, 'driver-vehicle-make')).toBe('Toyota');
    expect(inputValue(html, 'driver-vehicle-model')).toBe('Camry');
    expect(inputValue(html, 'driver-vehicle-color')).toBe('White');
    expect(inputValue(html, 'driver-vehicle-year')).toBe('2020');
    expect(inputValue(html, 'driver-vehicle-plate')).toBe('ABC123');
    for (const type of DRIVER_VEHICLE_TYPES) {
      const tag = openingTag(html, `driver-vehicle-type-${type}`);
      expect(tag).toContain('role="button"');
      expect(tag).toContain('data-selected="' + String(type === 'sedan') + '"');
      expect(Number.parseFloat(/data-style-min-height="([^"]+)"/.exec(tag)?.[1] ?? '0'))
        .toBeGreaterThanOrEqual(56);
      expect(Number.parseFloat(/data-style-min-width="([^"]+)"/.exec(tag)?.[1] ?? '0'))
        .toBeGreaterThanOrEqual(56);
    }
    expect(html).not.toContain('driver-vehicle-empty');
    expect(html).not.toContain('driver-vehicle-saved');
    expect(html).not.toContain('driver-vehicle-error');
    expect(openingTag(html, 'driver-vehicle-save')).toContain('data-disabled="false"');
    const saveTag = openingTag(html, 'driver-vehicle-save');
    expect(Number.parseFloat(/data-style-min-height="([^"]+)"/.exec(saveTag)?.[1] ?? '0'))
      .toBeGreaterThanOrEqual(56);
  });

  it('renders the empty setup state with a blank form, validation guidance and disabled save', () => {
    const html = renderView({
      vehicle: null,
      draft: emptyDriverVehicleDraft(),
    });
    expect(html).toContain('data-testid="driver-vehicle-empty"');
    expect(html).toContain('No vehicle saved yet');
    for (const field of [
      'driver-vehicle-make',
      'driver-vehicle-model',
      'driver-vehicle-color',
      'driver-vehicle-year',
      'driver-vehicle-plate',
    ]) {
      expect(inputValue(html, field)).toBe('');
    }
    expect(html).toContain('Make is required');
    expect(html).toContain('Model is required');
    expect(html).toContain('Color is required');
    expect(html).toContain('Year is required');
    expect(html).toContain('Plate number is required');
    expect(html).toContain('Vehicle type is required');
    for (const type of DRIVER_VEHICLE_TYPES) {
      expect(openingTag(html, `driver-vehicle-type-${type}`)).toContain('data-selected="false"');
    }
    expect(openingTag(html, 'driver-vehicle-save')).toContain('data-disabled="true"');
  });

  it('shows loading without a form and no fabricated vehicle', () => {
    const html = renderView({
      vehicle: null,
      draft: emptyDriverVehicleDraft(),
      loading: true,
      loaded: false,
    });
    expect(html).toContain('data-testid="driver-vehicle"');
    expect(html).toContain('Loading…');
    expect(html).not.toContain('driver-vehicle-make');
    expect(html).not.toContain('driver-vehicle-empty');
    expect(html).not.toContain('driver-vehicle-save');
  });

  it('shows the polite saved status and clears it from markup when not saved', () => {
    const saved = renderView({ saved: true });
    const savedTag = openingTag(saved, 'driver-vehicle-saved');
    expect(savedTag).toContain('aria-live="polite"');
    expect(saved).toContain('Vehicle saved');
    expect(renderView({ saved: false })).not.toContain('driver-vehicle-saved');
  });

  it('keeps the stale conflict draft visible and exposes Refresh with the server message verbatim', () => {
    const draft: DriverVehicleDraft = {
      ...draftFromVehicle(VEHICLE),
      plateNumber: 'NEW456',
    };
    const message = 'vehicle details were modified; refresh and retry';
    const html = renderView({
      draft,
      error: message,
      staleConflict: true,
    });
    expect(inputValue(html, 'driver-vehicle-plate')).toBe('NEW456');
    expect(html).toContain('data-testid="driver-vehicle-error"');
    expect(html).toContain(message);
    expect(html).toContain('Refresh');
    expect(html).not.toContain('driver-vehicle-saved');
  });

  it('renders save and load errors with Retry', () => {
    const saveError = renderView({ error: 'failed to save vehicle' });
    expect(saveError).toContain('driver-vehicle-error');
    expect(saveError).toContain('failed to save vehicle');
    expect(saveError).toContain('Retry');
    expect(inputValue(saveError, 'driver-vehicle-make')).toBe('Toyota');

    const loadError = renderView({
      vehicle: null,
      draft: emptyDriverVehicleDraft(),
      loaded: false,
      error: 'failed to load vehicle',
    });
    expect(loadError).toContain('driver-vehicle-error');
    expect(loadError).toContain('failed to load vehicle');
    expect(loadError).toContain('Retry');
    expect(loadError).not.toContain('driver-vehicle-make');
  });

  it('disables save while saving and updates the primary label', () => {
    const html = renderView({ saving: true });
    expect(openingTag(html, 'driver-vehicle-save')).toContain('data-disabled="true"');
    expect(html).toContain('Saving…');
  });
});

describe('driver vehicle menu and shell integration', () => {
  it('adds Vehicle after Earnings before Trip history and marks the active section', () => {
    const html = renderMenu('vehicle');
    expect(html).toContain('data-testid="driver-menu-item-vehicle"');
    expect(html).toContain('aria-label="Vehicle"');
    expect(html).toContain('Vehicle details and plate');
    const earnings = html.indexOf('data-testid="driver-menu-item-earnings"');
    const vehicle = html.indexOf('data-testid="driver-menu-item-vehicle"');
    const history = html.indexOf('data-testid="driver-menu-item-history"');
    expect(earnings).toBeGreaterThanOrEqual(0);
    expect(vehicle).toBeGreaterThan(earnings);
    expect(history).toBeGreaterThan(vehicle);
    expect(openingTag(html, 'driver-menu-item-vehicle')).toContain('data-selected="true"');
    expect(openingTag(html, 'driver-menu-item-earnings')).toContain('data-selected="false"');

    const homeHtml = renderMenu('home');
    expect(openingTag(homeHtml, 'driver-menu-item-vehicle')).toContain('data-selected="false"');
  });

  it('preserves the existing Home reset on completed and cancelled trips', () => {
    expect(completedTripResetState().section).toBe('home');
    expect(cancelledTripResetState().section).toBe('home');
  });

  it('keeps Profile account-only with no vehicle editor', () => {
    const html = renderToStaticMarkup(
      <TokenProvider mode="driver" appearance="dark">
        <ProfileScreen />
      </TokenProvider>,
    );
    expect(html).toContain('data-testid="driver-profile"');
    expect(html).not.toContain('driver-vehicle');
    expect(html).not.toContain('driver-vehicle-make');
  });
});
