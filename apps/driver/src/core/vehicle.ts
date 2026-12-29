import type { HandlerPutDriverVehicleRequest } from '@ride-hailing/api-client';
import { toApiFailure } from '@poc/core';
import { asRecord, optionalString, parseVersion } from './model';

export const DRIVER_VEHICLE_TYPES = [
  'sedan',
  'suv',
  'hatchback',
  'van',
  'premium',
  'motorcycle',
  'bicycle',
] as const;

export type DriverVehicleType = (typeof DRIVER_VEHICLE_TYPES)[number];

export const DRIVER_VEHICLE_TYPE_LABELS: Record<DriverVehicleType, string> = {
  sedan: 'Sedan',
  suv: 'SUV',
  hatchback: 'Hatchback',
  van: 'Van',
  premium: 'Premium',
  motorcycle: 'Motorcycle',
  bicycle: 'Bicycle',
};

export const DRIVER_VEHICLE_TEXT_MAX = 64;
export const DRIVER_VEHICLE_YEAR_MIN = 1980;
export const DRIVER_VEHICLE_CONFLICT_MESSAGE =
  'vehicle details were modified; refresh and retry';

/** Safe view model of the active driver vehicle returned by GET/PUT /driver/me/vehicle. */
export interface DriverVehicle {
  readonly id?: string;
  readonly make: string;
  readonly model: string;
  readonly color: string;
  readonly year: number;
  readonly plateNumber: string;
  readonly vehicleType: DriverVehicleType;
  readonly version?: number;
}

/** Editable draft: all values are strings so blank fields never invent defaults. */
export interface DriverVehicleDraft {
  readonly make: string;
  readonly model: string;
  readonly color: string;
  readonly year: string;
  readonly plateNumber: string;
  readonly vehicleType: DriverVehicleType | '';
}

export type DriverVehicleDraftField = keyof DriverVehicleDraft;

export type DriverVehicleDraftErrors = Partial<Record<DriverVehicleDraftField, string>>;

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}

export function isDriverVehicleType(value: unknown): value is DriverVehicleType {
  return typeof value === 'string'
    && (DRIVER_VEHICLE_TYPES as readonly string[]).includes(value);
}

/** Mirrors the API's UTC year + 1 upper bound. */
export function driverVehicleYearMax(now: Date = new Date()): number {
  return now.getUTCFullYear() + 1;
}

function requiredText(value: unknown): string | undefined {
  const text = optionalString(value);
  return text !== undefined && text.trim().length > 0 ? text : undefined;
}

/**
 * Parse `{"vehicle": ...}` defensively. Explicit `null` and malformed/empty
 * payloads return `null` instead of synthesizing a vehicle; server-owned and
 * unknown keys are ignored and `version` uses the shared parseVersion rules.
 */
export function vehicleFromApi(value: unknown): DriverVehicle | null {
  const root = asRecord(value);
  if (!root || !('vehicle' in root)) return null;
  if (root.vehicle === null) return null;
  const record = asRecord(root.vehicle);
  if (!record) return null;

  const make = requiredText(record.make);
  const model = requiredText(record.model);
  const color = requiredText(record.color);
  const plateNumber = requiredText(record.plate_number);
  const vehicleType = record.vehicle_type;
  const year = record.year;

  if (make === undefined || model === undefined || color === undefined || plateNumber === undefined) {
    return null;
  }
  if (typeof year !== 'number' || !Number.isSafeInteger(year) || year < 1) return null;
  if (!isDriverVehicleType(vehicleType)) return null;

  const id = optionalString(record.id);
  const version = parseVersion(record.version);
  return {
    ...(id === undefined ? {} : { id }),
    make,
    model,
    color,
    year,
    plateNumber,
    vehicleType,
    ...(version === undefined ? {} : { version }),
  };
}

export function emptyDriverVehicleDraft(): DriverVehicleDraft {
  return {
    make: '',
    model: '',
    color: '',
    year: '',
    plateNumber: '',
    vehicleType: '',
  };
}

export function draftFromVehicle(vehicle: DriverVehicle | null): DriverVehicleDraft {
  if (!vehicle) return emptyDriverVehicleDraft();
  return {
    make: vehicle.make,
    model: vehicle.model,
    color: vehicle.color,
    year: String(vehicle.year),
    plateNumber: vehicle.plateNumber,
    vehicleType: vehicle.vehicleType,
  };
}

/** Parse the numeric year only when it is a full integer inside the API range. */
export function parseDriverVehicleYear(
  value: string,
  now: Date = new Date(),
): number | undefined {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const year = Number(trimmed);
  if (!Number.isSafeInteger(year)) return undefined;
  if (year < DRIVER_VEHICLE_YEAR_MIN || year > driverVehicleYearMax(now)) return undefined;
  return year;
}

/**
 * Build the strict PUT body from the draft. Adds expected_version only when a
 * previously loaded vehicle carried one; the API never receives server-owned
 * or unknown fields from the client.
 */
export function driverVehicleRequestFromDraft(
  draft: DriverVehicleDraft,
  expectedVersion?: number,
): HandlerPutDriverVehicleRequest {
  const vehicleType = draft.vehicleType.trim().toLowerCase();
  return {
    make: draft.make.trim(),
    model: draft.model.trim(),
    color: draft.color.trim(),
    year: parseDriverVehicleYear(draft.year) ?? Number.NaN,
    plate_number: draft.plateNumber.trim(),
    vehicle_type: vehicleType as DriverVehicleType,
    ...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }),
  };
}

function validateRequiredVehicleText(raw: string, label: string): string | undefined {
  if (hasControlCharacters(raw)) return `Invalid ${label}`;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return `${label} is required`;
  if (Array.from(trimmed).length > DRIVER_VEHICLE_TEXT_MAX) return `Invalid ${label}`;
  return undefined;
}

/**
 * Client-side mirror of the API validation for clear inline guidance and
 * disabled-save UX. The server remains authoritative on every submit.
 */
export function validateDriverVehicleDraft(
  draft: DriverVehicleDraft,
  now: Date = new Date(),
): DriverVehicleDraftErrors {
  const errors: DriverVehicleDraftErrors = {};
  const make = validateRequiredVehicleText(draft.make, 'Make');
  if (make !== undefined) errors.make = make;
  const model = validateRequiredVehicleText(draft.model, 'Model');
  if (model !== undefined) errors.model = model;
  const color = validateRequiredVehicleText(draft.color, 'Color');
  if (color !== undefined) errors.color = color;
  const plate = validateRequiredVehicleText(draft.plateNumber, 'Plate number');
  if (plate !== undefined) errors.plateNumber = plate;

  if (draft.year.trim().length === 0) {
    errors.year = 'Year is required';
  } else if (parseDriverVehicleYear(draft.year, now) === undefined) {
    errors.year = 'Invalid year';
  }

  const vehicleType = draft.vehicleType.trim().toLowerCase();
  if (vehicleType.length === 0) {
    errors.vehicleType = 'Vehicle type is required';
  } else if (!isDriverVehicleType(vehicleType)) {
    errors.vehicleType = 'Invalid vehicle type';
  }
  return errors;
}

export function driverVehicleDraftErrors(
  draft: DriverVehicleDraft,
  now: Date = new Date(),
): DriverVehicleDraftErrors {
  return validateDriverVehicleDraft(draft, now);
}

export function isDriverVehicleDraftValid(
  draft: DriverVehicleDraft,
  now: Date = new Date(),
): boolean {
  return Object.keys(validateDriverVehicleDraft(draft, now)).length === 0;
}

/**
 * A 409 is contextual: only the documented stale-version public message is an
 * optimistic-concurrency conflict. Other 409s are never conflated with it.
 */
export function isStaleDriverVehicleConflict(error: unknown): boolean {
  const failure = toApiFailure(error);
  if (failure.status !== 409 || failure.code !== 'CONFLICT') return false;
  return failure.message.trim().toLowerCase() === DRIVER_VEHICLE_CONFLICT_MESSAGE;
}
