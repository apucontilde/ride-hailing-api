import { describe, expect, it } from 'vitest';
import type { DriverStage } from '../src/core/model';
import { stageAfterRideUpdated } from '../src/core/stage';
import {
  COMPLETED_TRIP_EXIT_ANNOUNCEMENT,
  beginRideLifecycle,
  completedTripResetState,
  endDriverSessionLifecycle,
  exitRideLifecycle,
  initialRideLifecycle,
  isCompletedTripExitDisabled,
  isCurrentRideGeneration,
  isExitedRide,
  isIgnoredRideUpdated,
} from '../src/core/tripExit';

describe('driver completed trip exit', () => {
  it('resets completed-trip state to online/home without touching preserved shell state', () => {
    const reset = completedTripResetState();

    expect(reset).toEqual({
      stage: 'none',
      section: 'home',
      menuOpen: false,
      ride: null,
      receipt: null,
      earnings: null,
      paymentStatus: null,
      completionError: undefined,
      ratingError: undefined,
      messageEta: undefined,
      nearPickup: false,
      appError: undefined,
      busy: false,
      ratingBusy: false,
      offerAnnouncement: COMPLETED_TRIP_EXIT_ANNOUNCEMENT,
    });
    // Online server state, connection, location fix, and pending offer are carried
    // through because the local reset never overwrites them.
    for (const preserved of ['online', 'connection', 'driver', 'offer', 'appearancePreference']) {
      expect(reset).not.toHaveProperty(preserved);
    }
  });

  it('allows exit while rating is idle or failed and only disables during an in-flight rating', () => {
    expect(isCompletedTripExitDisabled(false)).toBe(false);
    expect(isCompletedTripExitDisabled(true)).toBe(true);

    // A failed rating keeps its error in ratingError (separate from completion
    // state) with ratingBusy back to false; exiting still works and clears both.
    const afterFailedRating = {
      stage: 'completed' as DriverStage,
      ratingBusy: false,
      ratingError: 'Could not submit rating',
      completionError: 'Could not load receipt',
    };
    expect(isCompletedTripExitDisabled(afterFailedRating.ratingBusy)).toBe(false);
    const reset = completedTripResetState();
    expect(reset.stage).toBe('none');
    expect(reset.ratingError).toBeUndefined();
    expect(reset.appError).toBeUndefined();
    expect(reset.completionError).toBeUndefined();
  });

  it('ignores delayed ride.updated frames for the exited completed ride', () => {
    const active = initialRideLifecycle();
    const exited = exitRideLifecycle(active, 'r1');

    expect(isExitedRide(exited, 'r1')).toBe(true);
    expect(isIgnoredRideUpdated(exited, undefined, {
      type: 'ride.updated',
      ride_id: 'r1',
      status: 'completed',
    })).toBe(true);
    expect(isIgnoredRideUpdated(exited, undefined, {
      type: 'ride.updated',
      status: 'completed',
    })).toBe(true);

    // Even a non-completion frame for the retired ride cannot re-enter a stage.
    expect(isIgnoredRideUpdated(exited, undefined, {
      type: 'ride.updated',
      ride_id: 'r1',
      status: 'accepted',
    })).toBe(true);
    expect(stageAfterRideUpdated('none', {
      type: 'ride.updated',
      ride_id: 'r1',
      status: 'completed',
    }, undefined)).toBe('completed');
  });

  it('invalidates in-flight restore/receipt work and ignores a cold-start restore of the exited ride', () => {
    const active = initialRideLifecycle();
    const generationAtRestoreStart = active.generation;
    const exited = exitRideLifecycle(active, 'r1');

    expect(isCurrentRideGeneration(exited, generationAtRestoreStart)).toBe(false);
    expect(isCurrentRideGeneration(exited, exited.generation)).toBe(true);
    expect(isExitedRide(exited, 'r1')).toBe(true);
    expect(isExitedRide(exited, 'r2')).toBe(false);

    // A fresh reconnect after exit captures the new generation, but the server
    // may still return the completed ride; its id stays retired.
    const staleRestore = { id: 'r1', status: 'completed' };
    expect(isExitedRide(exited, staleRestore.id)).toBe(true);
  });

  it('accepts a new ride or offer immediately after exit and retires only the old events', () => {
    let lifecycle = exitRideLifecycle(initialRideLifecycle(), 'r1');
    const generationBeforeAccept = lifecycle.generation;
    lifecycle = beginRideLifecycle(lifecycle, 'r2');

    expect(isCurrentRideGeneration(lifecycle, generationBeforeAccept)).toBe(false);
    expect(isIgnoredRideUpdated(lifecycle, 'r2', {
      type: 'ride.updated',
      ride_id: 'r2',
      status: 'accepted',
    })).toBe(false);
    expect(isIgnoredRideUpdated(lifecycle, 'r2', {
      type: 'ride.updated',
      ride_id: 'r1',
      status: 'completed',
    })).toBe(true);
    expect(stageAfterRideUpdated('none', {
      type: 'ride.updated',
      ride_id: 'r2',
      status: 'accepted',
    }, 'r2')).toBe('enroute');

    // Re-accepting the same ride id explicitly clears its retired state.
    const reused = beginRideLifecycle(lifecycle, 'r1');
    expect(isExitedRide(reused, 'r1')).toBe(false);
    expect(isIgnoredRideUpdated(reused, undefined, {
      type: 'ride.updated',
      ride_id: 'r1',
      status: 'accepted',
    })).toBe(false);
  });

  it('sign out clears retired ride ids while still invalidating in-flight work', () => {
    const exited = exitRideLifecycle(initialRideLifecycle(), 'r1');
    const ended = endDriverSessionLifecycle(exited);
    expect(ended.generation).toBeGreaterThan(exited.generation);
    expect(ended.exitedRideIds.size).toBe(0);
    expect(isExitedRide(ended, 'r1')).toBe(false);
  });
});
