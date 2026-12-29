import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  CAR_GLYPH_ASPECT_RATIO,
  CAR_GLYPH_PATH,
  CAR_GLYPH_VIEW_BOX,
  CAR_WHEELS_PATH,
  CAR_WINDOW_CUTOUT_PATH,
  carGlyphWidthForHeight,
} from '@poc/mapkit';
import { StoryVehicleMarker } from '../src/components/RiderCompositionFixtures';
import { Icon } from '../src/icons/Icon';
import { TokenProvider } from '../src/theme/TokenProvider';
import { themeFor, type TokenMode } from '../src/theme/tokens';

(globalThis as { React?: typeof React }).React = React;

vi.mock('react-native-svg', async () => {
  const React = await import('react');
  const Svg = ({
    children,
    ...props
  }: { children?: import('react').ReactNode } & Record<string, unknown>) =>
    React.createElement(
      'svg',
      Object.fromEntries(Object.entries(props).filter(([key]) => key !== 'testID')),
      children,
    );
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
    children?: import('react').ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    style?: StyleValue;
    [key: string]: unknown;
  }

  const View = ({ children, testID, accessibilityLabel, accessibilityRole, style }: MockProps) =>
    React.createElement(
      'div',
      {
        ...styleAttrs(style),
        'data-testid': testID,
        'aria-label': accessibilityLabel,
        role: accessibilityRole === 'image' ? 'img' : accessibilityRole,
      },
      children,
    );
  const Text = ({ children }: MockProps) => React.createElement('span', null, children);
  return { View, Text };
});

function renderIcon(
  props: React.ComponentProps<typeof Icon>,
  mode: TokenMode = 'rider',
  appearance: 'light' | 'dark' = 'light',
): string {
  return renderToStaticMarkup(
    <TokenProvider mode={mode} appearance={appearance}>
      <Icon {...props} />
    </TokenProvider>,
  );
}

describe('shared Icon car glyph', () => {
  it('renders the car at the artwork aspect ratio without letterboxing or masks', () => {
    const color = themeFor('rider', 'light').color.action;
    const html = renderIcon({ name: 'car', size: 32, color });
    expect(carGlyphWidthForHeight(32)).toBe(46);
    expect(CAR_GLYPH_ASPECT_RATIO).toBeCloseTo(120 / 84);
    expect(html).toContain('width="46"');
    expect(html).toContain('height="32"');
    expect(html).toContain(`viewBox="${CAR_GLYPH_VIEW_BOX}"`);
    expect(html).toContain('fill-rule="evenodd"');
    expect(html).toContain(CAR_GLYPH_PATH);
    expect(html).toContain(CAR_WINDOW_CUTOUT_PATH);
    expect(html).toContain(CAR_WHEELS_PATH);
    expect(html).toContain(`fill="${color}"`);
    expect(html).not.toContain('<mask');
    expect(html).not.toContain('mask=');
    expect(html).not.toContain('url(#');
    expect(html).not.toContain('poc-car-window-mask');
    expect(html).not.toContain('#2b2d42');
  });

  it('honors explicit layout width/height and keeps other icons square', () => {
    const car = renderIcon({ name: 'car', width: 46, height: 32 });
    expect(car).toContain('width="46"');
    expect(car).toContain('height="32"');

    const carFromWidth = renderIcon({ name: 'car', width: 46 });
    expect(carFromWidth).toContain('width="46"');
    expect(carFromWidth).toContain('height="32"');

    const person = renderIcon({ name: 'person', size: 32 });
    expect(person).toContain('width="32"');
    expect(person).toContain('height="32"');
    expect(person).toContain('viewBox="0 0 24 24"');

    const card = renderIcon({ name: 'card' });
    expect(card).toContain('width="24"');
    expect(card).toContain('height="24"');
  });

  it('renders the tokenized accent car in both role and appearance modes', () => {
    for (const mode of ['rider', 'driver'] as const) {
      for (const appearance of ['light', 'dark'] as const) {
        const theme = themeFor(mode, appearance);
        const html = renderIcon(
          { name: 'car', size: theme.size.vehicle, color: theme.color.action },
          mode,
          appearance,
        );
        const svg = /<svg[\s\S]*<\/svg>/.exec(html)?.[0] ?? '';
        expect(svg).toContain(`width="${carGlyphWidthForHeight(theme.size.vehicle)}"`);
        expect(svg).toContain(`height="${theme.size.vehicle}"`);
        expect(svg).toContain(`fill="${theme.color.action}"`);
        const fills = new Set(
          (svg.match(/fill="[^"]+"/g) ?? []).filter((fill) => fill !== 'fill="none"'),
        );
        expect(fills).toEqual(new Set([`fill="${theme.color.action}"`]));
        expect(svg).not.toContain('#2b2d42');
        expect(svg).not.toContain('<mask');
      }
    }
  });
});

describe('story vehicle marker fixture', () => {
  it('mirrors the icon-only accent car with aspect width and Vehicle semantics', () => {
    for (const mode of ['rider', 'driver'] as const) {
      for (const appearance of ['light', 'dark'] as const) {
        const theme = themeFor(mode, appearance);
        const html = renderToStaticMarkup(
          <TokenProvider mode={mode} appearance={appearance}>
            <StoryVehicleMarker testID="rider-driver-marker" />
          </TokenProvider>,
        );
        expect(html).toContain('data-testid="rider-driver-marker"');
        expect(html).toContain('aria-label="Vehicle"');
        expect(html).toContain('role="img"');
        expect(html).toContain(`data-style-width="${carGlyphWidthForHeight(theme.size.vehicle)}"`);
        expect(html).toContain(`data-style-height="${theme.size.vehicle}"`);
        expect(html).toContain(`fill="${theme.color.action}"`);
        const markerTag = /<div[^>]*data-testid="rider-driver-marker"[^>]*>/.exec(html)?.[0] ?? '';
        expect(markerTag).not.toContain('background-color');
        expect(html).not.toContain('#2b2d42');
        expect(html).not.toContain('<mask');
      }
    }
  });
});
