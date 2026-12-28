/** Receipt amounts are MAJOR units; earnings are INTEGER CENTS. Keep them apart. */

export interface ReceiptSnapshot {
  readonly currency?: string;
  readonly totalMajor?: number;
  readonly baseMajor?: number;
  readonly distanceMajor?: number;
  readonly timeMajor?: number;
  readonly surgeMultiplier?: number;
  readonly gradeUpliftPct?: number;
}

export interface EarningsSnapshot {
  readonly currency?: string;
  readonly todayCents?: number;
  readonly availableCents?: number;
  readonly monthTotalCents?: number;
  readonly monthTrips?: number;
  readonly completedTrips?: number;
}

function numberField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function receiptFrom(value: unknown): ReceiptSnapshot {
  const root = typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
  const receipt = typeof root.receipt === 'object' && root.receipt !== null
    ? (root.receipt as Record<string, unknown>)
    : {};
  return {
    currency: stringField(receipt.currency),
    totalMajor: numberField(receipt.total),
    baseMajor: numberField(receipt.base_fare),
    distanceMajor: numberField(receipt.distance_fare),
    timeMajor: numberField(receipt.time_fare),
    surgeMultiplier: numberField(receipt.surge_multiplier),
    gradeUpliftPct: numberField(receipt.grade_uplift_pct),
  };
}

export function earningsFrom(value: unknown): EarningsSnapshot {
  const root = typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
  const earnings = typeof root.earnings === 'object' && root.earnings !== null
    ? (root.earnings as Record<string, unknown>)
    : {};
  return {
    currency: stringField(earnings.currency),
    todayCents: numberField(earnings.today_cents),
    availableCents: numberField(earnings.available_cents),
    monthTotalCents: numberField(earnings.month_total_cents),
    monthTrips: numberField(earnings.month_trips),
    completedTrips: numberField(earnings.completed_trips),
  };
}
