import { tokens as riderTokens } from '@poc/tokens';
import { describe, expect, it } from 'vitest';
import { markerColors } from '../src/contract.js';
import {
  CAR_GLYPH_PATH,
  MARKER_KINDS,
  carGlyphMarkup,
  markerLayout,
  markerSpec,
  normalizeMarkerHeading,
} from '../src/markers.js';
import { markerSpec as specFromBarrel, markerLayout as layoutFromBarrel } from '../src/index.js';
import { webMarkerPresentation } from '../src/adapters/web.js';

const layoutTokens = {
  border: { width: 1 },
  size: { marker: 24, vehicle: 32 },
  radius: { sm: 4, md: 10 },
  font: { meta: 14 },
};

describe('shared marker contract', () => {
  it('exports every marker kind from the package barrel', () => {
    expect(MARKER_KINDS).toEqual(['pickup', 'destination', 'stop', 'vehicle']);
    expect(specFromBarrel).toBe(markerSpec);
    expect(layoutFromBarrel).toBe(markerLayout);
  });

  it('keeps the four marker kinds distinct without letter blocks', () => {
    const pickup = markerSpec('pickup', riderTokens);
    const destination = markerSpec('destination', riderTokens);
    const stop = markerSpec('stop', riderTokens, { stopIndex: 1 });
    const vehicle = markerSpec('vehicle', riderTokens);

    expect(pickup).toMatchObject({
      shape: 'ring',
      size: 'marker',
      outline: 'emphasized',
      label: 'Pickup',
      rotatesWithHeading: false,
      heading: null,
    });
    expect(destination).toMatchObject({
      shape: 'dot',
      size: 'compact',
      label: 'Destination',
      rotatesWithHeading: false,
    });
    expect(stop).toMatchObject({
      shape: 'badge',
      size: 'marker',
      badge: '2',
      label: 'Stop 2',
    });
    expect(vehicle).toMatchObject({
      shape: 'car',
      size: 'vehicle',
      icon: 'car',
      label: 'Vehicle',
      rotatesWithHeading: true,
    });
    expect(new Set([pickup.shape, destination.shape, stop.shape, vehicle.shape]).size).toBe(4);
  });

  it('aliases every marker color to the role token set', () => {
    const colors = markerColors(riderTokens);
    expect(colors.pickup).toBe(riderTokens.color.action);
    expect(colors.destination).toBe(riderTokens.color.fg);
    expect(colors.stop).toBe(riderTokens.color.fg);
    expect(colors.vehicle).toBe(riderTokens.color.route);
    expect(colors.driver).toBe(riderTokens.color.route);
    expect(colors.outline).toBe(riderTokens.color.surface);

    const pickup = markerSpec('pickup', riderTokens);
    expect(pickup.fill).toBe(riderTokens.color.surface);
    expect(pickup.border).toBe(riderTokens.color.action);
    const vehicle = markerSpec('vehicle', riderTokens);
    expect(vehicle.fill).toBe(riderTokens.color.route);
    expect(vehicle.ink).toBe(riderTokens.color.actionInk);
  });

  it('normalizes valid headings and never fabricates one', () => {
    expect(normalizeMarkerHeading(90)).toBe(90);
    expect(normalizeMarkerHeading(360)).toBe(0);
    expect(normalizeMarkerHeading(-90)).toBe(270);
    expect(normalizeMarkerHeading(450)).toBe(90);
    expect(normalizeMarkerHeading(undefined)).toBeNull();
    expect(normalizeMarkerHeading(Number.NaN)).toBeNull();
    expect(normalizeMarkerHeading(Number.POSITIVE_INFINITY)).toBeNull();

    expect(markerSpec('vehicle', riderTokens, { heading: 135 }).heading).toBe(135);
    expect(markerSpec('vehicle', riderTokens, { heading: Number.NaN }).heading).toBeNull();
    expect(markerSpec('vehicle', riderTokens).heading).toBeNull();
    expect(markerSpec('pickup', riderTokens, { heading: 45 }).heading).toBeNull();
  });

  it('resolves geometry from numeric role tokens', () => {
    const pickup = markerSpec('pickup', riderTokens);
    const pickupLayout = markerLayout(pickup, layoutTokens);
    expect(pickupLayout).toMatchObject({
      width: 24,
      height: 24,
      borderWidth: 2,
      borderRadius: 12,
      transformDegrees: null,
    });

    const destinationLayout = markerLayout(markerSpec('destination', riderTokens), layoutTokens);
    expect(destinationLayout).toMatchObject({
      width: 12,
      height: 12,
      borderWidth: 1,
      borderRadius: 6,
    });

    const stopLayout = markerLayout(markerSpec('stop', riderTokens, { stopIndex: 0 }), layoutTokens);
    expect(stopLayout).toMatchObject({
      width: 24,
      height: 24,
      borderRadius: 4,
      fontSize: 14,
    });

    const vehicleLayout = markerLayout(
      markerSpec('vehicle', riderTokens, { heading: 30 }),
      layoutTokens,
    );
    expect(vehicleLayout).toMatchObject({
      width: 32,
      height: 32,
      borderRadius: 10,
      iconSize: 24,
      transformDegrees: 30,
    });
    expect(
      markerLayout(markerSpec('vehicle', riderTokens), layoutTokens).transformDegrees,
    ).toBeNull();
  });

  it('provides a simple tokenized car glyph for web markup', () => {
    expect(CAR_GLYPH_PATH).not.toHaveLength(0);
    const markup = carGlyphMarkup(riderTokens.color.actionInk, 24);
    expect(markup).toContain('viewBox="0 0 24 24"');
    expect(markup).toContain(CAR_GLYPH_PATH);
    expect(markup).toContain(riderTokens.color.actionInk);
    expect(markup).not.toMatch(/https?:\/\//);
  });

  it('builds web marker presentation with labels and conditional rotation', () => {
    const pickup = webMarkerPresentation(markerSpec('pickup', riderTokens), layoutTokens);
    expect(pickup.role).toBe('img');
    expect(pickup.ariaLabel).toBe('Pickup');
    expect(pickup.style.width).toBe('24px');
    expect(pickup.style.borderWidth).toBe('2px');
    expect(pickup.html).toBeUndefined();

    const stop = webMarkerPresentation(
      markerSpec('stop', riderTokens, { stopIndex: 0 }),
      layoutTokens,
    );
    expect(stop).toMatchObject({ ariaLabel: 'Stop 1', textContent: '1' });

    const vehicle = webMarkerPresentation(
      markerSpec('vehicle', riderTokens, { heading: 90 }),
      layoutTokens,
      'rider-driver-marker',
    );
    expect(vehicle).toMatchObject({ ariaLabel: 'Vehicle', testID: 'rider-driver-marker' });
    expect(vehicle.style.transform).toBe('rotate(90deg)');
    expect(vehicle.html).toContain(CAR_GLYPH_PATH);

    const unrotated = webMarkerPresentation(
      markerSpec('vehicle', riderTokens, { heading: Number.NaN }),
      layoutTokens,
    );
    expect(unrotated.style.transform).toBeUndefined();
  });
});
