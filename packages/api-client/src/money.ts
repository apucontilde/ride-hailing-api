// Money units are NOT uniform on this API (docs/swagger.json has no unit
// annotation):
//   - rides, estimates and receipts use MAJOR currency units (dollars);
//   - driver earnings and withdrawals use INTEGER CENTS (1250 = 12.50).
// Always render the currency returned by the response (fare_currency / currency)
// and never hardcode a symbol or round to whole units.
export function centsToMajor(cents: number): number {
  return cents / 100;
}

export function majorToCents(major: number): number {
  return Math.round(major * 100);
}

export function formatMoney(major: number, currency: string, locale?: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(major);
}

export function formatCents(cents: number, currency: string, locale?: string): string {
  return formatMoney(centsToMajor(cents), currency, locale);
}
