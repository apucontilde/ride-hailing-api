import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { TokenProvider } from '@poc/ui';
import { CancelRideControl } from '../src/features/ride/CancelRideControl';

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

function renderControl(status: string, error?: string): string {
  return renderToStaticMarkup(
    <TokenProvider mode="rider" appearance="light">
      <CancelRideControl
        rideId="ride-1"
        status={status}
        busy={false}
        error={error}
        onConfirmCancel={() => Promise.resolve({ kind: 'stale' })}
      />
    </TokenProvider>,
  );
}

describe('rider CancelRideControl entry gating', () => {
  it('renders both the wrapper open selector and the existing cancel button on cancellable states', () => {
    for (const status of ['pending', 'accepted', 'driver_arrived']) {
      const html = renderControl(status);
      expect(html, status).toContain('data-testid="rider-cancel-open"');
      expect(html, status).toContain('data-testid="rider-cancel-ride"');
      expect(html, status).not.toContain('rider-cancel-sheet');
    }
  });

  it('never shows the cancel entry outside the cancellable states', () => {
    for (const status of ['in_progress', 'completed', 'cancelled', 'no_driver_available']) {
      const html = renderControl(status);
      expect(html, status).not.toContain('rider-cancel-open');
      expect(html, status).not.toContain('rider-cancel-ride');
      expect(html, status).not.toContain('rider-cancel-sheet');
    }
    const withError = renderControl('in_progress', 'Ride can no longer be cancelled');
    expect(withError).toContain('data-testid="rider-cancel-error"');
    expect(withError).toContain('Ride can no longer be cancelled');
  });
});
