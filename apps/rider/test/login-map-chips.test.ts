import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import LoginScreen from '../src/features/auth/LoginScreen';
import {
  RIDER_LOGIN_MAP_CHIPS,
  RIDER_LOGIN_MAP_CHIPS_TEST_ID,
} from '../src/features/auth/loginChips';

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
    useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 1 }),
  };
});

vi.mock('../src/features/map/MapView', async () => {
  const React = await import('react');
  return {
    default: ({ testID }: { testID?: string }) =>
      React.createElement('div', { 'data-testid': testID }),
  };
});

vi.mock('../src/services/location', () => ({
  ensurePermission: async () => false,
  currentPosition: async () => null,
}));

function renderLogin(): string {
  return renderToStaticMarkup(
    createElement(TokenProvider, {
      mode: 'rider',
      appearance: 'light',
      children: createElement(LoginScreen, {
        onLogin: () => undefined,
        onErrorDismiss: () => undefined,
        appearancePreference: 'system',
        onAppearanceChange: () => undefined,
      }),
    }),
  );
}

describe('rider login map value chips', () => {
  it('keeps rider copy sentence-case and free of currency or ETA/number claims', () => {
    expect(RIDER_LOGIN_MAP_CHIPS).toEqual([
      'Upfront price estimate',
      'Request in a few taps',
      'Track every trip',
    ]);
    expect(RIDER_LOGIN_MAP_CHIPS.length).toBeGreaterThan(0);
    for (const chip of RIDER_LOGIN_MAP_CHIPS) {
      expect(chip.length).toBeGreaterThan(0);
      expect(chip).toBe(chip.trim());
      expect(chip[0]).toBe(chip[0]?.toUpperCase());
      expect(chip.slice(1)).toBe(chip.slice(1).toLowerCase());
      expect(chip).not.toMatch(/[0-9$₡€£¥]/);
      expect(chip.toLowerCase()).not.toMatch(/\beta\b|\bminutes?\b|\bmin\b/);
      expect(chip).not.toMatch(/guarantee|fixed fare/i);
    }
  });

  it('composes the shared primitive over the rider login map with the rider testID and existing login selectors', () => {
    const html = renderLogin();
    expect(RIDER_LOGIN_MAP_CHIPS_TEST_ID).toBe('rider-login-map-chips');
    for (const selector of [
      'rider-login',
      'rider-login-map',
      'rider-login-map-chips',
      'rider-login-email',
      'rider-login-password',
      'rider-login-submit',
      'rider-register',
      'rider-forgot-password',
      'rider-appearance-settings',
    ]) {
      expect(html).toContain(`data-testid="${selector}"`);
    }
    expect(html).toContain('Upfront price estimate');
    expect(html).not.toContain('Request in a few taps');
    expect(html).not.toContain('Track every trip');
    expect(html).not.toContain('rider-login-error');
  });
});
