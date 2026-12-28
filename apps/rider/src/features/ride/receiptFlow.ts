import type { HandlerRideReceiptResponse } from '@ride-hailing/api-client';

export type ReceiptLoadOutcome =
  | { readonly kind: 'loaded'; readonly receipt: HandlerRideReceiptResponse }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'stale' };

export interface ReceiptLoadOptions {
  readonly rideId: string;
  readonly fetchReceipt: (rideId: string) => Promise<HandlerRideReceiptResponse>;
  readonly isCurrent: () => boolean;
  readonly messageForError: (error: unknown) => string;
}

/**
 * Guarded `GET /rides/:id/receipt` load used by the completion receipt and its
 * Retry action. A stale response or failure after the ride/screen changed is
 * reported as stale so the caller never paints another ride's receipt.
 */
export async function loadReceipt(options: ReceiptLoadOptions): Promise<ReceiptLoadOutcome> {
  if (!options.isCurrent()) return { kind: 'stale' };
  try {
    const receipt = await options.fetchReceipt(options.rideId);
    if (!options.isCurrent()) return { kind: 'stale' };
    return { kind: 'loaded', receipt };
  } catch (cause) {
    if (!options.isCurrent()) return { kind: 'stale' };
    return { kind: 'error', message: options.messageForError(cause) };
  }
}
