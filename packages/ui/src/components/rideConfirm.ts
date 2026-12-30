import type { Density, TokenMode } from '../theme/types';

/** Role-agnostic final-review sheet contracts (all display strings pre-formatted). */

export interface RideConfirmStopView {
  /** Row label, e.g. `Stop 1`. */
  readonly label: string;
  /** Optional address/label detail; omitted when the stop has no label. */
  readonly detail?: string;
}

export interface RideConfirmBreakdownRow {
  readonly label: string;
  readonly value: string;
}

export interface RideConfirmTestIDs {
  readonly root?: string;
  readonly pickup?: string;
  readonly dropoff?: string;
  readonly stops?: string;
  readonly stopPrefix?: string;
  readonly tier?: string;
  readonly payment?: string;
  readonly total?: string;
  readonly submit?: string;
  readonly dismiss?: string;
  readonly error?: string;
}

export interface ResolvedRideConfirmTestIDs {
  readonly root?: string;
  readonly pickup?: string;
  readonly dropoff?: string;
  readonly stops?: string;
  readonly stopPrefix?: string;
  readonly tier?: string;
  readonly payment?: string;
  readonly total?: string;
  readonly submit?: string;
  readonly dismiss?: string;
  readonly error?: string;
}

export function resolveRideConfirmTestIDs(
  prefix: string | undefined,
  overrides: RideConfirmTestIDs | undefined,
): ResolvedRideConfirmTestIDs {
  const make = (suffix: string, override: string | undefined): string | undefined =>
    override ?? (prefix === undefined ? undefined : `${prefix}-${suffix}`);
  return {
    root: overrides?.root ?? prefix,
    pickup: make('pickup', overrides?.pickup),
    dropoff: make('dropoff', overrides?.dropoff),
    stops: make('stops', overrides?.stops),
    stopPrefix: overrides?.stopPrefix ?? (prefix === undefined ? undefined : `${prefix}-stop-`),
    tier: make('tier', overrides?.tier),
    payment: make('payment', overrides?.payment),
    total: make('total', overrides?.total),
    submit: make('submit', overrides?.submit),
    dismiss: make('dismiss', overrides?.dismiss),
    error: make('error', overrides?.error),
  };
}

export function rideConfirmStopTestID(
  testIDs: ResolvedRideConfirmTestIDs,
  index: number,
): string | undefined {
  return testIDs.stopPrefix === undefined ? undefined : `${testIDs.stopPrefix}${index}`;
}

export function canSubmitRideConfirmSheet(input: {
  readonly busy: boolean;
  readonly stale: boolean;
  readonly loading: boolean;
  readonly canSubmit: boolean;
}): boolean {
  return input.canSubmit && !input.busy && !input.stale && !input.loading;
}

export interface RideConfirmSheetProps {
  readonly title: string;
  readonly eyebrow?: string;
  readonly pickupLabel: string;
  readonly pickup: string;
  readonly dropoffLabel: string;
  readonly dropoff: string;
  readonly stops: readonly RideConfirmStopView[];
  readonly stopsLabel?: string;
  readonly stopsEmptyLabel?: string;
  readonly routeSummary?: string | undefined;
  readonly routeSummaryLabel?: string;
  readonly tierHeading?: string;
  readonly tierLabel: string;
  readonly tierCaveat: string;
  readonly breakdown: readonly RideConfirmBreakdownRow[];
  readonly totalLabel?: string;
  readonly total: string;
  readonly totalNote?: string | undefined;
  readonly paymentHeading?: string;
  readonly paymentMethod: string;
  readonly paymentDetail?: string | undefined;
  readonly error?: string | undefined;
  readonly stale?: boolean;
  readonly staleMessage?: string;
  readonly refreshLabel?: string;
  readonly onRefresh?: (() => void) | undefined;
  readonly loading?: boolean;
  readonly loadingLabel?: string;
  readonly busy?: boolean;
  readonly submitLabel?: string;
  readonly busyLabel?: string;
  readonly dismissLabel?: string;
  readonly onConfirm: () => void;
  readonly onDismiss: () => void;
  readonly canSubmit?: boolean;
  readonly textScale?: number;
  readonly density?: Density;
  readonly mode?: TokenMode;
  readonly maxHeight?: number;
  readonly breakdownExpanded?: boolean;
  readonly testIDPrefix?: string;
  readonly testIDs?: RideConfirmTestIDs;
}
