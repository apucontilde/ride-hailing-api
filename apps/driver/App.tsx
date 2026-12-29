import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { StatusBar } from 'expo-status-bar';
import {
  AppState,
  KeyboardAvoidingView,
  Platform,
  SafeAreaView,
  ScrollView,
  Text,
  useColorScheme,
  View,
} from 'react-native';
import type {
  DriverLocationMessage,
  RideOfferMessage,
  RideStopProgressMessage,
  RideUpdatedMessage,
} from '@ride-hailing/api-client';
import {
  getDefaultStorage,
  isPublishableFix,
  LocationPublishController,
  LocationStabilizer,
  LOCATION_STABILIZE_TIMEOUT_MS,
  sessionAccountKey,
  type ConnectionStatus,
} from '@poc/core';
import { ThemeProvider, useAppearance } from '@poc/theme';
import { TokenProvider, useTheme } from '@poc/ui';
import { conditionalCache, createIdempotencyKey, driverApi, session } from './src/api/client';
import { pushAdapter } from './src/services/push';
import {
  activateDriverPush,
  createPushRegistrationController,
  refreshDriverPushOnForeground,
  signOutPushAndClearSession,
  type PushRegistrationController,
  type PushSignOutOutcome,
} from './src/services/pushLifecycle';
import { rideSocket } from './src/api/socket';
import { createAttemptGuard } from './src/core/attemptGuard';
import {
  cancelledTripResetState,
  driverCancellationEntryAllowed,
  driverCancellationSuccessFrom,
} from './src/core/cancellation';
import {
  canConfirmDriverCancellation,
  parseDriverCancellationPreview,
} from './src/features/cancel/cancellationShared';
import { retainOnNotModified } from './src/core/conditional';
import { publicMessage } from './src/core/errors';
import { applyRideVersion, asRecord, optionalNumber, optionalString, parseRideResponse, type DriverStage, type OfferDetails, type PositionFix, type RideSnapshot } from './src/core/model';
import {
  applyStopProgressToRide,
  mergeAuthoritativeRide,
  parseStopProgressMessage,
  STOPS_UNAVAILABLE_MESSAGE,
} from './src/core/stops';
import { offerFromMessage, secondsRemaining } from './src/core/offer';
import { driverAvailabilityFrom } from './src/core/profile';
import { resolveArrivalGeofenceCapability } from './src/core/features';
import {
  canMarkArrivedManually,
  shouldApplyDriverRestoreSnapshot,
  stageAfterLocation,
  stageAfterRideUpdated,
  stageForStatus,
  type RideUpdatedLike,
} from './src/core/stage';
import {
  beginRideLifecycle,
  completedTripResetState,
  endDriverSessionLifecycle,
  exitRideLifecycle,
  initialRideLifecycle,
  isCurrentRideGeneration,
  isExitedRide,
  isIgnoredRideUpdated,
  type RideLifecycle,
} from './src/core/tripExit';
import {
  backgroundNoticeFor,
  isActionableBackgroundNotice,
  unsupportedBackgroundPermissions,
  type BackgroundArmResult,
  type BackgroundTrackingPermissions,
} from './src/core/backgroundTracking';
import * as backgroundLocation from './src/core/backgroundLocation';
import { currentPosition, ensurePermission as ensureLocationPermission, watchPosition } from './src/core/location';
import {
  earningsFrom,
  paymentStatusFromRide,
  receiptFrom,
  type EarningsSnapshot,
  type ReceiptSnapshot,
  type RidePaymentSnapshot,
} from './src/core/receipt';
import { LoginScreen } from './src/features/auth/LoginScreen';
import { DriverCancelSheet } from './src/features/cancel/DriverCancelSheet';
import { DriverCancellationSuccessNotice } from './src/features/cancel/CancellationSummary';
import {
  driverCancellationSheetReducer,
  initialDriverCancellationSheetState,
  submitDriverCancellation,
} from './src/features/cancel/driverCancellationFlow';
import { EarningsScreen } from './src/features/earnings/EarningsScreen';
import { HistoryScreen } from './src/features/history/HistoryScreen';
import { DriverAppMenu, DriverTopBar, type DriverSection } from './src/features/menu/AppMenu';
import { OnlineScreen } from './src/features/online/OnlineScreen';
import { shouldRunBackgroundTracking, toggleDriverOnline } from './src/features/online/onlineFlow';
import { OfferSheet } from './src/features/offer/OfferSheet';
import { ReceiptScreen } from './src/features/payment/ReceiptScreen';
import { ProfileScreen } from './src/features/profile/ProfileScreen';
import { FeedbackScreen } from './src/features/support/FeedbackScreen';
import { VehicleScreen } from './src/features/vehicle/VehicleScreen';
import { TripScreen } from './src/features/trip/TripScreen';
import { routeTargetsForStage } from './src/features/trip/routeTargets';
import { submitRideStatusTransition, type DriverRideStatus } from './src/features/trip/rideStatusFlow';
import { submitPassNextStop } from './src/features/trip/stopPassFlow';
import { useDriverRoute } from './src/features/trip/useDriverRoute';

// Local GPS sample/heartbeat cadence; network publishes are throttled by the shared controller.
const LOCATION_POLL_MS = 5_000;

function activeAccountKey(): string | null {
  return session.accountKey?.() ?? sessionAccountKey(session.accessToken());
}

function DriverApp() {
  const theme = useTheme();
  const appearanceState = useAppearance();
  const [booted, setBooted] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [section, setSection] = useState<DriverSection>('home');
  const [bootError, setBootError] = useState<string | undefined>(undefined);
  const [online, setOnline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ratingBusy, setRatingBusy] = useState(false);
  const [connection, setConnection] = useState<ConnectionStatus>('idle');
  const [stage, setStage] = useState<DriverStage>('none');
  const [ride, setRide] = useState<RideSnapshot | null>(null);
  const [offer, setOffer] = useState<OfferDetails | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [driver, setDriver] = useState<PositionFix | undefined>(undefined);
  const [nearPickup, setNearPickup] = useState(false);
  const [arrivalGeofenceEnabled, setArrivalGeofenceEnabled] = useState(false);
  const [messageEta, setMessageEta] = useState<number | undefined>(undefined);
  const [receipt, setReceipt] = useState<ReceiptSnapshot | null>(null);
  const [earnings, setEarnings] = useState<EarningsSnapshot | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<RidePaymentSnapshot | null>(null);
  const [completionError, setCompletionError] = useState<string | undefined>(undefined);
  const [ratingError, setRatingError] = useState<string | undefined>(undefined);
  const [appError, setAppError] = useState<string | undefined>(undefined);
  const [stopPassBusy, setStopPassBusy] = useState(false);
  const [stopPassError, setStopPassError] = useState<string | undefined>(undefined);
  const [offerAnnouncement, setOfferAnnouncement] = useState<string>('');
  const [backgroundPermissions, setBackgroundPermissions] = useState<BackgroundTrackingPermissions>(() =>
    unsupportedBackgroundPermissions('web'));
  const [backgroundActive, setBackgroundActive] = useState(false);
  const [backgroundError, setBackgroundError] = useState(false);
  const [cancelState, dispatchCancel] = useReducer(
    driverCancellationSheetReducer,
    initialDriverCancellationSheetState,
  );

  const rideIdRef = useRef<string | undefined>(undefined);
  const offerIdRef = useRef<string | undefined>(undefined);
  const rideRef = useRef<RideSnapshot | null>(null);
  rideRef.current = ride;
  const stageRef = useRef<DriverStage>('none');
  const restoredIdRef = useRef<string | undefined>(undefined);
  const lifecycleRef = useRef<RideLifecycle>(initialRideLifecycle());
  const publisherRef = useRef<LocationPublishController | null>(null);
  const backgroundActiveRef = useRef(false);
  const capabilityRequestRef = useRef(0);
  const onlineRef = useRef(online);
  onlineRef.current = online;
  const authenticatedRef = useRef(authenticated);
  authenticatedRef.current = authenticated;
  const driverVersionRef = useRef<number | undefined>(undefined);
  const authGenerationRef = useRef(0);
  const sessionExpiryRef = useRef(false);
  const signOutInProgressRef = useRef(false);
  const onlineToggleGuardRef = useRef(createAttemptGuard());
  const rideStatusGuardRef = useRef(createAttemptGuard());
  const stopPassGuardRef = useRef(createAttemptGuard());
  const cancelGuardRef = useRef(createAttemptGuard());
  const cancelPreviewRequestRef = useRef(0);
  const cancelSubmittingRideRef = useRef<string | undefined>(undefined);
  const receiptRideIdRef = useRef<string | undefined>(undefined);
  const paymentRideIdRef = useRef<string | undefined>(undefined);
  const pushControllerRef = useRef<PushRegistrationController | null>(null);

  const getPushController = useCallback((): PushRegistrationController => {
    if (!pushControllerRef.current) {
      pushControllerRef.current = createPushRegistrationController({
        adapter: pushAdapter,
        api: driverApi,
        onStateChange: (state) => {
          if (state.status === 'failed') {
            console.warn('Driver push registration failed:', state.message);
          }
        },
      });
    }
    return pushControllerRef.current;
  }, []);

  const publisher = useCallback((): LocationPublishController => {
    if (!publisherRef.current) {
      publisherRef.current = new LocationPublishController({
        publish: async (fix) => {
          await driverApi.publishLocation(fix);
        },
        publishBatch: async (fixes) => {
          await driverApi.publishLocationBatch(fixes);
        },
      });
    }
    return publisherRef.current;
  }, []);

  const applyBackgroundResult = useCallback((result: BackgroundArmResult, cancelled: boolean): void => {
    if (cancelled) return;
    backgroundActiveRef.current = result.kind === 'running';
    setBackgroundPermissions(result.permissions);
    setBackgroundActive(result.kind === 'running');
    setBackgroundError(result.kind === 'error');
  }, []);

  const publishOnlineFix = useCallback((): void => {
    void currentPosition()
      .then(async (fix) => {
        if (!fix) return false;
        setDriver(fix);
        if (backgroundActiveRef.current) {
          publisher().record(fix);
          return false;
        }
        const published = await publisher().publish(fix, { online: true });
        if (published) await backgroundLocation.noteForegroundPublish().catch(() => undefined);
        return published;
      })
      .catch(() => {
        // Permission can be denied; the loop stays usable without a fix.
      });
  }, [publisher]);

  const routeTarget = routeTargetsForStage(stage, driver, ride);
  const routeInfo = useDriverRoute(routeTarget?.from, routeTarget?.waypoints);
  // The stop-aware waypoint route's total_duration_s is authoritative while it
  // is available; legacy WS eta_seconds remains only a fallback.
  const etaSeconds = routeInfo.etaSeconds ?? messageEta;
  const remaining = offer?.expiresAtMs === undefined
    ? undefined
    : secondsRemaining(offer.expiresAtMs, nowMs);

  const applyStage = useCallback((next: DriverStage) => {
    stageRef.current = next;
    setStage(next);
  }, []);

  /**
   * Load the post-accept ride detail (including the typed stops sibling). A
   * failure or missing/malformed stops marks the ride's stops unavailable so
   * in-progress routing/markers fail honestly instead of drawing a direct
   * pickup → dropoff route.
   */
  const loadAuthoritativeRideDetail = useCallback(async (rideId: string): Promise<void> => {
    const generation = lifecycleRef.current.generation;
    const isCurrent = (): boolean =>
      isCurrentRideGeneration(lifecycleRef.current, generation)
      && rideIdRef.current === rideId
      && !isExitedRide(lifecycleRef.current, rideId);
    try {
      const response = await driverApi.getRideById(rideId);
      if (!isCurrent()) return;
      const current = rideRef.current;
      if (!current || current.id !== rideId) return;
      const parsed = parseRideResponse(response);
      if (!parsed || parsed.id !== rideId) {
        const next = { ...current, stopsUnavailable: true, stopsError: STOPS_UNAVAILABLE_MESSAGE };
        rideRef.current = next;
        setRide(next);
        return;
      }
      if (!shouldApplyDriverRestoreSnapshot(current, stageRef.current, parsed)) return;
      let merged = mergeAuthoritativeRide(current, parsed);
      if (merged.stopsUnavailable) {
        merged = { ...merged, stopsUnavailable: true, stopsError: STOPS_UNAVAILABLE_MESSAGE };
      }
      rideRef.current = merged;
      setRide(merged);
    } catch (cause) {
      if (!isCurrent()) return;
      const current = rideRef.current;
      if (!current || current.id !== rideId) return;
      const next = { ...current, stopsUnavailable: true, stopsError: publicMessage(cause) };
      rideRef.current = next;
      setRide(next);
    }
  }, []);

  // A stage change (including an incoming offer) never leaves a drawer open
  // and returns to the active stage surface without mutating any ride state.
  useEffect(() => {
    setMenuOpen(false);
    if (stage !== 'none') setSection('home');
  }, [stage]);

  const navigateSection = (next: DriverSection): void => {
    setSection(next);
    setMenuOpen(false);
  };

  const loadCompletion = useCallback(async (rideId: string) => {
    const generation = lifecycleRef.current.generation;
    const isCurrent = (): boolean =>
      isCurrentRideGeneration(lifecycleRef.current, generation) && rideIdRef.current === rideId;
    setCompletionError(undefined);
    setRatingError(undefined);
    if (paymentRideIdRef.current !== rideId) {
      paymentRideIdRef.current = undefined;
      setPaymentStatus(null);
    }
    // Read-only payment status is additive: a slow or failed ride-detail read must
    // never delay or block fare/earnings/rating.
    void driverApi.getRideByIdConditional(rideId)
      .then((result) => {
        if (!isCurrent()) return;
        if (!(result.notModified && paymentRideIdRef.current === rideId)) {
          setPaymentStatus(paymentStatusFromRide(result.data));
          paymentRideIdRef.current = rideId;
        }
        const parsed = parseRideResponse(result.data);
        if (parsed && parsed.id === rideId) {
          setRide((current) => {
            if (result.notModified && current && current.id === rideId) return current;
            if (!current) {
              return parsed.stopsUnavailable
                ? { ...parsed, stopsError: parsed.stopsError ?? STOPS_UNAVAILABLE_MESSAGE }
                : parsed;
            }
            const merged = mergeAuthoritativeRide(current, parsed);
            return applyRideVersion(merged, rideId, parsed.version) ?? merged;
          });
        }
      })
      .catch(() => {
        if (isCurrent()) {
          paymentRideIdRef.current = undefined;
          setPaymentStatus(null);
        }
      });
    try {
      const [receiptResult, earningsResult] = await Promise.all([
        driverApi.getReceiptConditional(rideId),
        driverApi.getEarningsConditional(),
      ]);
      if (!isCurrent()) return;
      if (!(receiptResult.notModified && receiptRideIdRef.current === rideId)) {
        setReceipt(receiptFrom(receiptResult.data));
        receiptRideIdRef.current = rideId;
      }
      const incomingEarnings = earningsFrom(earningsResult.data);
      setEarnings((current) => retainOnNotModified(current, incomingEarnings, earningsResult.notModified));
    } catch (cause) {
      if (!isCurrent()) return;
      setCompletionError(publicMessage(cause));
    }
  }, []);

  /** Reconnect restores the active ride; repeated opens of one ride do no work twice. */
  const restoreCurrentRide = useCallback(async () => {
    const generation = lifecycleRef.current.generation;
    const isCurrent = (): boolean => isCurrentRideGeneration(lifecycleRef.current, generation);
    try {
      const parsed = parseRideResponse(await driverApi.getCurrentRide());
      if (!isCurrent()) return;
      if (!parsed) {
        if (restoredIdRef.current !== undefined) {
          restoredIdRef.current = undefined;
          rideIdRef.current = undefined;
          setRide(null);
          setStopPassBusy(false);
          setStopPassError(undefined);
          applyStage('none');
        }
        return;
      }
      if (isExitedRide(lifecycleRef.current, parsed.id)) return;
      const restored = mergeAuthoritativeRide(null, parsed.stopsUnavailable
        ? { ...parsed, stopsError: parsed.stopsError ?? STOPS_UNAVAILABLE_MESSAGE }
        : parsed);
      if (restoredIdRef.current === parsed.id && rideIdRef.current === parsed.id) {
        // Same active ride: converge only when the GET is not older than the
        // confirmed WS/HTTP state (a stale reconnect must not roll back).
        if (!shouldApplyDriverRestoreSnapshot(rideRef.current, stageRef.current, parsed)) return;
        const merged = mergeAuthoritativeRide(rideRef.current, parsed);
        const next = merged.stopsUnavailable
          ? { ...merged, stopsUnavailable: true, stopsError: merged.stopsError ?? STOPS_UNAVAILABLE_MESSAGE }
          : merged;
        rideRef.current = next;
        setRide(next);
        applyStage(stageForStatus(parsed.status));
        if (parsed.status === 'completed') void loadCompletion(parsed.id);
        return;
      }
      restoredIdRef.current = parsed.id;
      rideIdRef.current = parsed.id;
      offerIdRef.current = undefined;
      setOffer(null);
      rideRef.current = restored;
      setRide(restored);
      applyStage(stageForStatus(parsed.status));
      if (parsed.status === 'completed') void loadCompletion(parsed.id);
    } catch (cause) {
      if (!isCurrent()) return;
      setAppError(publicMessage(cause));
    }
  }, [applyStage, loadCompletion]);

  const applyRideStatusOutcome = useCallback((
    result: Awaited<ReturnType<typeof submitRideStatusTransition>>,
  ): void => {
    if (result.kind === 'ignored') return;
    if ('message' in result && result.message) setAppError(result.message);
    if (result.kind === 'ride') {
      const merged = mergeAuthoritativeRide(rideRef.current, result.ride);
      rideRef.current = merged;
      setRide(merged);
      applyStage(stageForStatus(result.ride.status));
      if (result.ride.status === 'completed') void loadCompletion(result.ride.id);
    } else if (result.kind === 'cleared') {
      restoredIdRef.current = undefined;
      rideIdRef.current = undefined;
      setRide(null);
      applyStage('none');
    }
  }, [applyStage, loadCompletion]);

  const clearCancelledTrip = useCallback((rideId: string | undefined): void => {
    lifecycleRef.current = exitRideLifecycle(lifecycleRef.current, rideId);
    const reset = cancelledTripResetState();
    rideIdRef.current = undefined;
    restoredIdRef.current = undefined;
    offerIdRef.current = undefined;
    receiptRideIdRef.current = undefined;
    paymentRideIdRef.current = undefined;
    applyStage(reset.stage);
    setSection(reset.section);
    setMenuOpen(reset.menuOpen);
    setRide(reset.ride);
    setOffer(reset.offer);
    setReceipt(reset.receipt);
    setEarnings(reset.earnings);
    setPaymentStatus(reset.paymentStatus);
    setCompletionError(reset.completionError);
    setRatingError(reset.ratingError);
    setMessageEta(reset.messageEta);
    setNearPickup(reset.nearPickup);
    setAppError(reset.appError);
    setBusy(reset.busy);
    setRatingBusy(reset.ratingBusy);
    setStopPassBusy(false);
    setStopPassError(undefined);
    setOfferAnnouncement(reset.offerAnnouncement);
  }, [applyStage]);

  const applyCancelledAuthoritativeRide = useCallback((
    cancelledRideId: string,
    authoritative: RideSnapshot | null,
    message?: string,
  ): void => {
    if (!authoritative) {
      clearCancelledTrip(cancelledRideId);
      if (message) setAppError(message);
      return;
    }
    if (authoritative.id !== cancelledRideId) {
      // The conflicting refresh returned a different active ride; adopt only
      // what the server reports and never resurrect the cancelled ride.
      if (isExitedRide(lifecycleRef.current, authoritative.id)) return;
      lifecycleRef.current = beginRideLifecycle(lifecycleRef.current, authoritative.id);
      rideIdRef.current = authoritative.id;
      restoredIdRef.current = authoritative.id;
      offerIdRef.current = undefined;
      setOffer(null);
      rideRef.current = authoritative;
      setRide(authoritative);
      const nextStage = stageForStatus(authoritative.status);
      if (nextStage === 'none') {
        clearCancelledTrip(authoritative.id);
        return;
      }
      applyStage(nextStage);
      if (authoritative.status === 'completed') void loadCompletion(authoritative.id);
      if (message) setAppError(message);
      return;
    }
    const nextStage = stageForStatus(authoritative.status);
    if (
      authoritative.status === 'cancelled'
      || authoritative.status === 'no_driver_available'
      || nextStage === 'none'
    ) {
      clearCancelledTrip(cancelledRideId);
      if (message) setAppError(message);
      return;
    }
    if (authoritative.status === 'completed') {
      rideIdRef.current = cancelledRideId;
      restoredIdRef.current = cancelledRideId;
      rideRef.current = authoritative;
      setRide(authoritative);
      applyStage('completed');
      void loadCompletion(cancelledRideId);
      return;
    }
    if (
      rideRef.current
      && !shouldApplyDriverRestoreSnapshot(rideRef.current, stageRef.current, authoritative)
    ) {
      return;
    }
    rideIdRef.current = cancelledRideId;
    restoredIdRef.current = cancelledRideId;
    rideRef.current = authoritative;
    setRide(authoritative);
    applyStage(nextStage);
    if (message) setAppError(message);
  }, [applyStage, clearCancelledTrip, loadCompletion]);

  const loadCancellationPreview = useCallback(async (
    rideId: string,
    requestId: number,
  ): Promise<void> => {
    try {
      const response = await driverApi.cancellationOptions(rideId);
      if (
        rideIdRef.current !== rideId
        || cancelPreviewRequestRef.current !== requestId
        || isExitedRide(lifecycleRef.current, rideId)
      ) {
        return;
      }
      const preview = parseDriverCancellationPreview(response);
      if (preview.rideId.length > 0 && preview.rideId !== rideId) {
        dispatchCancel({
          type: 'previewError',
          rideId,
          requestId,
          message: 'Cancellation options did not match this ride.',
        });
        return;
      }
      dispatchCancel({ type: 'previewLoaded', rideId, requestId, preview });
    } catch (cause) {
      if (
        rideIdRef.current !== rideId
        || cancelPreviewRequestRef.current !== requestId
        || isExitedRide(lifecycleRef.current, rideId)
      ) {
        return;
      }
      dispatchCancel({
        type: 'previewError',
        rideId,
        requestId,
        message: publicMessage(cause),
      });
    }
  }, []);

  const openCancelSheet = (): void => {
    const currentRide = rideRef.current;
    const rideId = rideIdRef.current ?? currentRide?.id;
    if (
      !currentRide
      || !rideId
      || currentRide.id !== rideId
      || !driverCancellationEntryAllowed(stageRef.current, currentRide.status)
      || cancelState.unavailableRideId === rideId
    ) {
      return;
    }
    const requestId = cancelPreviewRequestRef.current + 1;
    cancelPreviewRequestRef.current = requestId;
    dispatchCancel({ type: 'open', rideId, requestId });
    void loadCancellationPreview(rideId, requestId);
  };

  const retryCancelPreview = (): void => {
    const rideId = cancelState.rideId;
    if (!rideId || rideIdRef.current !== rideId || isExitedRide(lifecycleRef.current, rideId)) {
      return;
    }
    const requestId = cancelPreviewRequestRef.current + 1;
    cancelPreviewRequestRef.current = requestId;
    dispatchCancel({ type: 'open', rideId, requestId });
    void loadCancellationPreview(rideId, requestId);
  };

  const dismissCancelSheet = (): void => {
    cancelPreviewRequestRef.current += 1;
    dispatchCancel({ type: 'dismiss' });
  };

  const confirmDriverCancellation = async (): Promise<void> => {
    const state = cancelState;
    const rideId = state.rideId;
    if (!rideId || !state.preview || !state.selectedReasonCode) return;
    if (!canConfirmDriverCancellation({
      preview: state.preview,
      selectedReasonCode: state.selectedReasonCode,
      loading: state.loadingPreview,
      busy: state.submitting,
    })) {
      return;
    }
    if (!cancelGuardRef.current.begin()) return;
    const generation = lifecycleRef.current.generation;
    const isCurrent = (): boolean =>
      isCurrentRideGeneration(lifecycleRef.current, generation)
      && rideIdRef.current === rideId
      && !isExitedRide(lifecycleRef.current, rideId);
    const reasonCode = state.selectedReasonCode;
    const note = state.note;
    cancelSubmittingRideRef.current = rideId;
    dispatchCancel({ type: 'submitStart', rideId });
    try {
      const outcome = await submitDriverCancellation({
        cancelRide: (id, body, idempotencyKey) => driverApi.cancelRide(
          id,
          {
            reasonCode: body.reason_code,
            ...(body.note === undefined ? {} : { note: body.note }),
          },
          idempotencyKey,
        ),
        getCurrentRide: () => driverApi.getCurrentRide(),
      }, {
        rideId,
        reasonCode,
        ...(note.trim().length > 0 ? { note } : {}),
        isCurrent,
      });
      if (outcome.kind === 'ignored') {
        dispatchCancel({ type: 'close' });
        return;
      }
      if (outcome.kind === 'cancelled') {
        const success = driverCancellationSuccessFrom(rideId, outcome.cancellation);
        cancelPreviewRequestRef.current += 1;
        dispatchCancel({ type: 'submitSuccess', success });
        clearCancelledTrip(rideId);
        return;
      }
      if (outcome.kind === 'terminal') {
        cancelPreviewRequestRef.current += 1;
        dispatchCancel({ type: 'close' });
        applyCancelledAuthoritativeRide(rideId, outcome.ride, outcome.message);
        return;
      }
      if (outcome.kind === 'active') {
        if (outcome.ride && outcome.ride.id === rideId) {
          const current = rideRef.current;
          if (
            !current
            || shouldApplyDriverRestoreSnapshot(current, stageRef.current, outcome.ride)
          ) {
            rideRef.current = outcome.ride;
            setRide(outcome.ride);
            applyStage(stageForStatus(outcome.ride.status));
          }
        }
        dispatchCancel({ type: 'submitError', rideId, message: outcome.message });
        return;
      }
      dispatchCancel({ type: 'submitError', rideId, message: outcome.message });
    } finally {
      if (cancelSubmittingRideRef.current === rideId) cancelSubmittingRideRef.current = undefined;
      cancelGuardRef.current.end();
    }
  };

  // Global-only arrival-geofence capability: missing/error/malformed fails closed
  // so the explicit manual arrival fallback stays available.
  useEffect(() => {
    const requestId = capabilityRequestRef.current + 1;
    capabilityRequestRef.current = requestId;
    if (!authenticated) {
      setArrivalGeofenceEnabled(false);
      return undefined;
    }
    let alive = true;
    driverApi.getVersion()
      .then((response) => {
        if (!alive || requestId !== capabilityRequestRef.current) return;
        setArrivalGeofenceEnabled(resolveArrivalGeofenceCapability(response));
      })
      .catch(() => {
        if (!alive || requestId !== capabilityRequestRef.current) return;
        setArrivalGeofenceEnabled(false);
      });
    return () => {
      alive = false;
    };
  }, [authenticated]);

  // One socket, one listener set, mounted for the whole authenticated shell so
  // offers arrive on any section (online, trip, receipt). The connection is
  // opened only once a session exists: browsers cannot send upgrade headers,
  // so a tokenless /ws is a 401 and would burn the reconnect budget before the
  // driver ever logs in.
  useEffect(() => {
    const offOffer = rideSocket.on('ride.offer', (message: RideOfferMessage) => {
      const details = offerFromMessage(message, Date.now());
      const rideId = details.rideId;
      if (!rideId) return;
      if (isExitedRide(lifecycleRef.current, rideId)) return;
      offerIdRef.current = rideId;
      setOffer({ ...details, rideId });
      setOfferAnnouncement('New ride offer.');
      // The WS ride.offer snapshot is the only pre-accept source; never fetch
      // pending ride details (hidden as 404 for the offered driver).
      setMessageEta(undefined);
      setNowMs(Date.now());
    });

    const offUpdated = rideSocket.on('ride.updated', (message: RideUpdatedMessage) => {
      if (isIgnoredRideUpdated(lifecycleRef.current, rideIdRef.current, message as RideUpdatedLike)) return;
      const frameRideId = message.ride_id;
      if (
        (message.status === 'cancelled' || message.status === 'no_driver_available')
        && frameRideId !== undefined
        && (rideIdRef.current === frameRideId || rideRef.current?.id === frameRideId)
        // The confirm flow owns the terminal reset/success while its POST is
        // in flight; the server broadcasts ride.updated before answering it.
        && cancelSubmittingRideRef.current !== frameRideId
      ) {
        cancelPreviewRequestRef.current += 1;
        dispatchCancel({ type: 'close' });
        clearCancelledTrip(frameRideId);
        return;
      }
      if (frameRideId) rideIdRef.current = frameRideId;
      const eta = optionalNumber(asRecord(message)?.eta_seconds);
      if (eta !== undefined) setMessageEta(eta);
      const version = asRecord(message)?.version;
      const versioned = applyRideVersion(rideRef.current, frameRideId, version);
      rideRef.current = versioned;
      setRide((current) => applyRideVersion(current, frameRideId, version));
      applyStage(stageAfterRideUpdated(stageRef.current, message as RideUpdatedLike, rideIdRef.current));
      if (message.status === 'completed' && frameRideId) void loadCompletion(frameRideId);
    });

    const offStopProgress = rideSocket.on(
      'ride.stop_progress',
      (message: RideStopProgressMessage) => {
        const update = parseStopProgressMessage(message);
        if (!update) return;
        const frameRideId = update.rideId ?? optionalString(asRecord(message)?.ride_id);
        if (!frameRideId) return;
        if (isExitedRide(lifecycleRef.current, frameRideId)) return;
        if (rideIdRef.current !== frameRideId && rideRef.current?.id !== frameRideId) return;
        const current = rideRef.current;
        if (!current || current.id !== frameRideId) return;
        const next = applyStopProgressToRide(current, update);
        if (!next) return;
        rideRef.current = next;
        setRide(next);
        setStopPassError(undefined);
      },
    );

    const offLocation = rideSocket.on('driver.location', (message: DriverLocationMessage) => {
      setDriver({
        lat: message.lat,
        lng: message.lng,
        ...(message.heading === undefined ? {} : { heading: message.heading }),
        ...(message.speed === undefined ? {} : { speed: message.speed }),
      });
      setNearPickup(message.near_pickup === true);
      // Advisory only: arrival can ONLY come from ride.updated.
      applyStage(stageAfterLocation(stageRef.current, message.near_pickup, message.distance_to_pickup_m));
    });

    const offStatus = rideSocket.onStatus((next) => {
      setConnection(next);
      if (next === 'open') void restoreCurrentRide();
    });

    if (!authenticated || !session.accessToken()) return undefined;
    rideSocket.connect();
    return () => {
      offOffer();
      offUpdated();
      offStopProgress();
      offLocation();
      offStatus();
      rideSocket.stop();
    };
  }, [authenticated, applyStage, clearCancelledTrip, loadCompletion, restoreCurrentRide]);

  // Account partition changes clear local push token state without touching
  // online/location/ride flows; registration is always best-effort.
  useEffect(() => {
    const syncAccount = (): void => {
      getPushController().setAccount(activeAccountKey());
    };
    syncAccount();
    return session.subscribe?.(syncAccount);
  }, [getPushController]);

  useEffect(() => {
    let alive = true;
    void session.ready
      .then(async (tokens) => {
        if (!alive) return;
        if (tokens) {
          try {
            const profile = await driverApi.getDriverMe();
            if (!alive) return;
            const availability = driverAvailabilityFrom(profile);
            setOnline(availability.online === true);
            driverVersionRef.current = availability.version;
            setAuthenticated(true);
            void activateDriverPush(getPushController(), activeAccountKey());
          } catch {
            if (!alive) return;
            await session.clear();
            conditionalCache.clear();
          }
        }
        if (alive) setBooted(true);
      })
      .catch((cause: unknown) => {
        if (alive) {
          setBootError(publicMessage(cause));
          setBooted(true);
        }
      });
    return () => {
      alive = false;
    };
  }, [getPushController]);

  useEffect(() => {
    if (!offer?.expiresAtMs) return undefined;
    const tick = (): void => setNowMs(Date.now());
    tick();
    const handle = globalThis.setInterval(tick, 1_000);
    return () => globalThis.clearInterval(handle);
  }, [offer?.expiresAtMs]);

  // Expiry keeps the card visible so the driver can explicitly dismiss it.
  useEffect(() => {
    if (offer?.expiresAtMs !== undefined && remaining === 0) {
      setOfferAnnouncement('Ride offer expired.');
    }
  }, [offer?.expiresAtMs, remaining]);

  // The cancel sheet ticks only while open so server-clock deadline hints stay
  // current without inventing or recomputing fees locally.
  useEffect(() => {
    if (!cancelState.open) return undefined;
    const tick = (): void => setNowMs(Date.now());
    tick();
    const handle = globalThis.setInterval(tick, 1_000);
    return () => globalThis.clearInterval(handle);
  }, [cancelState.open]);

  // An authoritative stage change (started/completed/rider-cancelled/other
  // ride) closes the sheet immediately and renders the authoritative stage.
  useEffect(() => {
    if (!cancelState.open) return;
    const rideId = cancelState.rideId;
    if (!rideId) {
      dispatchCancel({ type: 'close' });
      return;
    }
    if (
      ride?.id !== rideId
      || !driverCancellationEntryAllowed(stage, ride.status)
    ) {
      cancelPreviewRequestRef.current += 1;
      dispatchCancel({ type: 'close' });
    }
  }, [cancelState.open, cancelState.rideId, ride?.id, ride?.status, stage]);

  const backgroundNotice = useMemo(() => backgroundNoticeFor({
    permissions: backgroundPermissions,
    online: online && authenticated,
    error: backgroundError,
  }), [backgroundPermissions, online, authenticated, backgroundError]);
  const actionableBackgroundNotice = isActionableBackgroundNotice(backgroundNotice)
    ? backgroundNotice
    : undefined;

  const syncBackgroundTracking = useCallback(async (requestPermissions: boolean): Promise<void> => {
    if (!shouldRunBackgroundTracking(authenticatedRef.current, onlineRef.current)) {
      await backgroundLocation.disarm().catch(() => undefined);
      return;
    }
    try {
      const result = await backgroundLocation.arm({
        requestPermissions,
        lastFix: publisher().lastFix(),
      });
      if (!shouldRunBackgroundTracking(authenticatedRef.current, onlineRef.current)) {
        await backgroundLocation.disarm().catch(() => undefined);
        return;
      }
      applyBackgroundResult(result, false);
    } catch {
      const permissions = await backgroundLocation.getPermissions().catch(() => undefined);
      if (!shouldRunBackgroundTracking(authenticatedRef.current, onlineRef.current)) return;
      if (permissions) setBackgroundPermissions(permissions);
      backgroundActiveRef.current = false;
      setBackgroundActive(false);
      setBackgroundError(true);
    }
  }, [applyBackgroundResult, publisher]);

  // Server geofence needs a live positions row even for a stationary driver.
  // Foreground permission is resolved before the Android background service is
  // considered so the first-run notice reflects the real permission state.
  useEffect(() => {
    if (!authenticated || !online) {
      publisher().reset();
      return undefined;
    }
    let cancelled = false;
    let stopWatch: (() => void) | undefined;
    let poll: ReturnType<typeof globalThis.setInterval> | undefined;
    let stabilizeTimer: ReturnType<typeof globalThis.setTimeout> | undefined;
    const stabilizer = new LocationStabilizer();

    const clearStabilizeTimer = (): void => {
      if (stabilizeTimer !== undefined) {
        globalThis.clearTimeout(stabilizeTimer);
        stabilizeTimer = undefined;
      }
    };

    const publishLive = (fix: PositionFix): void => {
      if (backgroundActiveRef.current) {
        // The Android foreground service task is the single network publisher
        // while armed; keep the local map/last-fix state in sync.
        publisher().record(fix);
        return;
      }
      void publisher().publish(fix, { online: true }).then(async (published) => {
        if (published) await backgroundLocation.noteForegroundPublish().catch(() => undefined);
      });
    };

    const handleFix = (fix: PositionFix | undefined): void => {
      if (!fix) return;
      setDriver(fix);
      if (stabilizer.isStable()) {
        publishLive(fix);
        return;
      }
      const stable = stabilizer.add(fix, Date.now());
      if (stable) {
        clearStabilizeTimer();
        publishLive(stable);
        return;
      }
      if (stabilizeTimer !== undefined || !isPublishableFix(fix)) return;
      stabilizeTimer = globalThis.setTimeout(() => {
        stabilizeTimer = undefined;
        if (cancelled) return;
        const settled = stabilizer.flush(Date.now());
        if (settled) publishLive(settled);
      }, LOCATION_STABILIZE_TIMEOUT_MS);
    };

    void (async () => {
      const granted = await ensureLocationPermission();
      if (cancelled) return;
      if (granted) handleFix(await currentPosition());
      if (cancelled) return;
      void syncBackgroundTracking(granted);
      if (!granted) return;
      stopWatch = await watchPosition(handleFix);
      if (cancelled) {
        stopWatch?.();
        stopWatch = undefined;
        return;
      }
      poll = globalThis.setInterval(() => {
        void currentPosition().then(handleFix).catch(() => undefined);
      }, LOCATION_POLL_MS);
    })();
    return () => {
      cancelled = true;
      clearStabilizeTimer();
      stabilizer.reset();
      if (stopWatch) stopWatch();
      if (poll !== undefined) globalThis.clearInterval(poll);
    };
  }, [authenticated, online, publisher, syncBackgroundTracking]);

  // Privacy invariant: the Android foreground service is armed only while the
  // authenticated driver is online and is stopped (and its pending fix state
  // cleared) on offline/sign-out.
  useEffect(() => {
    if (shouldRunBackgroundTracking(authenticated, online)) return undefined;
    backgroundActiveRef.current = false;
    setBackgroundActive(false);
    setBackgroundError(false);
    void backgroundLocation.disarm().catch(() => undefined);
    return undefined;
  }, [authenticated, online]);

  // Resuming the app restores the last known position locally and re-checks
  // permissions granted from the settings deep-link without forcing a duplicate publish.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') return;
      if (authenticatedRef.current) {
        void refreshDriverPushOnForeground(getPushController());
      }
      if (!authenticatedRef.current || !onlineRef.current) return;
      void (async () => {
        const persisted = await backgroundLocation.getLastFix().catch(() => undefined);
        const lastFix = persisted ?? publisher().lastFix();
        if (lastFix) setDriver(lastFix);
        await syncBackgroundTracking(false);
      })();
    });
    return () => subscription.remove();
  }, [getPushController, publisher, syncBackgroundTracking]);

  const handleBackgroundNoticeAction = (): void => {
    if (!actionableBackgroundNotice) return;
    if (actionableBackgroundNotice.action === 'retry') {
      void syncBackgroundTracking(true);
      return;
    }
    void (async () => {
      await backgroundLocation.openSettings().catch(() => undefined);
      await syncBackgroundTracking(false);
    })();
  };

  const onAuthenticated = (profile?: unknown): void => {
    if (profile !== undefined) {
      const availability = driverAvailabilityFrom(profile);
      setOnline(availability.online === true);
      driverVersionRef.current = availability.version;
    }
    setAuthenticated(true);
    void activateDriverPush(getPushController(), activeAccountKey());
    if (profile === undefined) {
      void driverApi.getDriverMe()
        .then((fetched) => {
          const availability = driverAvailabilityFrom(fetched);
          setOnline(availability.online === true);
          driverVersionRef.current = availability.version;
        })
        .catch((cause) => setAppError(publicMessage(cause)));
    }
  };

  const handleDriverVersionChange = useCallback((version: number | undefined): void => {
    if (version !== undefined) driverVersionRef.current = version;
  }, []);

  const toggleOnline = async (): Promise<void> => {
    if (!onlineToggleGuardRef.current.begin()) return;
    const generation = authGenerationRef.current;
    setBusy(true);
    setAppError(undefined);
    try {
      let currentOnline = onlineRef.current;
      let currentVersion = driverVersionRef.current;
      if (currentVersion === undefined) {
        // Never send an unguarded last-write-wins status write while the
        // post-login profile/version read is still pending.
        const profile = await driverApi.getDriverMe();
        if (!authenticatedRef.current || authGenerationRef.current !== generation) return;
        const availability = driverAvailabilityFrom(profile);
        currentOnline = availability.online === true;
        currentVersion = availability.version;
        setOnline(currentOnline);
        driverVersionRef.current = currentVersion;
      }
      const outcome = await toggleDriverOnline({
        setOnline: (status, expectedVersion) => driverApi.setOnline(status, expectedVersion),
        getDriverMe: () => driverApi.getDriverMe(),
        isCurrent: () => authenticatedRef.current && authGenerationRef.current === generation,
      }, {
        online: currentOnline,
        version: currentVersion,
      });
      if (outcome.kind === 'ignored') return;
      setOnline(outcome.online);
      if (outcome.version !== undefined) driverVersionRef.current = outcome.version;
      if (outcome.kind !== 'confirmed') setAppError(outcome.message);
    } finally {
      onlineToggleGuardRef.current.end();
      setBusy(false);
    }
  };

  const acceptOffer = async (): Promise<void> => {
    if (!offer) return;
    const current = offer;
    if (current.expiresAtMs !== undefined && Date.now() >= current.expiresAtMs) {
      setNowMs(Date.now());
      setOfferAnnouncement('Ride offer expired.');
      return;
    }
    setBusy(true);
    setAppError(undefined);
    dispatchCancel({ type: 'clearSuccess' });
    const sentOverSocket = rideSocket.acceptRide(current.rideId);
    try {
      if (!sentOverSocket) await driverApi.acceptRide(current.rideId);
      lifecycleRef.current = beginRideLifecycle(lifecycleRef.current, current.rideId);
      offerIdRef.current = undefined;
      setOfferAnnouncement('Ride offer accepted.');
      setRatingError(undefined);
      setStopPassBusy(false);
      setStopPassError(undefined);
      setOffer(null);
      rideIdRef.current = current.rideId;
      restoredIdRef.current = current.rideId;
      // Exact addresses/coordinates/stops are fetched only after accept; until
      // they load, stops are explicitly unavailable so no direct route is drawn.
      const acceptedSnapshot: RideSnapshot = {
        id: current.rideId,
        status: 'accepted',
        stops: [],
        stopsUnavailable: true,
      };
      rideRef.current = acceptedSnapshot;
      setRide(acceptedSnapshot);
      applyStage('enroute');
      void loadAuthoritativeRideDetail(current.rideId);
    } catch (cause) {
      setOfferAnnouncement('Unable to accept ride offer.');
      setAppError(publicMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const passOffer = (): void => {
    if (!offer) return;
    rideSocket.declineRide(offer.rideId);
    offerIdRef.current = undefined;
    setOfferAnnouncement('Ride offer passed.');
    setOffer(null);
  };

  const dismissOffer = (): void => {
    if (!offer) return;
    offerIdRef.current = undefined;
    setOfferAnnouncement('Expired ride offer dismissed.');
    setOffer(null);
  };

  const transitionRideStatus = async (rideId: string, status: DriverRideStatus): Promise<void> => {
    if (!rideStatusGuardRef.current.begin()) return;
    const generation = lifecycleRef.current.generation;
    const isCurrent = (): boolean =>
      isCurrentRideGeneration(lifecycleRef.current, generation)
      && rideIdRef.current === rideId
      && !isExitedRide(lifecycleRef.current, rideId);
    setBusy(true);
    setAppError(undefined);
    try {
      const result = await submitRideStatusTransition({
        setRideStatus: (id, next) => driverApi.setRideStatus(id, next),
        getCurrentRide: () => driverApi.getCurrentRide(),
      }, { rideId, status, isCurrent });
      applyRideStatusOutcome(result);
    } finally {
      rideStatusGuardRef.current.end();
      setBusy(false);
    }
  };

  const markArrived = async (): Promise<void> => {
    if (!ride || arrivalGeofenceEnabled) return;
    if (!canMarkArrivedManually(stageRef.current, arrivalGeofenceEnabled)) return;
    await transitionRideStatus(ride.id, 'driver_arrived');
  };

  const startTrip = async (): Promise<void> => {
    if (!ride) return;
    await transitionRideStatus(ride.id, 'in_progress');
  };

  const completeTrip = async (): Promise<void> => {
    if (!ride) return;
    await transitionRideStatus(ride.id, 'completed');
  };

  const passNextStop = async (): Promise<void> => {
    const current = rideRef.current;
    if (!current || stageRef.current !== 'in_progress') return;
    if (!stopPassGuardRef.current.begin()) return;
    const generation = lifecycleRef.current.generation;
    const rideId = current.id;
    const isCurrent = (): boolean =>
      isCurrentRideGeneration(lifecycleRef.current, generation)
      && rideIdRef.current === rideId
      && !isExitedRide(lifecycleRef.current, rideId);
    setStopPassBusy(true);
    setStopPassError(undefined);
    try {
      const outcome = await submitPassNextStop({
        passStop: (id, sequence, idempotencyKey) =>
          driverApi.passStop(id, sequence, idempotencyKey),
        nextKey: createIdempotencyKey,
      }, { ride: current, isCurrent });
      if (outcome.kind === 'ignored' || outcome.kind === 'unavailable') return;
      if (outcome.kind === 'error') {
        const latest = rideRef.current;
        const stillPending = latest?.id === rideId
          && latest.stops.some((stop) => stop.sequence === outcome.sequence && stop.status !== 'passed');
        if (stillPending) setStopPassError(outcome.message);
        return;
      }
      if (!isCurrent()) return;
      const latest = rideRef.current;
      if (!latest || latest.id !== rideId) return;
      // Prefer the latest local ride so a concurrently arrived WS frame is kept.
      const reconciled = applyStopProgressToRide(latest, {
        rideId,
        sequence: outcome.sequence,
        status: 'passed',
      });
      const nextRide = reconciled ?? latest;
      rideRef.current = nextRide;
      setRide(nextRide);
      setStopPassError(undefined);
    } finally {
      stopPassGuardRef.current.end();
      setStopPassBusy(false);
    }
  };

  const submitRating = async (score: number, comment?: string): Promise<boolean> => {
    if (!ride) return false;
    setBusy(true);
    setRatingBusy(true);
    setRatingError(undefined);
    try {
      await driverApi.rateRider(ride.id, score, comment);
      return true;
    } catch (cause) {
      setRatingError(publicMessage(cause));
      return false;
    } finally {
      setBusy(false);
      setRatingBusy(false);
    }
  };

  const retryCompletion = (): void => {
    if (ride) void loadCompletion(ride.id);
  };

  /** Local exit only: no ride write, and online/socket/location state stays intact. */
  const exitCompletedTrip = useCallback(() => {
    const completedRideId = rideIdRef.current ?? ride?.id;
    lifecycleRef.current = exitRideLifecycle(lifecycleRef.current, completedRideId);
    const reset = completedTripResetState();
    rideIdRef.current = undefined;
    restoredIdRef.current = undefined;
    receiptRideIdRef.current = undefined;
    paymentRideIdRef.current = undefined;
    applyStage(reset.stage);
    setSection(reset.section);
    setMenuOpen(reset.menuOpen);
    setRide(reset.ride);
    setReceipt(reset.receipt);
    setEarnings(reset.earnings);
    setPaymentStatus(reset.paymentStatus);
    setCompletionError(reset.completionError);
    setRatingError(reset.ratingError);
    setMessageEta(reset.messageEta);
    setNearPickup(reset.nearPickup);
    setAppError(reset.appError);
    setBusy(reset.busy);
    setRatingBusy(reset.ratingBusy);
    setStopPassBusy(false);
    setStopPassError(undefined);
    setOfferAnnouncement(reset.offerAnnouncement);
  }, [applyStage, ride]);

  const finishDriverAuthReset = useCallback((): void => {
    authenticatedRef.current = false;
    setAuthenticated(false);
    setMenuOpen(false);
    setSection('home');
    setOnline(false);
    driverVersionRef.current = undefined;
    setConnection('idle');
    backgroundActiveRef.current = false;
    setBackgroundActive(false);
    setBackgroundError(false);
    setBackgroundPermissions(unsupportedBackgroundPermissions('web'));
    applyStage('none');
    rideIdRef.current = undefined;
    offerIdRef.current = undefined;
    restoredIdRef.current = undefined;
    receiptRideIdRef.current = undefined;
    paymentRideIdRef.current = undefined;
    setRide(null);
    setOffer(null);
    setReceipt(null);
    setEarnings(null);
    setPaymentStatus(null);
    setDriver(undefined);
    setNearPickup(false);
    setMessageEta(undefined);
    setCompletionError(undefined);
    setRatingError(undefined);
    setBusy(false);
    setRatingBusy(false);
    setStopPassBusy(false);
    setStopPassError(undefined);
    setAppError(undefined);
    setOfferAnnouncement('');
    getPushController().reset();
    conditionalCache.clear();
  }, [applyStage, getPushController]);

  /**
   * Invalid/expired refresh or access token (or an external session clear):
   * stop authenticated activity and return to the login screen. The session is
   * already empty, so no server logout/unregister call is attempted.
   */
  const handleSessionExpired = useCallback((): void => {
    if (signOutInProgressRef.current) return;
    if (sessionExpiryRef.current) return;
    if (session.current() !== null) return;
    if (!authenticatedRef.current) return;
    sessionExpiryRef.current = true;
    try {
      authGenerationRef.current += 1;
      lifecycleRef.current = endDriverSessionLifecycle(lifecycleRef.current);
      cancelPreviewRequestRef.current += 1;
      dispatchCancel({ type: 'reset' });
      setMenuOpen(false);
      rideSocket.stop();
      publisher().reset();
      void backgroundLocation.disarm().catch(() => undefined);
      finishDriverAuthReset();
    } finally {
      sessionExpiryRef.current = false;
    }
  }, [dispatchCancel, finishDriverAuthReset, publisher]);

  useEffect(() => {
    if (!session.subscribe) return undefined;
    return session.subscribe(() => {
      if (session.current() === null) handleSessionExpired();
    });
  }, [handleSessionExpired]);

  const handleSignOut = async (): Promise<void> => {
    signOutInProgressRef.current = true;
    authGenerationRef.current += 1;
    lifecycleRef.current = endDriverSessionLifecycle(lifecycleRef.current);
    cancelPreviewRequestRef.current += 1;
    dispatchCancel({ type: 'reset' });
    setMenuOpen(false);
    rideSocket.stop();
    publisher().reset();
    void backgroundLocation.disarm().catch(() => undefined);
    let pushOutcome: PushSignOutOutcome = { hadToken: false, unregistered: false };
    try {
      pushOutcome = await driverApi.withoutRefresh(() =>
        signOutPushAndClearSession(getPushController(), async () => {
          await session.clear();
          conditionalCache.clear();
        }),
      );
    } catch (cause) {
      console.error('Driver sign-out cleanup failed', cause);
    } finally {
      if (pushOutcome.hadToken && !pushOutcome.unregistered) {
        console.error('Driver push device unregister failed');
      }
      finishDriverAuthReset();
      signOutInProgressRef.current = false;
    }
  };

  const canOpenCancel = ride !== null
    && driverCancellationEntryAllowed(stage, ride.status)
    && cancelState.unavailableRideId !== ride.id
    && !cancelState.open;

  return (
    <View
      testID="driver-app-root"
      dataSet={{ appearance: appearanceState.appearance, tokenMode: 'driver' }}
      style={{ flex: 1, backgroundColor: theme.color.bg }}
    >
      <StatusBar style={appearanceState.appearance === 'dark' ? 'light' : 'dark'} />
      <View
        accessible
        accessibilityLiveRegion="assertive"
        accessibilityLabel={offerAnnouncement}
        style={{ position: 'absolute', opacity: 0 }}
      />
      {!booted ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ color: theme.color.fg, fontSize: theme.font.base }}>Loading…</Text>
        </View>
      ) : bootError ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: theme.space[4] }}>
          <Text style={{ color: theme.color.fg, fontSize: theme.font.base }}>{bootError}</Text>
        </View>
      ) : !authenticated ? (
        <LoginScreen
          onAuthenticated={onAuthenticated}
          appearancePreference={appearanceState.appearancePreference}
          onAppearanceChange={appearanceState.setAppearancePreference}
        />
      ) : (
        <>
          <DriverTopBar open={menuOpen} onOpen={() => setMenuOpen(true)} />
          <View style={{ flex: 1 }}>
            {section === 'home' ? (
              <>
                {cancelState.success ? (
                  <View style={{ paddingHorizontal: theme.space[3], paddingTop: theme.space[3] }}>
                    <DriverCancellationSuccessNotice success={cancelState.success} />
                  </View>
                ) : null}
                {stage === 'none' ? (
                  <OnlineScreen
                    online={online}
                    busy={busy}
                    connection={connection}
                    route={routeInfo.state}
                    routeError={routeInfo.error}
                    routeRetryable={routeInfo.retryable}
                    etaSeconds={undefined}
                    pickup={ride?.pickup}
                    dropoff={ride?.dropoff}
                    driver={driver}
                    nearPickup={nearPickup}
                    arrivalGeofenceEnabled={arrivalGeofenceEnabled}
                    offerActive={offer !== null}
                    backgroundActive={backgroundActive}
                    backgroundNotice={actionableBackgroundNotice}
                    onBackgroundNoticeAction={handleBackgroundNoticeAction}
                    onToggle={() => void toggleOnline()}
                    onRetryRoute={routeInfo.retry}
                  />
                ) : null}
                {stage !== 'none' && stage !== 'completed' ? (
                  <TripScreen
                    stage={stage}
                    ride={ride}
                    route={routeInfo.state}
                    routeError={routeInfo.error}
                    routeRetryable={routeInfo.retryable}
                    etaSeconds={etaSeconds}
                    driver={driver}
                    nearPickup={nearPickup}
                    arrivalGeofenceEnabled={arrivalGeofenceEnabled}
                    busy={busy}
                    onStart={() => void startTrip()}
                    onComplete={() => void completeTrip()}
                    onMarkArrived={() => void markArrived()}
                    onLocationStatus={publishOnlineFix}
                    onRetryRoute={routeInfo.retry}
                    onPassStop={() => void passNextStop()}
                    stopPassBusy={stopPassBusy}
                    stopPassError={stopPassError}
                    onRetryStops={ride ? () => void loadAuthoritativeRideDetail(ride.id) : undefined}
                    onOpenCancel={canOpenCancel ? openCancelSheet : undefined}
                  />
                ) : null}
                {stage === 'completed' ? (
                  <ReceiptScreen
                    key={ride?.id ?? 'completed-receipt'}
                    receipt={receipt}
                    earnings={earnings}
                    paymentStatus={paymentStatus}
                    error={completionError}
                    ratingError={ratingError}
                    busy={busy}
                    ratingBusy={ratingBusy}
                    onRetry={retryCompletion}
                    onClearRatingError={() => setRatingError(undefined)}
                    onSubmitRating={(score, comment) => submitRating(score, comment)}
                    onDone={exitCompletedTrip}
                  />
                ) : null}
              </>
            ) : null}
            {section === 'earnings' ? <EarningsScreen /> : null}
            {section === 'vehicle' ? <VehicleScreen /> : null}
            {section === 'history' ? <HistoryScreen /> : null}
            {section === 'profile' ? (
              <ProfileScreen onDriverVersionChange={handleDriverVersionChange} />
            ) : null}
            {section === 'feedback' ? <FeedbackScreen rideId={ride?.id} /> : null}
            {offer && stage === 'none' ? (
              <OfferSheet
                offer={offer}
                secondsRemaining={remaining}
                busy={busy}
                onAccept={() => void acceptOffer()}
                onPass={passOffer}
                onDismiss={dismissOffer}
              />
            ) : null}
            {stage !== 'completed' && section === 'home' && appError ? (
              <View
                style={{
                  position: 'absolute',
                  left: theme.space[3],
                  right: theme.space[3],
                  top: theme.space[2],
                }}
              >
                <Text style={{ color: theme.color.fg, fontSize: theme.font.micro }}>{appError}</Text>
              </View>
            ) : null}
            {cancelState.open && cancelState.rideId ? (
              <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : undefined}
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  top: 0,
                  bottom: 0,
                  justifyContent: 'flex-end',
                }}
              >
                <SafeAreaView
                  style={{
                    maxHeight: '90%',
                    width: '100%',
                    maxWidth: 412,
                    alignSelf: 'center',
                    paddingHorizontal: theme.space[2],
                    paddingBottom: theme.space[2],
                  }}
                >
                  <ScrollView
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator={false}
                  >
                    <DriverCancelSheet
                      preview={cancelState.preview}
                      loading={cancelState.loadingPreview}
                      previewError={cancelState.previewError}
                      selectedReasonCode={cancelState.selectedReasonCode}
                      note={cancelState.note}
                      submitting={cancelState.submitting}
                      submitError={cancelState.submitError}
                      nowMs={nowMs}
                      onRetryPreview={retryCancelPreview}
                      onSelectReason={(reasonCode) =>
                        dispatchCancel({ type: 'selectReason', reasonCode })}
                      onNoteChange={(note) => dispatchCancel({ type: 'note', note })}
                      onConfirm={() => void confirmDriverCancellation()}
                      onDismiss={dismissCancelSheet}
                    />
                  </ScrollView>
                </SafeAreaView>
              </KeyboardAvoidingView>
            ) : null}
          </View>
          <DriverAppMenu
            open={menuOpen}
            stage={stage}
            section={section}
            appearancePreference={appearanceState.appearancePreference}
            onClose={() => setMenuOpen(false)}
            onNavigate={navigateSection}
            onAppearanceChange={appearanceState.setAppearancePreference}
            onSignOut={() => void handleSignOut()}
          />
        </>
      )}
    </View>
  );
}

function DriverUiProvider({ children }: { readonly children: ReactNode }) {
  const appearanceState = useAppearance();
  return (
    <TokenProvider mode="driver" appearance={appearanceState.appearance}>
      {children}
    </TokenProvider>
  );
}

export default function App() {
  const systemAppearance = useColorScheme() === 'dark' ? 'dark' : 'light';
  return (
    <ThemeProvider
      role="driver"
      systemAppearance={systemAppearance}
      storage={getDefaultStorage()}
      storageKey="ridehailing.appearance"
    >
      <DriverUiProvider>
        <DriverApp />
      </DriverUiProvider>
    </ThemeProvider>
  );
}
