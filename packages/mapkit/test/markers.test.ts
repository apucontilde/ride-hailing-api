import { tokens as riderTokens } from '@poc/tokens';
import { tokens as riderDarkTokens } from '@poc/tokens/rider-dark';
import { describe, expect, it } from 'vitest';
import { markerColors } from '../src/contract.js';
import {
  CAR_BODY_PATH,
  CAR_GLYPH_ASPECT_RATIO,
  CAR_GLYPH_PATH,
  CAR_GLYPH_VIEW_BOX,
  CAR_WINDOW_CUTOUT_PATH,
  CAR_WHEELS_PATH,
  MARKER_KINDS,
  PERSON_GLYPH_PATH,
  carGlyphMarkup,
  carGlyphWidthForHeight,
  markerLayout,
  markerSpec,
  normalizeMarkerHeading,
  personGlyphMarkup,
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
    expect(MARKER_KINDS).toEqual(['pickup', 'destination', 'stop', 'vehicle', 'rider']);
    expect(specFromBarrel).toBe(markerSpec);
    expect(layoutFromBarrel).toBe(markerLayout);
  });

  it('keeps the five marker kinds distinct without letter blocks', () => {
    const pickup = markerSpec('pickup', riderTokens);
    const destination = markerSpec('destination', riderTokens);
    const stop = markerSpec('stop', riderTokens, { stopIndex: 1 });
    const vehicle = markerSpec('vehicle', riderTokens);
    const rider = markerSpec('rider', riderTokens);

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
    expect(rider).toMatchObject({
      shape: 'person',
      size: 'vehicle',
      icon: 'person',
      fill: riderTokens.color.action,
      ink: riderTokens.color.action,
      label: 'Rider',
      rotatesWithHeading: false,
      heading: null,
    });
    expect(
      new Set([pickup.shape, destination.shape, stop.shape, vehicle.shape, rider.shape]).size,
    ).toBe(5);
  });

  it('aliases every marker color to the role token set', () => {
    const colors = markerColors(riderTokens);
    expect(colors.pickup).toBe(riderTokens.color.action);
    expect(colors.destination).toBe(riderTokens.color.fg);
    expect(colors.stop).toBe(riderTokens.color.fg);
    expect(colors.vehicle).toBe(riderTokens.color.action);
    expect(colors.rider).toBe(riderTokens.color.action);
    expect(colors.outline).toBe(riderTokens.color.surface);

    const pickup = markerSpec('pickup', riderTokens);
    expect(pickup.fill).toBe(riderTokens.color.surface);
    expect(pickup.border).toBe(riderTokens.color.action);
    const vehicle = markerSpec('vehicle', riderTokens);
    expect(vehicle.fill).toBe(riderTokens.color.action);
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
      width: 18,
      height: 18,
      borderWidth: 2,
      borderRadius: 9,
      transformDegrees: null,
    });
    const shadowedPickup = markerLayout(pickup, {
      ...layoutTokens,
      shadow: { surface: '0 4px 16px rgba(28,28,26,.10)' },
    });
    expect(shadowedPickup.shadow).toBe('0 4px 16px rgba(28,28,26,.10)');
    expect(markerLayout(markerSpec('destination', riderTokens), {
      ...layoutTokens,
      shadow: { surface: '0 4px 16px rgba(28,28,26,.10)' },
    }).shadow).toBeUndefined();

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
    expect(CAR_GLYPH_ASPECT_RATIO).toBeCloseTo(120 / 84);
    expect(carGlyphWidthForHeight(32)).toBe(46);
    expect(vehicleLayout).toMatchObject({
      width: 46,
      height: 32,
      borderWidth: 0,
      borderRadius: 0,
      iconWidth: 46,
      iconHeight: 32,
      transformDegrees: 30,
    });
    // The glyph fills the marker box (no square letterboxing) and stays wider than it is tall.
    expect(vehicleLayout.width).toBeGreaterThan(32);
    expect(vehicleLayout.width).toBeGreaterThan(vehicleLayout.height);
    expect(vehicleLayout.iconWidth).toBe(vehicleLayout.width);
    expect(vehicleLayout.iconHeight).toBe(vehicleLayout.height);
    expect(
      markerLayout(markerSpec('vehicle', riderTokens), layoutTokens).transformDegrees,
    ).toBeNull();

    const riderLayout = markerLayout(markerSpec('rider', riderTokens), layoutTokens);
    expect(riderLayout).toMatchObject({
      width: 32,
      height: 32,
      borderWidth: 0,
      borderRadius: 0,
      iconWidth: 32,
      iconHeight: 32,
      transformDegrees: null,
    });
  });

  it('provides the mask-free little-car glyph in the accent color for web markup', () => {
    expect(CAR_BODY_PATH).not.toHaveLength(0);
    expect(CAR_GLYPH_PATH).toContain(CAR_BODY_PATH);
    expect(CAR_GLYPH_PATH).toContain(CAR_WINDOW_CUTOUT_PATH);
    expect(CAR_WINDOW_CUTOUT_PATH).not.toHaveLength(0);
    expect(CAR_WHEELS_PATH).not.toHaveLength(0);
    expect(CAR_GLYPH_VIEW_BOX).toBe('0 0 120 84');
    const markup = carGlyphMarkup(riderTokens.color.action, 32);
    expect(markup).toContain(`width="46" height="32"`);
    expect(markup).toContain(`viewBox="${CAR_GLYPH_VIEW_BOX}"`);
    expect(markup).toContain(CAR_GLYPH_PATH);
    expect(markup).toContain(CAR_WINDOW_CUTOUT_PATH);
    expect(markup).toContain(CAR_WHEELS_PATH);
    expect(markup).toContain('fill-rule="evenodd"');
    expect(markup).not.toContain('<mask');
    expect(markup).not.toContain('mask=');
    expect(markup).not.toContain('url(#');
    expect(markup).not.toContain('poc-car-window-mask');
    expect(markup).toContain(`fill="${riderTokens.color.action}"`);
    expect(markup).not.toContain('#2b2d42');
    expect(markup).not.toMatch(/https?:\/\//);
  });

  it('provides a filled accent-color person glyph for the rider marker', () => {
    expect(PERSON_GLYPH_PATH).not.toHaveLength(0);
    const markup = personGlyphMarkup(riderTokens.color.action, 32);
    expect(markup).toContain('viewBox="0 0 24 24"');
    expect(markup).toContain(PERSON_GLYPH_PATH);
    expect(markup).toContain(`fill="${riderTokens.color.action}"`);
    expect(markup).toContain(`stroke="${riderTokens.color.action}"`);
    expect(markup).not.toMatch(/https?:\/\//);
  });

  it('keeps the rider person marker accent readable in dark theme tokens', () => {
    const darkSpec = markerSpec('rider', riderDarkTokens, { label: 'You' });
    expect(darkSpec.fill).toBe(riderDarkTokens.color.action);
    expect(darkSpec.fill).not.toBe(riderTokens.color.action);
    const presentation = webMarkerPresentation(darkSpec, layoutTokens, 'rider-login-marker');
    expect(presentation.ariaLabel).toBe('You');
    expect(presentation.testID).toBe('rider-login-marker');
    expect(presentation.style.backgroundColor).toBe('transparent');
    expect(presentation.html).toContain(`fill="${riderDarkTokens.color.action}"`);
    expect(presentation.html).toContain(`stroke="${riderDarkTokens.color.action}"`);
    expect(presentation.html).toContain(PERSON_GLYPH_PATH);
  });

  it('builds web marker presentation with labels and conditional rotation', () => {
    const pickup = webMarkerPresentation(markerSpec('pickup', riderTokens), {
      ...layoutTokens,
      shadow: { surface: '0 4px 16px rgba(28,28,26,.10)' },
    });
    expect(pickup.role).toBe('img');
    expect(pickup.ariaLabel).toBe('Pickup');
    expect(pickup.style.width).toBe('18px');
    expect(pickup.style.height).toBe('18px');
    expect(pickup.style.borderWidth).toBe('2px');
    expect(pickup.style.boxShadow).toBe('0 4px 16px rgba(28,28,26,.10)');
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
    expect(vehicle.style.backgroundColor).toBe('transparent');
    expect(vehicle.style.borderStyle).toBe('none');
    expect(vehicle.style.borderWidth).toBe('0px');
    expect(vehicle.style.width).toBe('46px');
    expect(vehicle.style.height).toBe('32px');
    expect(vehicle.html).toContain('width="46" height="32"');
    expect(vehicle.html).toContain(CAR_GLYPH_PATH);
    expect(vehicle.html).toContain(CAR_WINDOW_CUTOUT_PATH);
    expect(vehicle.html).toContain(CAR_WHEELS_PATH);
    expect(vehicle.html).toContain('fill-rule="evenodd"');
    expect(vehicle.html).not.toContain('<mask');
    expect(vehicle.html).not.toContain('url(#');
    expect(vehicle.html).toContain(`fill="${riderTokens.color.action}"`);
    expect(vehicle.html).not.toContain(riderTokens.color.actionInk);
    expect(vehicle.html).not.toContain('#2b2d42');

    const unrotated = webMarkerPresentation(
      markerSpec('vehicle', riderTokens, { heading: Number.NaN }),
      layoutTokens,
    );
    expect(unrotated.style.transform).toBeUndefined();

    const rider = webMarkerPresentation(
      markerSpec('rider', riderTokens, { label: 'You' }),
      layoutTokens,
      'rider-person-marker',
    );
    expect(rider).toMatchObject({ ariaLabel: 'You', testID: 'rider-person-marker' });
    expect(rider.style.backgroundColor).toBe('transparent');
    expect(rider.style.borderStyle).toBe('none');
    expect(rider.style.borderWidth).toBe('0px');
    expect(rider.html).toContain(PERSON_GLYPH_PATH);
    expect(rider.html).toContain(riderTokens.color.action);
  });
});
