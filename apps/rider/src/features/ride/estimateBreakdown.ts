import type { HandlerEstimate } from '@ride-hailing/api-client';
import { formatApiMoney } from './format';
import { formatMultiplier, formatUpliftPct } from './receiptBreakdown';

export interface EstimateBreakdownRow {
  readonly label: string;
  readonly value: string;
}

/** Selected-tier breakdown; amounts are API major units in the API currency. */
export function estimateBreakdownRows(
  estimate: HandlerEstimate,
  fallbackCurrency: string | undefined,
): EstimateBreakdownRow[] {
  const currency = estimate.currency ?? fallbackCurrency;
  const rows: EstimateBreakdownRow[] = [
    { label: 'Base fare', value: formatApiMoney(estimate.base_fare, currency) },
    { label: 'Distance fare', value: formatApiMoney(estimate.distance_fare, currency) },
    { label: 'Time fare', value: formatApiMoney(estimate.time_fare, currency) },
  ];

  const conditions = formatMultiplier(estimate.surge_multiplier);
  if (conditions !== undefined) rows.push({ label: 'Conditions multiplier', value: conditions });
  const demand = formatMultiplier(estimate.demand_multiplier);
  if (demand !== undefined) rows.push({ label: 'Demand multiplier', value: demand });
  const supply = formatMultiplier(estimate.supply_multiplier);
  if (supply !== undefined) rows.push({ label: 'Supply multiplier', value: supply });
  const uplift = formatUpliftPct(estimate.grade_uplift_pct);
  if (uplift !== undefined) rows.push({ label: 'Grade uplift', value: uplift });

  rows.push({ label: 'Total', value: formatApiMoney(estimate.total, currency) });
  return rows;
}
