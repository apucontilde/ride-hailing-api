// WS `ride.updated` PlaceInfo fixtures. The wire object keeps the legacy raw
// lat/lng/address and adds optional nullable snapped road coordinates.
import { ADDRESSES, COORDS, SNAPPED_COORDS } from './constants.js';

export type PlaceInfoFixture = {
  lat: number;
  lng: number;
  address: string;
  snapped_lat?: number | null;
  snapped_lng?: number | null;
};

/** PlaceInfo on `ride.updated` pickup with additive snapped road coordinates. */
export const snappedPickupPlace: PlaceInfoFixture = {
  lat: COORDS.pickup.lat,
  lng: COORDS.pickup.lng,
  address: ADDRESSES.pickup,
  snapped_lat: SNAPPED_COORDS.pickup.lat,
  snapped_lng: SNAPPED_COORDS.pickup.lng,
};

/** PlaceInfo on `ride.updated` dropoff (including destination-change dropoff). */
export const snappedDropoffPlace: PlaceInfoFixture = {
  lat: COORDS.dropoff.lat,
  lng: COORDS.dropoff.lng,
  address: ADDRESSES.dropoff,
  snapped_lat: SNAPPED_COORDS.dropoff.lat,
  snapped_lng: SNAPPED_COORDS.dropoff.lng,
};

/** Legacy raw-only PlaceInfo (no snapped fields) for raw-fallback tests. */
export const rawPickupPlace: PlaceInfoFixture = {
  lat: COORDS.pickup.lat,
  lng: COORDS.pickup.lng,
  address: ADDRESSES.pickup,
};

export const rawDropoffPlace: PlaceInfoFixture = {
  lat: COORDS.dropoff.lat,
  lng: COORDS.dropoff.lng,
  address: ADDRESSES.dropoff,
};
