import { useRef } from 'react';

export interface LiveStatusCopy {
  readonly primary: string;
  readonly eyebrow?: string | undefined;
  readonly supporting?: string | undefined;
}

export interface LiveStatusSnapshot {
  readonly key: string;
  readonly primary: string;
  readonly eyebrow?: string | undefined;
  readonly supporting?: string | undefined;
}

function liveStatusKey(copy: LiveStatusCopy): string {
  return `${copy.primary}\u0000${copy.eyebrow ?? ''}\u0000${copy.supporting ?? ''}`;
}

/** One concise sentence for the status live region. */
export function liveStatusAnnouncement(copy: LiveStatusCopy): string {
  return copy.supporting ? `${copy.primary}. ${copy.supporting}` : copy.primary;
}

/**
 * Pure dedup transition: identical status copy keeps the exact same snapshot
 * object so rerenders from driver-location fixes never churn the polite live
 * region. Any change to primary, eyebrow, or supporting text yields a new
 * snapshot so the status change is announced once.
 */
export function nextLiveStatusSnapshot(
  previous: LiveStatusSnapshot | undefined,
  copy: LiveStatusCopy,
): LiveStatusSnapshot {
  const key = liveStatusKey(copy);
  if (previous !== undefined && previous.key === key) return previous;
  return {
    key,
    primary: copy.primary,
    ...(copy.eyebrow === undefined ? {} : { eyebrow: copy.eyebrow }),
    ...(copy.supporting === undefined ? {} : { supporting: copy.supporting }),
  };
}

export function useStableLiveStatus(copy: LiveStatusCopy): LiveStatusSnapshot {
  const ref = useRef<LiveStatusSnapshot | undefined>(undefined);
  const next = nextLiveStatusSnapshot(ref.current, copy);
  if (next !== ref.current) ref.current = next;
  return next;
}
