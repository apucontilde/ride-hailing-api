// Money units are NOT uniform on this API (docs/openapi.json has no unit
// annotation):
//   - rides and estimates use MAJOR currency units (dollars);
//   - receipt.breakdown, tips, cancellation fees and payment amounts use
//     INTEGER MINOR units scaled by the declared currency exponent;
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

/** Formats integer minor units with an explicit currency exponent (USD 2, JPY 0, KWD 3...). */
export function formatMinor(
  minor: number,
  currency: string,
  exponent: number,
  locale?: string,
): string {
  const major = minor / 10 ** exponent;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
  }).format(major);
}

/** Standard ISO-4217 minor-unit exponent derived from Intl (for responses without one). */
export function currencyMinorUnitExponent(currency: string, locale?: string): number | undefined {
  try {
    const options = new Intl.NumberFormat(locale, { style: 'currency', currency }).resolvedOptions();
    return Number.isInteger(options.maximumFractionDigits)
      ? options.maximumFractionDigits
      : undefined;
  } catch {
    return undefined;
  }
}
