import { formatCents, formatMoney } from '@ride-hailing/api-client';

const VALID_CURRENCY = /^[A-Za-z]{3}$/;

function usableCurrency(currency: string | undefined): string | undefined {
  return currency !== undefined && VALID_CURRENCY.test(currency) ? currency : undefined;
}

/** Ride and estimate amounts arrive in major units; receipts use `receipt.breakdown` minor units. */
export function formatApiMoney(major: number | undefined, currency: string | undefined): string {
  const code = usableCurrency(currency);
  if (code === undefined || typeof major !== 'number' || !Number.isFinite(major)) {
    return 'Price unavailable';
  }
  return formatMoney(major, code);
}

/** Earnings-style amounts are cents; receipt money is formatted from integer minor units. */
export function formatApiCents(cents: number | undefined, currency: string | undefined): string {
  const code = usableCurrency(currency);
  if (code === undefined || typeof cents !== 'number' || !Number.isFinite(cents)) {
    return 'Amount unavailable';
  }
  return formatCents(cents, code);
}

/** vehicle_type is a price-tier label; dispatch never consumes it. */
export function tierIdFor(vehicleType: string | undefined, index: number): string {
  const normalized = vehicleType?.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return normalized && normalized.length > 0 ? normalized : `tier-${index + 1}`;
}

export function tierLabelFor(vehicleType: string | undefined, index: number): string {
  const label = vehicleType?.trim();
  return label && label.length > 0 ? label : `Price tier ${index + 1}`;
}
