import { afterEach, describe, expect, it } from 'vitest';
import type { SetupServer } from 'msw/node';
import { createMockServer } from '../src/msw/server.js';
import type { MockOptions, MockState } from '../src/msw/resolver.js';
import { COORDS, SNAPPED_COORDS, roadRoute } from '../src/index.js';

const open: SetupServer[] = [];

async function withMocks<T>(options: MockOptions, run: (state: MockState) => Promise<T>): Promise<T> {
  const { server, state } = createMockServer(options);
  server.listen({ onUnhandledRequest: 'error' });
  open.push(server);
  return run(state);
}

afterEach(() => {
  while (open.length > 0) open.pop()?.close();
});

const call = (path: string, init?: RequestInit) => fetch(`http://localhost:8080${path}`, init);

describe('MSW core loop', () => {
  it('logs in with deterministic tokens', async () => {
    await withMocks({}, async () => {
      const response = await call('/api/v1/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'fixture@example.test', password: 'Fixture1' }),
      });
      expect(response.status).toBe(200);
      const body = await response.json() as { access_token: string };
      expect(body.access_token).toBe('fixture-access-token');
    });
  });

  it('drives pending -> accepted -> server-owned driver_arrived', async () => {
    await withMocks({}, async (state) => {
      const created = await call('/api/v1/rides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pickup_lat: -23.5505, pickup_lng: -46.6333,
          dropoff_lat: -23.561, dropoff_lng: -46.656,
          payment_method_type: 'cash',
        }),
      });
      expect(created.status).toBe(201);
      const createdBody = await created.json() as {
        ride: { status: string; payment_method_type: string; payment_status: string };
        stops: Array<{ kind: string }>;
      };
      expect(createdBody.ride).toMatchObject({
        status: 'pending',
        payment_method_type: 'cash',
        payment_status: 'pending',
      });
      expect(createdBody.stops.at(-1)?.kind).toBe('destination');

      const accepted = await call('/api/v1/driver/rides/ride-fixture-1/accept', { method: 'POST' });
      expect(accepted.status).toBe(200);

      // The driver does not press "arrived": the location write advances it.
      const location = await call('/api/v1/geo/driver/location', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat: -23.5506, lng: -46.6334 }),
      });
      expect(location.status).toBe(200);
      expect(state.ride?.status).toBe('driver_arrived');
    });
  });

  it('keeps is_estimate as a 200 flag with raw-pin geometry and outages as 5xx envelopes', async () => {
    await withMocks({ scenario: 'estimate-route' }, async () => {
      const response = await call('/api/v1/navigation/route?from_lat=1&from_lng=2&to_lat=3&to_lng=4');
      expect(response.status).toBe(200);
      const body = await response.json() as {
        is_estimate: boolean;
        polyline: unknown[];
        snapped_waypoints?: Array<Record<string, unknown>>;
      };
      expect(body.is_estimate).toBe(true);
      expect(body.polyline).toEqual([COORDS.pickup, COORDS.dropoff]);
      expect(body.snapped_waypoints).toHaveLength(2);
      for (const waypoint of body.snapped_waypoints ?? []) {
        expect(Object.keys(waypoint).sort()).toEqual(['raw_lat', 'raw_lng']);
        expect(waypoint).not.toHaveProperty('snapped_lat');
        expect(waypoint).not.toHaveProperty('snapped_lng');
        expect(waypoint).not.toHaveProperty('kind');
        expect(waypoint).not.toHaveProperty('sequence');
      }
    });
    await withMocks({ scenario: 'outage' }, async () => {
      const response = await call('/api/v1/navigation/route?from_lat=1&from_lng=2&to_lat=3&to_lng=4');
      expect(response.status).toBe(500);
      expect(await response.json()).toEqual({ error: { code: 'INTERNAL', message: 'failed to calculate route' } });
    });
  });

  it('serves snapped route waypoints and snapped ride/stop fields on the happy path', async () => {
    await withMocks({}, async () => {
      const routeResponse = await call('/api/v1/navigation/route?from_lat=1&from_lng=2&to_lat=3&to_lng=4');
      expect(routeResponse.status).toBe(200);
      const route = await routeResponse.json() as typeof roadRoute;
      expect(route).toEqual(roadRoute);
      expect(route.polyline?.[0]).toEqual(SNAPPED_COORDS.pickup);
      expect(route.polyline?.at(-1)).toEqual(SNAPPED_COORDS.dropoff);
      expect(route.snapped_waypoints?.map(({ raw_lat, raw_lng, snapped_lat, snapped_lng }) => ({
        raw_lat,
        raw_lng,
        snapped_lat,
        snapped_lng,
      }))).toEqual([
        {
          raw_lat: COORDS.pickup.lat,
          raw_lng: COORDS.pickup.lng,
          snapped_lat: SNAPPED_COORDS.pickup.lat,
          snapped_lng: SNAPPED_COORDS.pickup.lng,
        },
        {
          raw_lat: COORDS.stop.lat,
          raw_lng: COORDS.stop.lng,
          snapped_lat: SNAPPED_COORDS.stop.lat,
          snapped_lng: SNAPPED_COORDS.stop.lng,
        },
        {
          raw_lat: COORDS.dropoff.lat,
          raw_lng: COORDS.dropoff.lng,
          snapped_lat: SNAPPED_COORDS.dropoff.lat,
          snapped_lng: SNAPPED_COORDS.dropoff.lng,
        },
      ]);
      for (const waypoint of route.snapped_waypoints ?? []) {
        expect(waypoint).not.toHaveProperty('kind');
        expect(waypoint).not.toHaveProperty('sequence');
      }

      const created = await call('/api/v1/rides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pickup_lat: COORDS.pickup.lat, pickup_lng: COORDS.pickup.lng,
          dropoff_lat: COORDS.dropoff.lat, dropoff_lng: COORDS.dropoff.lng,
          payment_method_type: 'cash',
        }),
      });
      expect(created.status).toBe(201);
      const body = await created.json() as {
        ride: Record<string, unknown>;
        stops: Array<Record<string, unknown>>;
      };
      expect(body.ride).toMatchObject({
        payment_method_id: null,
        payment_method_type: 'cash',
        payment_status: 'pending',
        pickup_lat: COORDS.pickup.lat,
        pickup_snapped_lat: SNAPPED_COORDS.pickup.lat,
        pickup_snapped_lng: SNAPPED_COORDS.pickup.lng,
        dropoff_lat: COORDS.dropoff.lat,
        dropoff_snapped_lat: SNAPPED_COORDS.dropoff.lat,
        dropoff_snapped_lng: SNAPPED_COORDS.dropoff.lng,
      });
      expect(body.stops[0]).toMatchObject({
        kind: 'stop',
        lat: COORDS.stop.lat,
        snapped_lat: SNAPPED_COORDS.stop.lat,
        snapped_lng: SNAPPED_COORDS.stop.lng,
      });
      expect(body.stops.at(-1)).toMatchObject({
        kind: 'destination',
        lat: COORDS.dropoff.lat,
        snapped_lat: body.ride.dropoff_snapped_lat,
        snapped_lng: body.ride.dropoff_snapped_lng,
      });
    });
  });

  it('returns reconcilable estimate legs with a returned currency', async () => {
    await withMocks({}, async () => {
      const response = await call('/api/v1/estimates/price', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pickup_lat: 1, pickup_lng: 2, dropoff_lat: 3, dropoff_lng: 4 }),
      });
      const body = await response.json() as {
        estimates: Array<{ total: number; base_fare: number; distance_fare: number; time_fare: number; currency: string; legs: Array<{ distance_fare: number; time_fare: number }> }>;
      };
      const estimate = body.estimates[0];
      expect(estimate).toBeDefined();
      if (!estimate) return;
      expect(estimate.currency).toBe('USD');
      expect(estimate.legs).toHaveLength(2);
      const distance = estimate.legs.reduce((sum, leg) => sum + leg.distance_fare, 0);
      const time = estimate.legs.reduce((sum, leg) => sum + leg.time_fare, 0);
      expect(distance).toBeCloseTo(estimate.distance_fare);
      expect(time).toBeCloseTo(estimate.time_fare);
      expect(estimate.total).toBeCloseTo(estimate.base_fare + distance + time);
    });
  });

  it('serves the receipt only through integer-minor breakdown fields', async () => {
    await withMocks({}, async () => {
      const response = await call('/api/v1/rides/ride-fixture-1/receipt');
      expect(response.status).toBe(200);
      const body = await response.json() as {
        receipt: Record<string, unknown> & {
          breakdown: {
            currency: string;
            minor_unit_exponent: number;
            base_fare_minor: number;
            distance_fare_minor: number;
            time_fare_minor: number;
            subtotal_minor: number;
            tax_minor: number;
            tax_added_minor: number;
            tax_included_minor: number;
            fees_minor: number;
            discount_minor: number;
            total_minor: number;
            tip_minor: number;
            grand_total_minor: number;
            lines: Array<{ kind: string; amount_minor: number; code: string }>;
          };
          payment?: {
            status: string;
            payment_method_type: string;
            amount_cents: number;
            captured_cents: number;
            net_cents: number;
            currency: string;
          };
        };
      };
      const { breakdown } = body.receipt;
      expect(breakdown.currency).toBe('USD');
      expect(breakdown.minor_unit_exponent).toBe(2);
      expect(breakdown.base_fare_minor + breakdown.distance_fare_minor + breakdown.time_fare_minor)
        .toBe(breakdown.subtotal_minor);
      expect(breakdown.tax_minor).toBe(breakdown.tax_added_minor + breakdown.tax_included_minor);
      expect(
        breakdown.subtotal_minor + breakdown.tax_added_minor + breakdown.fees_minor - breakdown.discount_minor,
      ).toBe(breakdown.total_minor);
      expect(breakdown.total_minor + breakdown.tip_minor).toBe(breakdown.grand_total_minor);
      expect(breakdown.lines.map((line) => line.code)).toEqual(['vat', 'platform_fee']);
      expect(breakdown.lines.filter((line) => line.kind === 'tax').reduce((sum, line) => sum + line.amount_minor, 0))
        .toBe(breakdown.tax_minor);
      expect(breakdown.lines.filter((line) => line.kind === 'fee').reduce((sum, line) => sum + line.amount_minor, 0))
        .toBe(breakdown.fees_minor);
      expect(body.receipt.payment).toMatchObject({
        status: 'paid',
        payment_method_type: 'card',
        amount_cents: breakdown.total_minor,
        captured_cents: breakdown.total_minor,
        net_cents: breakdown.total_minor,
        currency: 'USD',
      });
      for (const legacy of ['base_fare', 'distance_fare', 'time_fare', 'total', 'tip_amount']) {
        expect(body.receipt).not.toHaveProperty(legacy);
      }
    });
  });

  it('serves the driver profile version and honors status/version changes', async () => {
    await withMocks({}, async () => {
      const read = await call('/api/v1/driver/me');
      expect(await read.json()).toMatchObject({
        driver: { status: 'online', version: 1 },
      });

      const profileWrite = await call('/api/v1/driver/me', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ first_name: 'Fixture', last_name: 'Driver', expected_version: 1 }),
      });
      expect(profileWrite.status).toBe(200);
      expect(await profileWrite.json()).toMatchObject({ driver: { version: 2 } });

      const offline = await call('/api/v1/driver/me/status', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'offline', expected_version: 2 }),
      });
      expect(offline.status).toBe(200);
      expect(await offline.json()).toMatchObject({
        driver: { status: 'offline', version: 3 },
      });

      const stale = await call('/api/v1/driver/me/status', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'online', expected_version: 2 }),
      });
      expect(stale.status).toBe(409);
    });
  });

  it('serves earnings in integer cents and stubs the skip list', async () => {
    await withMocks({}, async () => {
      const earnings = await (await call('/api/v1/driver/me/earnings')).json() as {
        earnings: {
          available_cents: number;
          cash_pending_cents: number;
          cash_confirmed_cents: number;
          cash_total_cents: number;
          currency: string;
        };
      };
      expect(earnings.earnings).toMatchObject({
        available_cents: 4500,
        cash_pending_cents: 800,
        cash_confirmed_cents: 1200,
        cash_total_cents: 2000,
        currency: 'USD',
      });
      expect(earnings.earnings.cash_total_cents)
        .toBe(earnings.earnings.cash_pending_cents + earnings.earnings.cash_confirmed_cents);

      for (const [method, path] of [
        ['GET', '/api/v1/rider/payment-methods'],
        ['POST', '/api/v1/rider/payment-methods'],
        ['DELETE', '/api/v1/rider/payment-methods/pm-1'],
        ['POST', '/api/v1/rides/ride-fixture-1/tip'],
        ['GET', '/api/v1/promotions'],
        ['GET', '/api/v1/places/geocode?lat=1&lng=2'],
        ['GET', '/api/v1/geo/isochrone'],
        ['GET', '/api/v1/heatmap'],
        ['POST', '/api/v1/auth/social'],
        ['POST', '/api/v1/device-tokens'],
        ['GET', '/api/v1/driver/rides/queue'],
        ['GET', '/api/v1/driver/rides/ride-fixture-1/rider'],
      ]) {
        const response = await call(path, { method });
        expect(response.status).toBe(200);
        await response.json();
      }
    });
  });

  it('serves cursor envelopes for history and ratings with no legacy pagination fields', async () => {
    await withMocks({}, async () => {
      const legacyFields = ['page', 'per_page', 'total', 'total_pages'];
      for (const path of ['/api/v1/rides/history', '/api/v1/driver/rides/history']) {
        const response = await call(path);
        expect(response.status).toBe(200);
        const body = await response.json() as Record<string, unknown>;
        expect(Array.isArray(body.rides)).toBe(true);
        expect(body.has_more).toBe(false);
        expect(body.next_cursor).toBeUndefined();
        for (const legacy of legacyFields) expect(body).not.toHaveProperty(legacy);
      }
      for (const path of ['/api/v1/rider/ratings', '/api/v1/driver/ratings']) {
        const response = await call(path);
        expect(response.status).toBe(200);
        const body = await response.json() as Record<string, unknown>;
        expect(body.ratings).toEqual([]);
        expect(body.has_more).toBe(false);
        expect(body.next_cursor).toBeUndefined();
        for (const legacy of legacyFields) expect(body).not.toHaveProperty(legacy);
      }
    });
  });

  it('serves ETag/304 for supported per-user GETs and keeps /rides/current no-store', async () => {
    await withMocks({}, async () => {
      const profile = await call('/api/v1/rider/me');
      expect(profile.status).toBe(200);
      const etag = profile.headers.get('etag');
      expect(etag).toMatch(/^".+"$/);
      expect(profile.headers.get('cache-control')).toBe('private, no-cache');

      for (const validator of [etag!, `W/${etag!}`, `"other", ${etag!}`, '*']) {
        const revalidated = await call('/api/v1/rider/me', {
          headers: { 'If-None-Match': validator },
        });
        expect(revalidated.status).toBe(304);
        expect(await revalidated.text()).toBe('');
        expect(revalidated.headers.get('etag')).toBe(etag);
      }

      const missing = await call('/api/v1/rides/ride-does-not-exist');
      expect(missing.status).toBe(404);
      expect(missing.headers.get('etag')).toBeNull();
      expect(missing.headers.get('cache-control')).toBe('no-store');

      const current = await call('/api/v1/rides/current');
      expect(current.status).toBe(200);
      expect(current.headers.get('etag')).toBeNull();
    });
  });

  it('provides promotion fixtures with server integer-cent apply responses', async () => {
    await withMocks({ promotionsEnabled: true }, async () => {
      const versionResponse = await (await call('/api/v1/version')).json() as {
        features?: { promotions?: { enabled?: boolean } };
      };
      expect(versionResponse.features?.promotions?.enabled).toBe(true);

      const list = await (await call('/api/v1/promotions?limit=20')).json() as {
        promotions: Array<{ code: string; discount_cents: number }>;
      };
      expect(list.promotions[0]).toMatchObject({ code: 'WELCOME10', discount_cents: 100 });

      const evaluated = await call('/api/v1/promotions/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: 'WELCOME10',
          region_id: 'cr-sj',
          currency: 'USD',
          vehicle_type: 'sedan',
          fare_cents: 711,
        }),
      });
      expect(evaluated.status).toBe(200);
      expect(await evaluated.json()).toMatchObject({
        redeemed: false,
        base_fare_cents: 711,
        discount_cents: 100,
        final_fare_cents: 611,
        currency: 'USD',
      });

      const conflict = await call('/api/v1/promotions/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: 'UNKNOWN', fare_cents: 711 }),
      });
      expect(conflict.status).toBe(404);
    });
  });

  it('classifies auth failures as 4xx and unmocked routes as 5xx', async () => {
    await withMocks({ scenario: 'unauthorized' }, async () => {
      const protectedResponse = await call('/api/v1/rides/current');
      expect(protectedResponse.status).toBe(401);
      expect(await protectedResponse.json()).toEqual({ error: { code: 'UNAUTHORIZED', message: 'authentication required' } });
      const publicResponse = await call('/api/v1/auth/login', { method: 'POST', body: '{}' });
      expect(publicResponse.status).toBe(200);
    });
    await withMocks({}, async () => {
      const response = await call('/api/v1/not-a-route');
      expect(response.status).toBe(500);
      const body = await response.json() as { error: { code: string } };
      expect(body.error.code).toBe('INTERNAL');
    });
  });
});
