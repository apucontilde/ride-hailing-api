export type TripStateRailStage = 'enroute' | 'arrived' | 'in_progress' | 'completed';

const LABELS = ['Accepted', 'At pickup', 'In progress', 'Complete'] as const;

export function tripStateRailIndex(stage: TripStateRailStage): number {
  switch (stage) {
    case 'enroute': return 0;
    case 'arrived': return 1;
    case 'in_progress': return 2;
    case 'completed': return 3;
  }
}

export function tripStateRailCopy(stage: TripStateRailStage): { primary: string; eyebrow: string } {
  switch (stage) {
    case 'enroute': return { primary: 'En route to pickup', eyebrow: 'TRIP' };
    case 'arrived': return { primary: 'At pickup', eyebrow: 'PICKUP' };
    case 'in_progress': return { primary: 'Ride in progress', eyebrow: 'LIVE TRIP' };
    case 'completed': return { primary: 'Trip complete', eyebrow: 'RECEIPT' };
  }
}

export function tripStateRailLabels(): readonly string[] {
  return LABELS;
}
