import { describe, expect, it } from 'vitest';
import {
  createPaymentReceivedController,
  createPaymentReceivedKey,
} from '../src/core/paymentReceived';
import { mergePaymentSnapshots } from '../src/core/paymentState';

function keys(...values: string[]): () => string {
  let index = 0;
  return () => values[index++] ?? '';
}

describe('Payment Received prompt session controller', () => {
  it('auto-prompts once only for eligible completed Cash + pending with a resolved total', () => {
    const controller = createPaymentReceivedController({ newKey: keys('k1') });
    const input = { accountKey: 'acct-a', rideId: 'ride-1', eligible: true, total: '$19.50' };

    expect(controller.autoPrompt({ ...input, eligible: false })).toBe(false);
    expect(controller.getPromptStatus('acct-a', 'ride-1')).toBe('unseen');
    expect(controller.autoPrompt({ ...input, total: undefined })).toBe(false);
    expect(controller.autoPrompt({ ...input, total: '   ' })).toBe(false);
    expect(controller.getPromptStatus('acct-a', 'ride-1')).toBe('unseen');

    expect(controller.autoPrompt(input)).toBe(true);
    expect(controller.getPromptStatus('acct-a', 'ride-1')).toBe('prompted');
    const window = controller.getWindowFor('acct-a', 'ride-1');
    expect(window).toMatchObject({
      open: true,
      accountKey: 'acct-a',
      rideId: 'ride-1',
      source: 'auto',
      promptStatus: 'prompted',
      total: { status: 'ready', total: '$19.50' },
      busy: false,
      locked: false,
    });
    expect(window).not.toHaveProperty('idempotencyKey');

    // Duplicate loadCompletion/reconnect never re-opens/alters the open window.
    expect(controller.autoPrompt(input)).toBe(false);
    expect(controller.getWindowFor('acct-a', 'ride-1')).toEqual(window);
    // Even changing total/eligibility while open does not dismiss it.
    expect(controller.autoPrompt({ ...input, eligible: false, total: '$1.00' })).toBe(false);
    expect(controller.getWindowFor('acct-a', 'ride-1')).toEqual(window);
  });

  it('Not now suppresses automatic prompts while manual reopen remains allowed', () => {
    const controller = createPaymentReceivedController();
    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-1',
      eligible: true,
      total: '$19.50',
    })).toBe(true);
    expect(controller.dismiss('acct-a', 'ride-1')).toBe(true);
    expect(controller.getPromptStatus('acct-a', 'ride-1')).toBe('dismissed');
    expect(controller.getWindowFor('acct-a', 'ride-1')).toBeUndefined();

    // Reconnect/retry auto prompt does not reprompt dismissed rides.
    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-1',
      eligible: true,
      total: '$19.50',
    })).toBe(false);
    expect(controller.getPromptStatus('acct-a', 'ride-1')).toBe('dismissed');

    // Manual reopen from receipt/history stays allowed; loading total defaults.
    expect(controller.openManual({ accountKey: 'acct-a', rideId: 'ride-1' })).toBe(true);
    expect(controller.getWindowFor('acct-a', 'ride-1')).toMatchObject({
      source: 'manual',
      total: { status: 'loading' },
    });
    expect(controller.dismiss('acct-a', 'ride-1')).toBe(true);
    expect(controller.openManual({
      accountKey: 'acct-a',
      rideId: 'ride-1',
      total: '$19.50',
    })).toBe(true);
    expect(controller.getWindowFor('acct-a', 'ride-1')?.total).toEqual({
      status: 'ready',
      total: '$19.50',
    });
  });

  it('confirmed payments never auto/re-prompt and Done/reconnect do not reopen retired rides', () => {
    const controller = createPaymentReceivedController({ newKey: keys('k1', 'k2') });
    const input = { accountKey: 'acct-a', rideId: 'ride-1', eligible: true, total: '$19.50' };
    expect(controller.autoPrompt(input)).toBe(true);
    const intent = controller.beginConfirm('acct-a', 'ride-1');
    expect(intent).toBeDefined();
    expect(controller.confirmSucceeded('acct-a', 'ride-1')).toBe(true);
    expect(controller.getPromptStatus('acct-a', 'ride-1')).toBe('confirmed');
    expect(controller.getWindowFor('acct-a', 'ride-1')).toBeUndefined();
    expect(controller.autoPrompt(input)).toBe(false);
    expect(controller.openManual({ accountKey: 'acct-a', rideId: 'ride-1', total: '$19.50' })).toBe(false);
    expect(controller.confirmSucceeded('acct-a', 'ride-1')).toBe(false);

    // Retiring after completion keeps confirmed; retiring an unseen ride suppresses prompts.
    controller.retireRide('acct-a', 'ride-1');
    expect(controller.getPromptStatus('acct-a', 'ride-1')).toBe('confirmed');
    controller.retireRide('acct-a', 'ride-2');
    expect(controller.getPromptStatus('acct-a', 'ride-2')).toBe('dismissed');
    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-2',
      eligible: true,
      total: '$12.00',
    })).toBe(false);
  });

  it('keys prompts by account and resets on sign-out/session/account switch', () => {
    const controller = createPaymentReceivedController();
    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-1',
      eligible: true,
      total: '$19.50',
    })).toBe(true);
    expect(controller.dismiss('acct-a', 'ride-1')).toBe(true);

    // Different account sees its own unseen ride state (no cross-account leak).
    expect(controller.getPromptStatus('acct-b', 'ride-1')).toBe('unseen');
    expect(controller.autoPrompt({
      accountKey: 'acct-b',
      rideId: 'ride-1',
      eligible: true,
      total: '$10.00',
    })).toBe(true);
    expect(controller.getWindowFor('acct-b', 'ride-1')?.total).toEqual({
      status: 'ready',
      total: '$10.00',
    });

    controller.resetSession();
    expect(controller.getPromptStatus('acct-a', 'ride-1')).toBe('unseen');
    expect(controller.getPromptStatus('acct-b', 'ride-1')).toBe('unseen');
    expect(controller.getWindowFor('acct-b', 'ride-1')).toBeUndefined();

    // Account-scoped reset leaves other accounts intact.
    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-1',
      eligible: true,
      total: '$19.50',
    })).toBe(true);
    expect(controller.autoPrompt({
      accountKey: 'acct-b',
      rideId: 'ride-1',
      eligible: true,
      total: '$10.00',
    })).toBe(false);
    controller.resetAccount('acct-a');
    expect(controller.getPromptStatus('acct-a', 'ride-1')).toBe('unseen');
    expect(controller.getWindowFor('acct-a', 'ride-1')).toBeUndefined();

    controller.resetRide('acct-b', 'ride-1');
    expect(controller.getPromptStatus('acct-b', 'ride-1')).toBe('unseen');
  });
});

describe('Payment Received total loading/error/retry', () => {
  it('disables confirm until the server total resolves and never fabricates one', () => {
    const controller = createPaymentReceivedController({ newKey: keys('k1') });
    expect(controller.openManual({ accountKey: 'acct-a', rideId: 'ride-1' })).toBe(true);
    expect(controller.getWindowFor('acct-a', 'ride-1')?.total).toEqual({ status: 'loading' });
    expect(controller.beginConfirm('acct-a', 'ride-1')).toBeUndefined();
    expect(controller.getWindowFor('acct-a', 'ride-1')?.busy).toBe(false);

    expect(controller.totalResolved('acct-a', 'ride-1', '')).toBe(false);
    expect(controller.totalResolved('acct-a', 'ride-1', '   ')).toBe(false);
    expect(controller.getWindowFor('acct-a', 'ride-1')?.total).toEqual({ status: 'loading' });
    expect(controller.beginConfirm('acct-a', 'ride-1')).toBeUndefined();

    expect(controller.totalFailed('acct-a', 'ride-1', 'total unavailable')).toBe(true);
    expect(controller.getWindowFor('acct-a', 'ride-1')?.total).toEqual({
      status: 'error',
      message: 'total unavailable',
    });
    expect(controller.beginConfirm('acct-a', 'ride-1')).toBeUndefined();

    expect(controller.beginTotalLoad('acct-a', 'ride-1')).toBe(true);
    expect(controller.getWindowFor('acct-a', 'ride-1')?.total).toEqual({ status: 'loading' });
    expect(controller.totalResolved('acct-a', 'ride-1', '$19.50')).toBe(true);
    expect(controller.beginConfirm('acct-a', 'ride-1')?.idempotencyKey).toBe('k1');
  });

  it('keeps a stale errored window intact across duplicate completion reloads', () => {
    const controller = createPaymentReceivedController({ newKey: keys('k1') });
    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-1',
      eligible: true,
      total: '$19.50',
    })).toBe(true);
    expect(controller.beginConfirm('acct-a', 'ride-1')?.idempotencyKey).toBe('k1');
    expect(controller.confirmFailed('acct-a', 'ride-1', {
      message: 'Network unavailable',
      retryable: true,
    })).toBe(true);
    const errored = controller.getWindowFor('acct-a', 'ride-1');
    expect(errored).toMatchObject({
      busy: false,
      error: 'Network unavailable',
      errorRetryable: true,
      idempotencyKey: 'k1',
    });

    // A duplicate loadCompletion/autoPrompt neither re-opens nor clears the error.
    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-1',
      eligible: true,
      total: '$19.50',
    })).toBe(false);
    expect(controller.getWindowFor('acct-a', 'ride-1')).toEqual(errored);
  });
});

describe('Payment Received confirm/idempotency lifecycle', () => {
  it('uses one fresh key per attempt, reuses it for inline Retry and discards on close/reopen/success', () => {
    const controller = createPaymentReceivedController({ newKey: keys('key-1', 'key-2', 'key-3') });
    const open = () => {
      expect(controller.autoPrompt({
        accountKey: 'acct-a',
        rideId: 'ride-1',
        eligible: true,
        total: '$19.50',
      })).toBe(true);
    };

    open();
    const first = controller.beginConfirm('acct-a', 'ride-1');
    expect(first).toEqual({ accountKey: 'acct-a', rideId: 'ride-1', idempotencyKey: 'key-1' });
    // Single-flight: duplicate concurrent press returns undefined.
    expect(controller.beginConfirm('acct-a', 'ride-1')).toBeUndefined();
    expect(controller.retryConfirm('acct-a', 'ride-1')).toBeUndefined();

    // Busy locks dismissal (Not now/Escape/backdrop/back).
    expect(controller.dismiss('acct-a', 'ride-1')).toBe(false);
    expect(controller.getWindowFor('acct-a', 'ride-1')?.busy).toBe(true);

    // Retryable network/5xx/429 failure keeps the exact key for inline Retry.
    expect(controller.confirmFailed('acct-a', 'ride-1', {
      message: 'Service unavailable',
      retryable: true,
    })).toBe(true);
    const retry = controller.retryConfirm('acct-a', 'ride-1');
    expect(retry).toEqual({ accountKey: 'acct-a', rideId: 'ride-1', idempotencyKey: 'key-1' });
    expect(controller.retryConfirm('acct-a', 'ride-1')).toBeUndefined();

    // Repeated retryable failure still reuses the exact key; explicit beginConfirm reuses too.
    expect(controller.confirmFailed('acct-a', 'ride-1', {
      message: 'Too many requests',
      retryable: true,
    })).toBe(true);
    expect(controller.beginConfirm('acct-a', 'ride-1')?.idempotencyKey).toBe('key-1');

    // Success discards key and closes; a new ride attempt gets a fresh key.
    expect(controller.confirmSucceeded('acct-a', 'ride-1')).toBe(true);
    expect(controller.getPromptStatus('acct-a', 'ride-1')).toBe('confirmed');
    expect(controller.getWindowFor('acct-a', 'ride-1')).toBeUndefined();

    // New reopen/attempt after Not now gets a fresh key (discard on close).
    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-2',
      eligible: true,
      total: '$8.00',
    })).toBe(true);
    expect(controller.beginConfirm('acct-a', 'ride-2')?.idempotencyKey).toBe('key-2');
    expect(controller.confirmFailed('acct-a', 'ride-2', { message: 'retry', retryable: true })).toBe(true);
    expect(controller.dismiss('acct-a', 'ride-2')).toBe(true);
    expect(controller.getWindowFor('acct-a', 'ride-2')).toBeUndefined();
    expect(controller.openManual({
      accountKey: 'acct-a',
      rideId: 'ride-2',
      total: '$8.00',
    })).toBe(true);
    expect(controller.getWindowFor('acct-a', 'ride-2')?.idempotencyKey).toBeUndefined();
    expect(controller.beginConfirm('acct-a', 'ride-2')?.idempotencyKey).toBe('key-3');
  });

  it('requires a non-empty client-side key before entering busy/network state', () => {
    const controller = createPaymentReceivedController({ newKey: keys('', '   ', 'key-ok') });
    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-1',
      eligible: true,
      total: '$19.50',
    })).toBe(true);
    expect(controller.beginConfirm('acct-a', 'ride-1')).toBeUndefined();
    expect(controller.getWindowFor('acct-a', 'ride-1')).toMatchObject({ busy: false });
    expect(controller.getWindowFor('acct-a', 'ride-1')?.idempotencyKey).toBeUndefined();
    expect(controller.beginConfirm('acct-a', 'ride-1')).toBeUndefined();
    expect(controller.getWindowFor('acct-a', 'ride-1')?.busy).toBe(false);
    expect(controller.beginConfirm('acct-a', 'ride-1')?.idempotencyKey).toBe('key-ok');
  });

  it('keeps non-retryable generic failures visible without Retry and reconciles 409/404', () => {
    const controller = createPaymentReceivedController({ newKey: keys('k1', 'k2', 'k3') });
    const open = (rideId: string) => {
      expect(controller.autoPrompt({
        accountKey: 'acct-a',
        rideId,
        eligible: true,
        total: '$19.50',
      })).toBe(true);
    };

    open('ride-1');
    expect(controller.beginConfirm('acct-a', 'ride-1')?.idempotencyKey).toBe('k1');
    expect(controller.confirmFailed('acct-a', 'ride-1', {
      message: 'Public validation error',
      retryable: false,
    })).toBe(true);
    expect(controller.getWindowFor('acct-a', 'ride-1')).toMatchObject({
      busy: false,
      error: 'Public validation error',
      errorRetryable: false,
      locked: true,
    });
    expect(controller.retryConfirm('acct-a', 'ride-1')).toBeUndefined();
    expect(controller.beginConfirm('acct-a', 'ride-1')).toBeUndefined();
    expect(controller.dismiss('acct-a', 'ride-1')).toBe(true);

    // 409 conflict: closes window, disables action, records public notice without key reuse.
    open('ride-2');
    expect(controller.beginConfirm('acct-a', 'ride-2')?.idempotencyKey).toBe('k2');
    expect(controller.reconcileConflict('acct-a', 'ride-2', 'Cash is not available for this ride')).toBe(true);
    expect(controller.getWindowFor('acct-a', 'ride-2')).toBeUndefined();
    expect(controller.getPromptStatus('acct-a', 'ride-2')).toBe('dismissed');
    expect(controller.getNotice()).toEqual({
      accountKey: 'acct-a',
      rideId: 'ride-2',
      kind: 'conflict',
      message: 'Cash is not available for this ride',
    });
    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-2',
      eligible: true,
      total: '$19.50',
    })).toBe(false);

    // 404 ride unavailable: same close/stop behavior with its own notice kind.
    open('ride-3');
    expect(controller.beginConfirm('acct-a', 'ride-3')?.idempotencyKey).toBe('k3');
    expect(controller.reconcileUnavailable('acct-a', 'ride-3', 'Ride not found')).toBe(true);
    expect(controller.getPromptStatus('acct-a', 'ride-3')).toBe('dismissed');
    expect(controller.getNotice()).toEqual({
      accountKey: 'acct-a',
      rideId: 'ride-3',
      kind: 'unavailable',
      message: 'Ride not found',
    });
    controller.clearNotice();
    expect(controller.getNotice()).toBeUndefined();
  });

  it('prevents duplicate transport calls across concurrent confirms and keeps paid state across partial refresh failure', async () => {
    const controller = createPaymentReceivedController({ newKey: keys('key-1') });
    const calls: Array<{ key: string }> = [];
    const transport = async (intent: { readonly idempotencyKey: string }) => {
      calls.push({ key: intent.idempotencyKey });
      return { ride: { id: 'ride-1', payment_status: 'paid', payment_method_type: 'cash', version: 6 } };
    };

    expect(controller.autoPrompt({
      accountKey: 'acct-a',
      rideId: 'ride-1',
      eligible: true,
      total: '$19.50',
    })).toBe(true);
    const confirm = async (): Promise<void> => {
      const intent = controller.beginConfirm('acct-a', 'ride-1');
      if (!intent) return;
      await transport(intent);
    };
    await Promise.all([confirm(), confirm()]);
    expect(calls).toEqual([{ key: 'key-1' }]);

    // Confirm success marks confirmed; a separate refresh failure cannot revert it.
    controller.confirmSucceeded('acct-a', 'ride-1');
    const paid = {
      status: 'paid' as const,
      methodType: 'cash' as const,
      paidAt: '2026-12-30T10:00:00Z',
      version: 6,
    };
    let snapshot = mergePaymentSnapshots(
      { status: 'pending', methodType: 'cash', version: 5 },
      paid,
    );
    const refreshOutcome = await Promise.resolve().then(() => {
      throw new Error('history refresh failed');
    }).catch((error: unknown) => ({
      refreshError: error instanceof Error ? error.message : String(error),
    }));
    expect(refreshOutcome.refreshError).toBe('history refresh failed');
    expect(controller.getPromptStatus('acct-a', 'ride-1')).toBe('confirmed');
    expect(controller.getWindowFor('acct-a', 'ride-1')).toBeUndefined();
    expect(calls).toHaveLength(1);

    // A deferred pending GET after confirm merges monotonically to paid.
    snapshot = mergePaymentSnapshots(snapshot, {
      status: 'pending',
      methodType: 'cash',
      version: 5,
    });
    expect(snapshot).toEqual(paid);
  });

  it('generates unique non-empty idempotency keys by default', () => {
    const first = createPaymentReceivedKey();
    const second = createPaymentReceivedKey();
    expect(first).toMatch(/^payment-received-/);
    expect(second).toMatch(/^payment-received-/);
    expect(first.trim().length).toBeGreaterThan(0);
    expect(first).not.toBe(second);
  });
});
