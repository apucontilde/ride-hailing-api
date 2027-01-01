import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { StatusBar } from 'expo-status-bar';
import { AppState, SafeAreaView, useColorScheme, View } from 'react-native';
import type { ModelRide, ModelRideStop } from '@ride-hailing/api-client';
import { getDefaultStorage, loginFailureMessage, sessionAccountKey, toApiFailure } from '@poc/core';
import { ThemeProvider, useAppearance } from '@poc/theme';
import { TokenProvider, canSubmitRating, ratingRequestBody, useTheme } from '@poc/ui';
import ForgotPasswordScreen from './src/features/auth/ForgotPasswordScreen';
import LoginScreen from './src/features/auth/LoginScreen';
import RegisterScreen from './src/features/auth/RegisterScreen';
import ResetPasswordScreen from './src/features/auth/ResetPasswordScreen';
import { resetTokenFromResponse } from './src/features/auth/resetToken';
import { parseSocialProviders } from './src/features/auth/social';
import HomeScreen from './src/features/home/HomeScreen';
import { ItineraryEditorSheet } from './src/features/home/ItineraryEditorSheet';
import { RequestConfirmOverlay } from './src/features/home/RequestConfirmOverlay';
import {
  buildRequestConfirmationSnapshot,
  canOpenRequestConfirmation,
  isRequestConfirmationStale,
  requestConfirmationCreateInput,
  type RequestConfirmationInput,
  type RequestConfirmationSnapshot,
} from './src/features/home/requestConfirmation';
import { useLiveQuote } from './src/features/home/useLiveQuote';
import HistoryScreen from './src/features/history/HistoryScreen';
import {
  isTripRouteRequestCurrent,
  loadTripRoute,
  type TripRouteGuardTicket,
  type TripRouteLoadOutcome,
  type TripRouteResult,
} from './src/features/ride/tripRoute';
import ProfileScreen from './src/features/profile/ProfileScreen';
import MatchingScreen from './src/features/ride/MatchingScreen';
import ReceiptScreen from './src/features/ride/ReceiptScreen';
import TripScreen from './src/features/ride/TripScreen';
import { CancelRideSuccess } from './src/features/ride/CancelRideSuccess';
import { DriverCancelledNotice } from './src/features/ride/DriverCancelledNotice';
import { createDriverCancelledNoticeStore } from './src/features/ride/driverCancelledNoticeStore';
import type { CancelRideConfirmInput } from './src/features/ride/CancelRideControl';
import {
  cancellationResultFromRide,
  submitCancellation,
  type CancellationReconcileResult,
  type CancellationResultView,
  type CancellationSubmitOutcome,
} from './src/features/ride/cancelFlow';
import SafetyScreen from './src/features/safety/SafetyScreen';
import FeedbackScreen from './src/features/support/FeedbackScreen';
import { tierIdFor } from './src/features/ride/format';
import {
  addStop,
  moveStop,
  removeStop,
  RIDE_MAX_STOPS,
  type StopMoveDirection,
} from './src/features/ride/itinerary';
import {
  normalizePlaceDetails,
  normalizePlaces,
  reverseGeocodePoint,
  type PlaceResult,
} from './src/features/ride/places';
import { loadReceipt } from './src/features/ride/receiptFlow';
import {
  classifyPlaceDetailError,
  initialPlaceDetailState,
  placeDetailsReducer,
  retryPlaceDetails,
  type PlaceDetailState,
} from './src/features/search/placeDetails';
import {
  driverCancelledNoticeReasonLabel,
  initialRiderLifecycleState,
  isRecentDriverCancelledRide,
  isRiderLocationLive,
  isTerminalRideStatus,
  latestRiderDestination,
  normalizeCancelledBy,
  riderLifecycleReducer,
  riderRouteRetryReset,
  riderEtaForStage,
  riderStatusCopy,
  shouldApplyRestoredRideEndpoints,
  stageFromRide,
  type RiderLifecycleAction,
  type RiderMenuSection,
  type RiderStage,
} from './src/features/ride/state';
import {
  isLifecycleTicketCurrent,
  nextLifecycleTicket,
  resolveCurrentRide,
  resolveRideCreation,
} from './src/features/ride/requestFlow';
import type { RidePaymentSectionProps } from './src/features/payments/RidePaymentSection';
import PaymentsScreen from './src/features/payments/PaymentsScreen';
import {
  AUTO_REQUEST_PAYMENT_SELECTION,
  isRidePaymentConflict,
  paymentRetryErrorState,
  requestPaymentCreateBodyFromSubmit,
  ridePaymentChangeBody,
  ridePaymentExpectedVersion,
  type RequestPaymentSelection,
  type RidePaymentChangeTarget,
} from './src/features/payments/payments';
import { runRidePaymentChange } from './src/features/payments/paymentFlow';
import { CashPaymentConfirmationWindow } from './src/features/payments/CashPaymentConfirmationWindow';
import {
  cashConfirmationReceiptTotalLabel,
  cashPaymentConfirmationEligibility,
  createCashPaymentConfirmationController,
  submitCashPaymentReport,
  CASH_CONFIRM_TOTAL_UNAVAILABLE_MESSAGE,
  type CashPaymentConfirmationController,
  type CashReportIntent,
} from './src/features/payments/cashPaymentConfirmation';
import { usePaymentMethods } from './src/features/payments/usePaymentMethods';
import PromotionsPanel from './src/features/promotions/PromotionsPanel';
import {
  promotionQuoteContextFromEstimate,
  promotionQuoteContextKey,
} from './src/features/promotions/promotions';
import { usePromotionsCapability } from './src/features/promotions/usePromotionsCapability';
import { isDestinationConflict, rideExpectedVersion } from './src/features/ride/destination';
import { runDestinationChange } from './src/features/ride/destinationFlow';
import {
  applyStopProgressToStops,
  mergeRiderStops,
  parseStopProgressMessage,
  type RideStopInput,
  type RiderRideStop,
} from './src/features/ride/stops';
import { useLocationPing } from './src/features/ride/useLocationPing';
import { useTextScale } from './src/features/a11y/textScale';
import { useNearbyDrivers } from './src/features/home/useNearbyDrivers';
import { RiderAppMenu, RiderTopBar } from './src/features/menu/AppMenu';
import PlaceSearchScreen from './src/features/search/PlaceSearchScreen';
import {
  placeSearchFavoriteSaveLabel,
  type PlaceSearchMode,
} from './src/features/search/copy';
import {
  apiFailureMessage,
  riderApi,
  type ApiPoint,
  type RideRequestInput,
} from './src/services/api';
import { newIdempotencyKey } from './src/services/idempotency';
import { currentPosition, ensurePermission } from './src/services/location';
import { pushAdapter } from './src/services/push';
import {
  registerPushDevice,
  unregisterPushDevice,
  type PushRegistrationState,
} from './src/services/pushCore';
import { session } from './src/services/session';
import { rideSocket } from './src/services/socket';
import type { RiderLocationStatus } from './src/features/home/HomeScreen';

const NOT_A_RIDER = 'This account is not a rider.';
const SESSION_EXPIRED_NOTICE = 'Your session expired. Please sign in again.';
const SOCIAL_PROVIDERS = parseSocialProviders(process.env.EXPO_PUBLIC_SOCIAL_PROVIDERS);

function activeAccountKey(): string | null {
  return session.accountKey?.() ?? sessionAccountKey(session.accessToken());
}

type AuthScreen = 'login' | 'register' | 'forgot' | 'reset';
type SearchOrigin =
  | 'home'
  | 'editor-add-stop'
  | 'editor-change-destination'
  | 'trip-destination';

function RiderApp() {
  const theme = useTheme();
  const appearanceState = useAppearance();
  const textScale = useTextScale();
  const [lifecycle, dispatchLifecycle] = useReducer(
    riderLifecycleReducer,
    'login' as RiderStage,
    initialRiderLifecycleState,
  );
  const lifecycleRef = useRef(lifecycle);
  lifecycleRef.current = lifecycle;
  const lifecycleEpochRef = useRef(0);
  const dispatch = useCallback((action: RiderLifecycleAction): void => {
    lifecycleEpochRef.current += 1;
    dispatchLifecycle(action);
  }, []);
  const {
    stage,
    menuSection,
    ride,
    rideStops,
    rideStatus,
    rideEta,
    driver,
    cancelBusy,
    cancelError,
    receipt,
    receiptError,
    ratingOpen,
    ratingBusy,
    ratingError,
    ratedScore,
    paymentBusy,
    paymentError,
    paymentErrorKind,
    paymentRetryNonRetryable,
    paymentRetryChange,
    tripRouteError,
    requestError,
    pendingDestination,
    driverCancelledNotice,
  } = lifecycle;
  const [booting, setBooting] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [authScreen, setAuthScreen] = useState<AuthScreen>('login');
  const [authError, setAuthError] = useState<string | undefined>(undefined);
  const [authBusy, setAuthBusy] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | undefined>(undefined);
  const [forgotSent, setForgotSent] = useState<string | undefined>(undefined);
  const [resetToken, setResetToken] = useState('');
  const [loginError, setLoginError] = useState<string | undefined>(undefined);
  const [loginBusy, setLoginBusy] = useState(false);
  const [socialError, setSocialError] = useState<string | undefined>(undefined);
  const [socialBusy, setSocialBusy] = useState(false);
  const socialBusyRef = useRef(false);
  const [pushState, setPushState] = useState<PushRegistrationState>({ status: 'idle' });
  const pushTokenRef = useRef<string | undefined>(undefined);
  const pushGenerationRef = useRef(0);

  const [pickup, setPickup] = useState<ApiPoint | null>(null);
  const [dropoff, setDropoff] = useState<ApiPoint | null>(null);
  const pickupRef = useRef<ApiPoint | null>(null);
  const dropoffRef = useRef<ApiPoint | null>(null);
  const [intermediateStops, setIntermediateStops] = useState<readonly ApiPoint[]>([]);
  const [riderLocation, setRiderLocation] = useState<{ lat: number; lng: number } | null>(null);
  const [locationStatus, setLocationStatus] = useState<RiderLocationStatus>('idle');
  const locationRequestRef = useRef(0);
  const [selectedTier, setSelectedTier] = useState<string | undefined>(undefined);
  const [requestPaymentSelection, setRequestPaymentSelection] = useState<RequestPaymentSelection>(
    AUTO_REQUEST_PAYMENT_SELECTION,
  );
  const [requestBusy, setRequestBusy] = useState(false);
  const requestBusyRef = useRef(false);
  const [requestConfirm, setRequestConfirm] = useState<RequestConfirmationSnapshot | undefined>(undefined);
  const requestConfirmRef = useRef<RequestConfirmationSnapshot | undefined>(undefined);
  const requestConfirmTokenRef = useRef(0);
  // Synchronous WS terminal record for an in-flight create: React state may
  // not have committed the terminal frame yet when POST /rides resolves.
  const lastTerminalRideEventRef = useRef<{ rideId: string; status: string } | undefined>(undefined);
  const cancelBusyRef = useRef(false);
  const ratingBusyRef = useRef(false);
  const ratingSubmittedRef = useRef(false);
  const paymentBusyRef = useRef(false);
  const paymentRequestRef = useRef(0);
  const paymentRefreshInFlightRef = useRef(false);
  const paymentRefreshRequestRef = useRef(0);
  const [paymentRefreshing, setPaymentRefreshing] = useState(false);
  const [paymentRefreshError, setPaymentRefreshError] = useState<string | undefined>(undefined);
  const [, refreshCashPaymentSurface] = useReducer((value: number) => value + 1, 0);
  const cashPaymentControllerRef = useRef<CashPaymentConfirmationController | null>(null);
  const cashPaymentTotalRequestRef = useRef(0);
  const restoreRequestRef = useRef(0);
  const destinationBusyRef = useRef(false);
  const destinationRequestRef = useRef(0);
  const tripRouteRequestRef = useRef(0);
  const authEpochRef = useRef(0);
  const sessionExpiryRef = useRef(false);
  const signOutInProgressRef = useRef(false);
  const [destinationError, setDestinationError] = useState<string | undefined>(undefined);
  const [restoreRouteTick, setRestoreRouteTick] = useState(0);

  const getCashPaymentController = useCallback((): CashPaymentConfirmationController => {
    if (!cashPaymentControllerRef.current) {
      cashPaymentControllerRef.current = createCashPaymentConfirmationController();
    }
    return cashPaymentControllerRef.current;
  }, []);

  const bumpCashPaymentSurface = useCallback((): void => {
    refreshCashPaymentSurface();
  }, []);

  const resetCashPaymentSession = useCallback((): void => {
    cashPaymentControllerRef.current?.resetSession();
    cashPaymentControllerRef.current = createCashPaymentConfirmationController();
    cashPaymentTotalRequestRef.current += 1;
    bumpCashPaymentSurface();
  }, [bumpCashPaymentSurface]);

  const [searchMode, setSearchMode] = useState<PlaceSearchMode>('dropoff');
  const [searchOrigin, setSearchOrigin] = useState<SearchOrigin>('home');
  const [itineraryEditorOpen, setItineraryEditorOpen] = useState(false);
  const [placeQuery, setPlaceQuery] = useState('');
  const [placeResults, setPlaceResults] = useState<readonly PlaceResult[]>([]);
  const [placeError, setPlaceError] = useState<string | undefined>(undefined);
  const [placeLoading, setPlaceLoading] = useState(false);
  const [placeVersion, setPlaceVersion] = useState(0);
  const [placeDetail, setPlaceDetail] = useState<PlaceDetailState>(initialPlaceDetailState);
  const [placeDetailTarget, setPlaceDetailTarget] = useState<PlaceResult | undefined>(undefined);
  const [placeDetailVersion, setPlaceDetailVersion] = useState(0);
  const [locationAddressStatus, setLocationAddressStatus] = useState<
    'idle' | 'loading' | 'ready' | 'empty' | 'error'
  >('idle');
  const [locationAddressError, setLocationAddressError] = useState<string | undefined>(undefined);
  const locationGeocodeRef = useRef(0);
  const [receiptVersion, setReceiptVersion] = useState(0);
  const [cancelResult, setCancelResult] = useState<CancellationResultView | undefined>(undefined);
  const driverCancelledNoticeStoreRef = useRef<ReturnType<typeof createDriverCancelledNoticeStore> | undefined>(undefined);
  if (driverCancelledNoticeStoreRef.current === undefined) {
    driverCancelledNoticeStoreRef.current = createDriverCancelledNoticeStore(getDefaultStorage());
  }
  const driverCancelledNoticeStore = driverCancelledNoticeStoreRef.current;
  const noticeFetchRef = useRef(0);
  const noticeRecoveryRef = useRef(0);
  const accountKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = appearanceState.appearance;
    document.documentElement.style.colorScheme = appearanceState.appearance;
    document.documentElement.style.backgroundColor = theme.color.bg;
  }, [appearanceState.appearance, theme.color.bg]);

  const closeRequestConfirmation = useCallback((): void => {
    requestConfirmTokenRef.current += 1;
    requestConfirmRef.current = undefined;
    setRequestConfirm(undefined);
    if (lifecycleRef.current.requestError !== undefined) {
      dispatch({ type: 'setRequestError', message: undefined });
    }
  }, [dispatch]);

  /**
   * Clear the visible notice and persist the per-account dismissal marker so
   * reload never resurrects the same cancelled ride.
   */
  const clearDriverCancelledNotice = useCallback((): void => {
    const notice = lifecycleRef.current.driverCancelledNotice;
    if (notice === undefined) return;
    noticeFetchRef.current += 1;
    noticeRecoveryRef.current += 1;
    dispatch({ type: 'driverCancelledNoticeDismissed', rideId: notice.rideId });
    const accountKey = session.accountKey?.() ?? null;
    if (accountKey) {
      void driverCancelledNoticeStore.dismiss(accountKey, notice.rideId).catch(() => undefined);
    }
  }, [dispatch, driverCancelledNoticeStore]);
  const clearDriverCancelledNoticeRef = useRef(clearDriverCancelledNotice);
  clearDriverCancelledNoticeRef.current = clearDriverCancelledNotice;

  const quote = useLiveQuote(
    pickup,
    dropoff,
    intermediateStops,
    stage === 'home' && !booting && requestConfirm === undefined,
  );
  const setQuoteRouteResult = quote.setRouteResult;
  const resetQuoteRouteResult = quote.resetRouteResult;
  const applyTripRouteSuccess = useCallback((result: TripRouteResult): void => {
    setQuoteRouteResult({
      routeState: result.routeState,
      etaSeconds: result.etaSeconds,
      totalDistanceM: result.totalDistanceM,
      totalDurationS: result.totalDurationS,
      snappedWaypoints: result.snappedWaypoints,
    });
    if (lifecycleRef.current.tripRouteError !== undefined) {
      dispatch({ type: 'setRouteError', message: undefined });
    }
  }, [dispatch, setQuoteRouteResult]);
  const resetTripRouteState = useCallback((): void => {
    resetQuoteRouteResult();
  }, [resetQuoteRouteResult]);
  const runActiveTripRoute = useCallback(async (options: {
    readonly rideId: string;
    readonly from: ApiPoint;
    readonly destination: ApiPoint;
    readonly serverStops: readonly RideStopInput[] | null | undefined;
    readonly stages: readonly RiderStage[];
    readonly authEpoch?: number;
    readonly extraCurrent?: () => boolean;
  }): Promise<TripRouteLoadOutcome> => {
    if (options.extraCurrent !== undefined && !options.extraCurrent()) {
      return { kind: 'stale' };
    }
    const requestId = tripRouteRequestRef.current + 1;
    tripRouteRequestRef.current = requestId;
    const authEpoch = options.authEpoch ?? authEpochRef.current;
    const ticket: TripRouteGuardTicket = {
      authEpoch,
      rideId: options.rideId,
      requestId,
      stages: options.stages,
    };
    const isCurrent = (): boolean => {
      if (options.extraCurrent !== undefined && !options.extraCurrent()) return false;
      const current = lifecycleRef.current;
      return isTripRouteRequestCurrent(ticket, {
        authEpoch: authEpochRef.current,
        hasSession: session.current() !== null,
        requestId: tripRouteRequestRef.current,
        rideId: current.ride?.id,
        terminalRideId: current.terminalRideId,
        stage: current.stage,
        status: current.rideStatus ?? current.ride?.status,
      });
    };
    if (!isCurrent()) return { kind: 'stale' };
    return loadTripRoute(
      {
        from: options.from,
        destination: options.destination,
        serverStops: options.serverStops,
      },
      {
        route: (routeFrom, routeTo, routeStops) =>
          riderApi.waypointRoute(routeFrom, routeTo, routeStops),
        isCurrent,
      },
    );
  }, []);
  const refreshTripRouteForStops = useCallback(
    async (rideId: string, stops: readonly RiderRideStop[]): Promise<void> => {
      const from = pickupRef.current;
      const destination = dropoffRef.current ?? undefined;
      if (!from || !destination) return;
      const outcome = await runActiveTripRoute({
        rideId,
        from,
        destination,
        serverStops: stops,
        stages: ['trip'],
      });
      if (outcome.kind === 'loaded') {
        applyTripRouteSuccess(outcome.result);
        return;
      }
      if (outcome.kind !== 'error') return;
      console.error('Rider route refresh after stop progress failed', outcome.error);
      resetTripRouteState();
      dispatch({ type: 'setRouteError', message: apiFailureMessage(outcome.error) });
    },
    [applyTripRouteSuccess, dispatch, resetTripRouteState, runActiveTripRoute],
  );
  const restoreActiveTripRoute = useCallback(async (): Promise<void> => {
    const current = lifecycleRef.current;
    const rideId = current.ride?.id;
    if (!rideId) return;
    const from = pickupRef.current;
    const destination = dropoffRef.current ?? undefined;
    if (!from || !destination) return;
    const outcome = await runActiveTripRoute({
      rideId,
      from,
      destination,
      serverStops: current.rideStops,
      stages: ['matching', 'trip'],
    });
    if (outcome.kind === 'loaded') {
      applyTripRouteSuccess(outcome.result);
      return;
    }
    if (outcome.kind !== 'error') return;
    console.error('Rider restored active-trip route failed', outcome.error);
    resetTripRouteState();
    dispatch({ type: 'setRouteError', message: apiFailureMessage(outcome.error) });
  }, [applyTripRouteSuccess, dispatch, resetTripRouteState, runActiveTripRoute]);
  useEffect(() => {
    if (restoreRouteTick === 0) return;
    void restoreActiveTripRoute();
  }, [restoreRouteTick, restoreActiveTripRoute]);
  const nearbyDrivers = useNearbyDrivers(pickup, stage !== 'login' && !booting);
  const paymentMethodsActive = !booting
    && menuSection === null
    && (stage === 'home' || stage === 'matching' || stage === 'trip' || stage === 'receipt');
  const paymentMethodList = usePaymentMethods(paymentMethodsActive);
  const promotionsEnabled = usePromotionsCapability(stage !== 'login' && !booting);
  const selectedPromoEstimate = selectedTier === undefined
    ? undefined
    : quote.estimates.find(
        (estimate, estimateIndex) => tierIdFor(estimate.vehicle_type, estimateIndex) === selectedTier,
      );
  const quotePromoContext = promotionQuoteContextFromEstimate(selectedPromoEstimate, quote.currency);
  const quotePromoContextKey = promotionQuoteContextKey({
    pickup,
    dropoff,
    stops: intermediateStops,
    context: quotePromoContext,
  });
  const etaSeconds = riderEtaForStage(stage, quote.etaSeconds, rideEta);
  const displayedRouteError = stage === 'home' ? quote.error : tripRouteError;
  const visibleStage: RiderStage = menuSection ?? stage;
  const requestConfirmationInput: RequestConfirmationInput = {
    pickup,
    dropoff,
    stops: intermediateStops,
    selectedTier,
    estimates: quote.estimates,
    currency: quote.currency,
    routeState: quote.routeState,
    totalDistanceM: quote.totalDistanceM,
    totalDurationS: quote.totalDurationS,
    paymentMethods: paymentMethodList.methods,
    paymentSelection: requestPaymentSelection,
    paymentMethodsLoading: paymentMethodList.loading,
    paymentMethodsError: paymentMethodList.error,
    loading: quote.loading,
    quoteError: displayedRouteError,
    requestBusy,
    rideActive: ride !== null || stage !== 'home' || menuSection !== null,
    itineraryEditorOpen,
  };
  const requestConfirmStale = requestConfirm !== undefined
    && isRequestConfirmationStale(requestConfirm, requestConfirmationInput);

  const openRequestConfirmation = (): void => {
    if (itineraryEditorOpen || requestConfirmRef.current !== undefined) return;
    if (!canOpenRequestConfirmation(requestConfirmationInput)) return;
    const snapshot = buildRequestConfirmationSnapshot(requestConfirmationInput);
    if (snapshot === undefined) return;
    requestConfirmTokenRef.current += 1;
    if (lifecycleRef.current.requestError !== undefined) {
      dispatch({ type: 'setRequestError', message: undefined });
    }
    requestConfirmRef.current = snapshot;
    setRequestConfirm(snapshot);
  };

  const handleDismissRequestConfirmation = (): void => {
    if (requestBusy || requestBusyRef.current) return;
    closeRequestConfirmation();
  };

  const handleRefreshRequestConfirmation = (): void => {
    if (requestBusy || requestBusyRef.current) return;
    if (!canOpenRequestConfirmation(requestConfirmationInput)) {
      closeRequestConfirmation();
      quote.refresh();
      return;
    }
    const snapshot = buildRequestConfirmationSnapshot(requestConfirmationInput);
    if (snapshot === undefined) {
      closeRequestConfirmation();
      quote.refresh();
      return;
    }
    requestConfirmTokenRef.current += 1;
    requestConfirmRef.current = snapshot;
    setRequestConfirm(snapshot);
    if (lifecycleRef.current.requestError !== undefined) {
      dispatch({ type: 'setRequestError', message: undefined });
    }
  };

  const locateCurrentLocation = useCallback(async (): Promise<void> => {
    clearDriverCancelledNotice();
    const requestId = locationRequestRef.current + 1;
    locationRequestRef.current = requestId;
    locationGeocodeRef.current += 1;
    setLocationStatus('loading');
    setLocationAddressStatus('idle');
    setLocationAddressError(undefined);
    const granted = await ensurePermission();
    if (requestId !== locationRequestRef.current) return;
    if (!granted) {
      setLocationStatus('denied');
      return;
    }
    const fix = await currentPosition();
    if (requestId !== locationRequestRef.current) return;
    if (!fix) {
      setLocationStatus('error');
      return;
    }
    const base: ApiPoint = { lat: fix.lat, lng: fix.lng };
    setRiderLocation({ lat: fix.lat, lng: fix.lng });
    pickupRef.current = base;
    setPickup(base);
    setSelectedTier(undefined);
    setLocationStatus('ready');
    const geocodeRequestId = locationGeocodeRef.current + 1;
    locationGeocodeRef.current = geocodeRequestId;
    setLocationAddressStatus('loading');
    const outcome = await reverseGeocodePoint(
      (lat, lng) => riderApi.geocode(lat, lng),
      fix.lat,
      fix.lng,
    );
    if (requestId !== locationRequestRef.current || geocodeRequestId !== locationGeocodeRef.current) return;
    if (pickupRef.current !== base) return;
    if (outcome.status === 'resolved') {
      const next: ApiPoint = { ...base, label: outcome.label };
      pickupRef.current = next;
      setPickup(next);
      setLocationAddressStatus('ready');
      setLocationAddressError(undefined);
    } else if (outcome.status === 'empty') {
      // Keep the real coordinate and never invent an address for it.
      setLocationAddressStatus('empty');
    } else {
      setLocationAddressStatus('error');
      setLocationAddressError(outcome.message);
    }
  }, [clearDriverCancelledNotice]);

  const retryLocationAddress = useCallback(async (): Promise<void> => {
    const point = pickupRef.current;
    if (!point) return;
    const geocodeRequestId = locationGeocodeRef.current + 1;
    locationGeocodeRef.current = geocodeRequestId;
    setLocationAddressStatus('loading');
    setLocationAddressError(undefined);
    const outcome = await reverseGeocodePoint(
      (lat, lng) => riderApi.geocode(lat, lng),
      point.lat,
      point.lng,
    );
    if (geocodeRequestId !== locationGeocodeRef.current) return;
    if (pickupRef.current !== point) return;
    if (outcome.status === 'resolved') {
      const next: ApiPoint = { ...point, label: outcome.label };
      pickupRef.current = next;
      setPickup(next);
      setLocationAddressStatus('ready');
      setLocationAddressError(undefined);
    } else if (outcome.status === 'empty') {
      setLocationAddressStatus('empty');
    } else {
      setLocationAddressStatus('error');
      setLocationAddressError(outcome.message);
    }
  }, []);

  useEffect(() => {
    if (stage !== 'home' || pickup !== null || session.current() === null) return;
    void locateCurrentLocation();
  }, [stage, pickup, locateCurrentLocation]);

  // A stage change (including a WS-driven offer/acceptance) never leaves a drawer open.
  useEffect(() => {
    setMenuOpen(false);
  }, [stage]);

  // Leaving Home, an active/completed ride, or a menu section invalidates the
  // confirmation snapshot. Never invalidate an in-flight create from a WS
  // stage change: handleRequest owns the token until it sees the outcome.
  useEffect(() => {
    if (requestBusyRef.current) return;
    if (stage !== 'home' || ride !== null || menuSection !== null) {
      closeRequestConfirmation();
    }
  }, [stage, ride, menuSection, requestBusy, closeRequestConfirmation]);

  // Stage transitions, active rides, menu sections and searches close the
  // Home itinerary editor; draft edits already applied remain in App state.
  useEffect(() => {
    if (stage !== 'home' || ride !== null || menuSection !== null) {
      setItineraryEditorOpen(false);
    }
  }, [stage, ride, menuSection]);

  // History is read-only and must never hide an active ride stage.
  useEffect(() => {
    if (
      menuSection === 'history'
      && (stage === 'matching' || stage === 'trip' || stage === 'receipt')
    ) {
      dispatch({ type: 'setMenuSection', section: null });
    }
  }, [menuSection, stage, dispatch]);

  const openMenuSection = useCallback((section: RiderMenuSection): void => {
    setMenuOpen(false);
    setItineraryEditorOpen(false);
    if (
      section === 'history'
      && (stage === 'matching' || stage === 'trip' || stage === 'receipt')
    ) {
      return;
    }
    dispatch({ type: 'setMenuSection', section });
  }, [stage, dispatch]);

  const applyRideEndpoints = useCallback((active: ModelRide): void => {
    if (
      typeof active.pickup_lat === 'number'
      && typeof active.pickup_lng === 'number'
    ) {
      const restoredPickup = {
        lat: active.pickup_lat,
        lng: active.pickup_lng,
        label: active.pickup_address ?? 'Pickup',
      };
      pickupRef.current = restoredPickup;
      setPickup(restoredPickup);
    }
    if (
      typeof active.dropoff_lat === 'number'
      && typeof active.dropoff_lng === 'number'
    ) {
      const restoredDropoff = {
        lat: active.dropoff_lat,
        lng: active.dropoff_lng,
        label: active.dropoff_address ?? 'Destination',
      };
      dropoffRef.current = restoredDropoff;
      setDropoff(restoredDropoff);
    }
  }, []);

  /**
   * Apply the authoritative server catalog reason label to an already-shown
   * driver-cancelled notice. Any failure leaves the generic actor fallback.
   */
  const fetchDriverCancelledNoticeReason = useCallback(async (
    rideId: string,
    authEpoch: number,
  ): Promise<void> => {
    if (session.current() === null) return;
    const requestId = noticeFetchRef.current + 1;
    noticeFetchRef.current = requestId;
    try {
      const detail = await riderApi.getRide(rideId);
      if (requestId !== noticeFetchRef.current) return;
      if (authEpoch !== authEpochRef.current || session.current() === null) return;
      const current = lifecycleRef.current;
      if (current.driverCancelledNotice?.rideId !== rideId) return;
      const ride = detail?.ride;
      if (!ride || ride.id !== rideId || ride.status !== 'cancelled') return;
      if (normalizeCancelledBy(ride.cancelled_by) !== 'driver') return;
      const reasonLabel = driverCancelledNoticeReasonLabel(ride);
      if (reasonLabel === undefined) return;
      dispatch({ type: 'driverCancelledNoticeReasonLoaded', rideId, reasonLabel });
    } catch {
      // Generic actor line remains; no raw error is surfaced in the notice.
    }
  }, [dispatch]);

  /**
   * Recover a recent, undismissed driver-cancelled notice on boot/login/
   * reconnect/current-ride restore from the authoritative ride read.
   */
  const recoverDriverCancelledNotice = useCallback(async (options?: {
    readonly authEpoch?: number;
  }): Promise<void> => {
    const accountKey = session.accountKey?.() ?? null;
    if (!accountKey || session.current() === null) return;
    const startState = lifecycleRef.current;
    if (
      startState.ride !== null
      || startState.driverCancelledNotice !== undefined
      || startState.stage === 'matching'
      || startState.stage === 'trip'
      || startState.stage === 'receipt'
    ) {
      return;
    }
    const authEpoch = options?.authEpoch ?? authEpochRef.current;
    const requestId = noticeRecoveryRef.current + 1;
    noticeRecoveryRef.current = requestId;
    const alive = (): boolean =>
      requestId === noticeRecoveryRef.current
      && authEpoch === authEpochRef.current
      && session.current() !== null;
    let dismissed: readonly string[] = [];
    let candidateRideId: string | undefined;
    try {
      const record = await driverCancelledNoticeStore.load(accountKey);
      if (!alive()) return;
      dismissed = record.dismissedRideIds;
      if (
        record.pendingRideId !== undefined
        && !dismissed.includes(record.pendingRideId)
      ) {
        candidateRideId = record.pendingRideId;
      }
    } catch {
      // Fall through to the history lookup.
    }
    if (candidateRideId === undefined) {
      try {
        const history = await riderApi.rideHistoryResult({ limit: 5 });
        if (!alive()) return;
        const rides = Array.isArray(history.data?.rides) ? history.data.rides : [];
        const current = lifecycleRef.current;
        const nowMs = Date.now();
        const match = rides.find((ride) => {
          const id = typeof ride.id === 'string' ? ride.id.trim() : '';
          if (id.length === 0 || dismissed.includes(id)) return false;
          if (id === current.terminalRideId || id === current.ride?.id) return false;
          return isRecentDriverCancelledRide(ride, nowMs);
        });
        candidateRideId = match?.id?.trim();
      } catch {
        return;
      }
    }
    if (candidateRideId === undefined || candidateRideId.length === 0) return;
    try {
      const detail = await riderApi.getRide(candidateRideId);
      if (!alive()) return;
      const ride = detail?.ride;
      if (!ride || ride.id !== candidateRideId || ride.status !== 'cancelled') return;
      if (normalizeCancelledBy(ride.cancelled_by) !== 'driver') return;
      const latest = await driverCancelledNoticeStore.load(accountKey).catch(() => undefined);
      if (latest?.dismissedRideIds.includes(candidateRideId) === true) return;
      if (!alive()) return;
      const current = lifecycleRef.current;
      if (current.ride !== null) return;
      if (current.driverCancelledNotice !== undefined) return;
      if (current.terminalRideId !== undefined) {
        const sameRide = current.terminalRideId === candidateRideId;
        if (!sameRide || current.terminalStatus !== undefined) return;
      }
      const reasonLabel = driverCancelledNoticeReasonLabel(ride);
      dispatch({
        type: 'driverCancelledNoticeRecovered',
        rideId: candidateRideId,
        ...(reasonLabel !== undefined ? { reasonLabel } : {}),
      });
      await driverCancelledNoticeStore.setPendingRide(accountKey, candidateRideId).catch(() => undefined);
    } catch {
      // No notice for a failed/unrelated recovery read.
    }
  }, [dispatch, driverCancelledNoticeStore]);

  /**
   * Authoritative restore: `null` clears every active ride-local field and
   * returns Home (a completed receipt is preserved). Quote/pickup/dropoff state
   * is intentionally preserved because it is owned by the request composer, not
   * by an active ride. An older response is ignored once a newer request or
   * local lifecycle change has happened.
   */
  const restoreCurrentRide = useCallback(async (options?: {
    readonly cancelError?: string;
    readonly preserveRequestConfirmation?: boolean;
  }): Promise<boolean> => {
    const ticket = nextLifecycleTicket(
      restoreRequestRef.current,
      lifecycleEpochRef.current,
    );
    restoreRequestRef.current = ticket.requestId;
    const result = await resolveCurrentRide({
      current: () => riderApi.currentRide(),
      isCurrent: () => isLifecycleTicketCurrent(
        ticket,
        restoreRequestRef.current,
        lifecycleEpochRef.current,
      ),
    });
    if (result.kind !== 'ride') return false;
    const active = result.ride;
    if (active && shouldApplyRestoredRideEndpoints(lifecycleRef.current, active)) {
      applyRideEndpoints(active);
    }
    // A null current ride is the normal signed-in state; keep failures as
    // outages and never turn them into "no ride".
    dispatch({
      type: 'rideRestored',
      ride: active,
      stops: result.stops,
      ...(options?.cancelError !== undefined ? { cancelError: options.cancelError } : {}),
    });
    // Never invalidate an in-flight create from a WS/restore race: the create
    // path owns closing/committing the confirmation once it knows the outcome.
    if (!options?.preserveRequestConfirmation) closeRequestConfirmation();
    if (active) {
      const restoredStage = stageFromRide(active.status);
      if (restoredStage === 'matching' || restoredStage === 'trip') {
        setRestoreRouteTick((tick) => tick + 1);
      }
    } else {
      void recoverDriverCancelledNotice({ authEpoch: authEpochRef.current });
    }
    return true;
  }, [
    applyRideEndpoints,
    closeRequestConfirmation,
    dispatch,
    recoverDriverCancelledNotice,
  ]);

  const registerPushNotifications = useCallback(async (): Promise<void> => {
    const generation = pushGenerationRef.current + 1;
    pushGenerationRef.current = generation;
    pushTokenRef.current = undefined;
    setPushState({ status: 'registering' });
    const result = await registerPushDevice(pushAdapter, riderApi);
    if (generation !== pushGenerationRef.current) return;
    if (result.status === 'registered') pushTokenRef.current = result.token;
    setPushState(result);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void session.ready.then(async (tokens) => {
      if (cancelled) return;
      if (!tokens) {
        setBooting(false);
        return;
      }
      accountKeyRef.current = session.accountKey?.() ?? null;
      try {
        const profile = await riderApi.me();
        if (profile.user?.role && profile.user.role !== 'rider') {
          await session.clear();
          if (!cancelled) setLoginError(NOT_A_RIDER);
          return;
        }
        // Restore the authoritative current ride before connecting the socket:
        // the socket's `open` status also triggers a restore, and starting that
        // newer restore before this one settles lets signedIn invalidate the
        // in-flight restore epoch, leaving an active-ride rider on Home.
        await restoreCurrentRide();
        if (!cancelled) {
          dispatch({ type: 'signedIn' });
          rideSocket.connect();
          void registerPushNotifications();
        }
      } catch (cause) {
        if (!cancelled) setLoginError(apiFailureMessage(cause));
      } finally {
        if (!cancelled) setBooting(false);
      }
    }).catch(() => {
      if (!cancelled) setBooting(false);
    });
    return () => {
      cancelled = true;
    };
  }, [restoreCurrentRide, registerPushNotifications, dispatch]);

  useEffect(() => {
    const offRide = rideSocket.on('ride.updated', (message) => {
      const before = lifecycleRef.current;
      const messageRideId = message.ride_id;
      const status = message.status;
      // When a create response was lost, an authoritative WS event still lets
      // the app recover: terminal events converge directly in the reducer,
      // while active statuses re-read GET /rides/current for full ride data.
      // Existing active rides also refresh on forward status transitions so
      // optimistic-concurrency writes (destination/payment) carry the new
      // server version the transition advanced.
      const missingLocalRide = before.ride === null;
      const staleForMissing = missingLocalRide && (
        messageRideId === undefined
        || before.terminalRideId === messageRideId
        || before.stage === 'login'
      );
      const activeTransition = status === 'accepted'
        || status === 'driver_arrived'
        || status === 'in_progress';
      const needsRestore = status !== undefined
        && !isTerminalRideStatus(status)
        && (missingLocalRide ? !staleForMissing : activeTransition);
      const preserveRequestConfirmation = requestBusyRef.current;
      if (
        messageRideId !== undefined
        && isTerminalRideStatus(status)
      ) {
        lastTerminalRideEventRef.current = { rideId: messageRideId, status };
      }
      dispatch({ type: 'rideUpdated', message });
      if (
        status === 'cancelled'
        && normalizeCancelledBy(
          (message as { readonly cancelled_by?: unknown }).cancelled_by,
        ) === 'driver'
      ) {
        const cancelledRideId = messageRideId ?? before.ride?.id;
        const staleForCurrentRide = before.ride !== null
          ? cancelledRideId !== before.ride.id
          : before.terminalRideId !== undefined || before.stage === 'login';
        if (cancelledRideId !== undefined && !staleForCurrentRide) {
          noticeRecoveryRef.current += 1;
          const accountKey = session.accountKey?.() ?? null;
          if (accountKey) {
            void driverCancelledNoticeStore
              .setPendingRide(accountKey, cancelledRideId)
              .catch(() => undefined);
          }
          void fetchDriverCancelledNoticeReason(
            cancelledRideId,
            authEpochRef.current,
          );
        }
      }
      if (!preserveRequestConfirmation) closeRequestConfirmation();
      if (needsRestore) {
        void restoreCurrentRide({ preserveRequestConfirmation });
      }
    });
    const offStopProgress = rideSocket.on('ride.stop_progress', (message) => {
      const before = lifecycleRef.current;
      const rideId = before.ride?.id;
      if (!rideId) return;
      if (before.stage === 'login' || before.stage === 'receipt') return;
      if (before.terminalRideId === rideId) return;
      const currentStatus = before.rideStatus ?? before.ride?.status;
      if (isTerminalRideStatus(currentStatus)) return;
      const update = parseStopProgressMessage(message);
      if (!update) return;
      if (update.rideId !== undefined && update.rideId !== rideId) return;
      const nextStops = applyStopProgressToStops(before.rideStops, update);
      if (nextStops === before.rideStops) return;
      dispatch({ type: 'stopProgress', message });
      if (before.stage === 'trip') void refreshTripRouteForStops(rideId, nextStops);
    });
    const offDriver = rideSocket.on('driver.location', (message) => {
      if (typeof message.lat === 'number' && typeof message.lng === 'number') {
        dispatch({
          type: 'driverLocation',
          point: { lat: message.lat, lng: message.lng, heading: message.heading, label: 'Driver' },
        });
      }
    });
    const offStatus = rideSocket.onStatus((status) => {
      // A reconnect re-reads the authoritative current ride. Subscriptions are
      // installed once and torn down here, so reconnect never duplicates them.
      if (status === 'open') void restoreCurrentRide();
    });
    return () => {
      offRide();
      offStopProgress();
      offDriver();
      offStatus();
    };
  }, [
    restoreCurrentRide,
    dispatch,
    closeRequestConfirmation,
    refreshTripRouteForStops,
    fetchDriverCancelledNoticeReason,
    driverCancelledNoticeStore,
  ]);

  useEffect(() => {
    if (stage !== 'receipt' || !ride?.id) return;
    const rideId = ride.id;
    let alive = true;
    dispatch({ type: 'receiptError', rideId, message: undefined });
    void loadReceipt({
      rideId,
      fetchReceipt: (id) => riderApi.receiptResult(id).then((result) => result.data),
      isCurrent: () => alive,
      messageForError: apiFailureMessage,
    }).then((outcome) => {
      if (!alive) return;
      if (outcome.kind === 'loaded') {
        dispatch({ type: 'receiptLoaded', rideId, receipt: outcome.receipt });
      } else if (outcome.kind === 'error') {
        dispatch({ type: 'receiptError', rideId, message: outcome.message });
      }
    });
    // Re-entering the receipt also refreshes the ride detail payment status.
    void riderApi.getRideResult(rideId).then((result) => {
      if (!alive) return;
      const refreshedRide = result.data.ride;
      if (refreshedRide === undefined || refreshedRide === null) return;
      dispatch({
        type: 'rideSynced',
        ride: refreshedRide,
        ...(result.data.stops !== undefined ? { stops: result.data.stops } : {}),
      });
    }).catch(() => {
      // The receipt error/retry path owns the visible failure; ride detail
      // refresh on re-entry stays best-effort.
    });
    return () => {
      alive = false;
    };
  }, [stage, ride?.id, receiptVersion, dispatch]);

  const retryReceipt = useCallback((): void => {
    const current = lifecycleRef.current;
    if (current.stage !== 'receipt' || !current.ride?.id) return;
    dispatch({ type: 'receiptError', rideId: current.ride.id, message: undefined });
    setReceiptVersion((version) => version + 1);
  }, [dispatch]);

  useEffect(() => {
    if (stage !== 'search' || placeQuery.trim().length < 2 || pickup === null) {
      setPlaceResults([]);
      setPlaceLoading(false);
      return;
    }
    let alive = true;
    setPlaceLoading(true);
    setPlaceError(undefined);
    const handle = globalThis.setTimeout(() => {
      riderApi.places(placeQuery, pickup)
        .then((body) => {
          if (alive) setPlaceResults(normalizePlaces(body.places));
        })
        .catch((cause: unknown) => {
          if (alive) {
            setPlaceResults([]);
            setPlaceError(apiFailureMessage(cause));
          }
        })
        .finally(() => {
          if (alive) setPlaceLoading(false);
        });
    }, 200);
    return () => {
      alive = false;
      globalThis.clearTimeout(handle);
    };
  }, [stage, placeQuery, placeVersion, pickup]);

  const detailPlaceId = placeDetail.placeId;

  useEffect(() => {
    if (stage === 'search') return;
    setPlaceDetail((current) => current.placeId === undefined ? current : initialPlaceDetailState());
    setPlaceDetailTarget((current) => current === undefined ? current : undefined);
  }, [stage]);

  useEffect(() => {
    if (stage !== 'search' || detailPlaceId === undefined) return;
    let alive = true;
    riderApi.details(detailPlaceId)
      .then((body) => {
        if (!alive) return;
        const place = normalizePlaceDetails(body.place);
        setPlaceDetail((current) => placeDetailsReducer(current, {
          type: 'loaded',
          placeId: detailPlaceId,
          place,
        }));
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        const failure = classifyPlaceDetailError(cause);
        setPlaceDetail((current) => placeDetailsReducer(current, {
          type: 'failed',
          placeId: detailPlaceId,
          message: failure.message,
          errorKind: failure.errorKind,
        }));
      });
    return () => {
      alive = false;
    };
  }, [stage, detailPlaceId, placeDetailVersion]);

  const handleOpenPlaceDetail = useCallback((place: PlaceResult): void => {
    setPlaceDetailTarget(place);
    setPlaceDetail((current) => placeDetailsReducer(current, { type: 'open', placeId: place.id }));
    setPlaceDetailVersion((version) => version + 1);
  }, []);

  const handleClosePlaceDetail = useCallback((): void => {
    setPlaceDetail(initialPlaceDetailState());
    setPlaceDetailTarget(undefined);
  }, []);

  const handleRetryPlaceDetail = useCallback((): void => {
    setPlaceDetail((current) => retryPlaceDetails(current));
    setPlaceDetailVersion((version) => version + 1);
  }, []);

  const handlePlaceQueryChange = useCallback((next: string): void => {
    setPlaceQuery(next);
    setPlaceDetail(initialPlaceDetailState());
    setPlaceDetailTarget(undefined);
  }, []);

  const pingLocation = useCallback((point: ApiPoint) => riderApi.ping(point), []);
  useLocationPing(isRiderLocationLive(stage) && session.current() !== null, pingLocation);

  const goToLogin = (notice?: string): void => {
    setAuthScreen('login');
    setAuthError(undefined);
    setAuthNotice(notice);
    setForgotSent(undefined);
    setResetToken('');
    setLoginError(undefined);
    setSocialError(undefined);
  };

  const openAuthScreen = (screen: 'register' | 'forgot'): void => {
    setAuthScreen(screen);
    setAuthError(undefined);
    setAuthNotice(undefined);
    setLoginError(undefined);
    setSocialError(undefined);
    if (screen === 'forgot') setForgotSent(undefined);
  };

  /**
   * Shared sign-in completion for password and social auth: persist the token
   * pair, re-check the API-owned rider role, then restore the active ride.
   * Callers map thrown errors with their own public copy.
   */
  const finishSignIn = async (tokens: {
    readonly access_token?: string;
    readonly refresh_token?: string;
  }): Promise<'ok' | 'missing' | 'not-rider'> => {
    if (!tokens.access_token || !tokens.refresh_token) return 'missing';
    await session.save({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
    });
    accountKeyRef.current = session.accountKey?.() ?? null;
    const profile = await riderApi.me();
    if (profile.user?.role && profile.user.role !== 'rider') {
      await session.clear();
      return 'not-rider';
    }
    setAuthScreen('login');
    setAuthError(undefined);
    setAuthNotice(undefined);
    setForgotSent(undefined);
    setResetToken('');
    setSocialError(undefined);
    // Same ordering as cold-start restore: finish the authoritative current-ride
    // snapshot before connecting the socket/signing in, so the socket-open
    // restore cannot supersede this ticket and leave an active ride on Home.
    await restoreCurrentRide();
    dispatch({ type: 'signedIn' });
    rideSocket.connect();
    void registerPushNotifications();
    return 'ok';
  };

  const handleLogin = async (email: string, password: string): Promise<void> => {
    setLoginBusy(true);
    setLoginError(undefined);
    try {
      const tokens = await riderApi.login(email, password);
      const outcome = await finishSignIn(tokens);
      if (outcome === 'missing') setLoginError('The server did not return a session.');
      if (outcome === 'not-rider') setLoginError(NOT_A_RIDER);
    } catch (cause) {
      setLoginError(loginFailureMessage(cause));
    } finally {
      setLoginBusy(false);
    }
  };

  const handleSocialLogin = async (provider: string, token: string): Promise<void> => {
    if (socialBusyRef.current) return;
    socialBusyRef.current = true;
    setSocialBusy(true);
    setSocialError(undefined);
    try {
      const tokens = await riderApi.socialLogin(provider, token);
      const outcome = await finishSignIn(tokens);
      if (outcome === 'missing') setSocialError('The server did not return a session.');
      if (outcome === 'not-rider') setSocialError(NOT_A_RIDER);
    } catch (cause) {
      // Verbatim API messages for 401/403/503 (invalid token, rider-only,
      // unverified email, disabled account, provider not configured).
      setSocialError(apiFailureMessage(cause));
    } finally {
      socialBusyRef.current = false;
      setSocialBusy(false);
    }
  };

  const handleRegister = async (
    email: string,
    phone: string,
    password: string,
  ): Promise<void> => {
    if (authBusy) return;
    setAuthBusy(true);
    setAuthError(undefined);
    try {
      await riderApi.register(email, phone, password);
      goToLogin('Account created. Sign in to continue.');
    } catch (cause) {
      setAuthError(apiFailureMessage(cause));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleForgotPassword = async (email: string): Promise<void> => {
    if (authBusy) return;
    setAuthBusy(true);
    setAuthError(undefined);
    setForgotSent(undefined);
    try {
      const response = await riderApi.forgotPassword(email);
      const token = resetTokenFromResponse(response);
      if (token) {
        setResetToken(token);
        setAuthScreen('reset');
        return;
      }
      setForgotSent(
        response.message ?? 'If the email exists, a reset link has been sent.',
      );
    } catch (cause) {
      setAuthError(apiFailureMessage(cause));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleResetPassword = async (
    token: string,
    newPassword: string,
  ): Promise<void> => {
    if (authBusy) return;
    setAuthBusy(true);
    setAuthError(undefined);
    try {
      await riderApi.resetPassword(token, newPassword);
      goToLogin('Password reset. Sign in with your new password.');
    } catch (cause) {
      setAuthError(apiFailureMessage(cause));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleRequest = async (snapshot: RequestConfirmationSnapshot): Promise<void> => {
    const current = lifecycleRef.current;
    if (
      requestBusy
      || requestBusyRef.current
      || current.ride !== null
      || current.stage !== 'home'
      || current.menuSection !== null
    ) {
      return;
    }
    const activeSnapshot = requestConfirmRef.current;
    if (activeSnapshot === undefined || activeSnapshot.fingerprint !== snapshot.fingerprint) {
      return;
    }
    if (!canOpenRequestConfirmation(requestConfirmationInput)) return;
    if (isRequestConfirmationStale(snapshot, requestConfirmationInput)) return;
    requestBusyRef.current = true;
    setRequestBusy(true);
    setCancelResult(undefined);
    clearDriverCancelledNotice();
    dispatch({ type: 'setRequestError', message: undefined });
    const authEpoch = authEpochRef.current;
    const confirmToken = requestConfirmTokenRef.current;
    const isCurrent = (): boolean =>
      authEpoch === authEpochRef.current
      && session.current() !== null
      && confirmToken === requestConfirmTokenRef.current;
    const createInput = requestConfirmationCreateInput(snapshot);
    const paymentBody = requestPaymentCreateBodyFromSubmit(
      createInput.paymentMethodType === 'cash'
        ? { paymentMethodType: 'cash' }
        : { paymentMethodId: createInput.paymentMethodId ?? '' },
    );
    if (paymentBody === undefined) {
      requestBusyRef.current = false;
      setRequestBusy(false);
      dispatch({ type: 'setRequestError', message: 'Payment method unavailable.' });
      return;
    }
    const requestInput: RideRequestInput = {
      pickup: createInput.pickup,
      dropoff: createInput.dropoff,
      stops: createInput.stops,
      ...(createInput.vehicleType !== undefined
        ? { vehicleType: createInput.vehicleType }
        : {}),
      ...('payment_method_type' in paymentBody
        ? { paymentMethodType: 'cash' as const }
        : { paymentMethodId: paymentBody.payment_method_id }),
    };
    try {
      const idempotencyKey = newIdempotencyKey();
      const outcome = await resolveRideCreation({
        create: () => riderApi.requestRide(requestInput, idempotencyKey),
        current: () => riderApi.currentRide(),
        isCurrent,
        messageForError: apiFailureMessage,
      });
      if (outcome.kind === 'stale') return;
      if (outcome.kind === 'ride') {
        const terminal = lastTerminalRideEventRef.current;
        if (terminal !== undefined && terminal.rideId === outcome.ride.id) {
          // The ride ended before the create response painted it (most often
          // no_driver_available on a fast terminal dispatch). Keep the
          // confirmation open with an explicit reason instead of dismissing
          // silently to Home; a late pending snapshot must not reopen it.
          dispatch({
            type: 'setRequestError',
            message: riderStatusCopy(terminal.status).primary,
          });
          return;
        }
        ratingSubmittedRef.current = false;
        closeRequestConfirmation();
        if (outcome.source === 'created') {
          dispatch({ type: 'rideCreated', ride: outcome.ride, stops: outcome.stops });
        } else {
          applyRideEndpoints(outcome.ride);
          dispatch({ type: 'rideRestored', ride: outcome.ride, stops: outcome.stops });
        }
        return;
      }
      dispatch({ type: 'setRequestError', message: outcome.error });
    } catch (cause) {
      if (!isCurrent()) return;
      dispatch({ type: 'setRequestError', message: apiFailureMessage(cause) });
    } finally {
      requestBusyRef.current = false;
      setRequestBusy(false);
    }
  };

  const handleSelectPlace = (place: PlaceResult): void => {
    clearDriverCancelledNotice();
    locationGeocodeRef.current += 1;
    setPlaceDetail(initialPlaceDetailState());
    setPlaceDetailTarget(undefined);
    const selected: ApiPoint = {
      lat: place.lat,
      lng: place.lng,
      label: place.address ?? place.name,
      ...(place.provider !== undefined ? { provider: place.provider } : {}),
      ...(place.placeId !== undefined ? { placeId: place.placeId } : {}),
    };
    if (searchMode === 'destination') {
      setDestinationError(undefined);
      dispatch({ type: 'setPendingDestination', destination: place });
      return;
    }
    const origin = searchOrigin;
    if (origin === 'editor-add-stop') {
      setSearchOrigin('home');
      setIntermediateStops((current) => addStop(current, selected));
      setSelectedTier(undefined);
      setSearchMode('dropoff');
      dispatch({ type: 'stage', stage: 'home' });
      setItineraryEditorOpen(dropoffRef.current !== null);
      return;
    }
    if (origin === 'editor-change-destination') {
      setSearchOrigin('home');
      dropoffRef.current = selected;
      setDropoff(selected);
      setSelectedTier(undefined);
      setSearchMode('dropoff');
      dispatch({ type: 'stage', stage: 'home' });
      setItineraryEditorOpen(true);
      return;
    }
    setSearchOrigin('home');
    if (searchMode === 'pickup') {
      locationRequestRef.current += 1;
      pickupRef.current = selected;
      setPickup(selected);
      setLocationStatus('ready');
      setLocationAddressStatus('ready');
      setLocationAddressError(undefined);
    } else if (searchMode === 'stop') {
      setIntermediateStops((current) => addStop(current, selected));
    } else {
      dropoffRef.current = selected;
      setDropoff(selected);
    }
    setSelectedTier(undefined);
    setSearchMode('dropoff');
    dispatch({ type: 'stage', stage: 'home' });
  };

  const handleClearDropoff = useCallback((): void => {
    clearDriverCancelledNoticeRef.current();
    dropoffRef.current = null;
    setDropoff(null);
    setSelectedTier(undefined);
    setItineraryEditorOpen(false);
    // Intermediate stops stay in the draft hidden until a new destination is picked.
  }, []);

  const handleSwapEndpoints = useCallback((): void => {
    if (pickup === null || dropoff === null) return;
    clearDriverCancelledNotice();
    locationGeocodeRef.current += 1;
    pickupRef.current = dropoff;
    dropoffRef.current = pickup;
    setPickup(dropoff);
    setDropoff(pickup);
    setSelectedTier(undefined);
    setLocationStatus('ready');
    setLocationAddressStatus('ready');
    setLocationAddressError(undefined);
  }, [pickup, dropoff, clearDriverCancelledNotice]);

  const handleRemoveStop = useCallback((index: number): void => {
    clearDriverCancelledNotice();
    setIntermediateStops((current) => removeStop(current, index));
    setSelectedTier(undefined);
  }, [clearDriverCancelledNotice]);

  const handleMoveStop = useCallback(
    (index: number, direction: StopMoveDirection): void => {
      clearDriverCancelledNotice();
      setIntermediateStops((current) => moveStop(current, index, direction));
      setSelectedTier(undefined);
    },
    [clearDriverCancelledNotice],
  );

  const openSearch = useCallback((mode: PlaceSearchMode, origin: SearchOrigin = 'home'): void => {
    setSearchMode(mode);
    setSearchOrigin(origin);
    setItineraryEditorOpen(false);
    setDestinationError(undefined);
    setPlaceQuery('');
    setPlaceResults([]);
    setPlaceDetail(initialPlaceDetailState());
    setPlaceDetailTarget(undefined);
    dispatch({ type: 'stage', stage: 'search' });
  }, [dispatch]);

  const closeItineraryEditor = useCallback((): void => {
    setItineraryEditorOpen(false);
  }, []);

  const openItineraryEditor = useCallback((): void => {
    if (dropoff === null || requestConfirm !== undefined || requestConfirmRef.current !== undefined) {
      return;
    }
    setItineraryEditorOpen(true);
  }, [dropoff, requestConfirm]);

  const handleEditorAddStop = useCallback((): void => {
    if (dropoffRef.current === null) return;
    if (intermediateStops.length >= RIDE_MAX_STOPS) return;
    openSearch('stop', 'editor-add-stop');
  }, [intermediateStops.length, openSearch]);

  const handleEditorChangeDestination = useCallback((): void => {
    if (dropoffRef.current === null) return;
    openSearch('dropoff', 'editor-change-destination');
  }, [openSearch]);

  const handleConfirmDestination = async (): Promise<void> => {
    const currentRide = lifecycleRef.current.ride;
    if (!pendingDestination || !currentRide?.id || requestBusy || destinationBusyRef.current) return;
    const rideId = currentRide.id;
    const next: ApiPoint = {
      lat: pendingDestination.lat,
      lng: pendingDestination.lng,
      label: pendingDestination.address ?? pendingDestination.name,
    };
    const authEpoch = authEpochRef.current;
    const requestId = destinationRequestRef.current + 1;
    destinationRequestRef.current = requestId;
    destinationBusyRef.current = true;
    setRequestBusy(true);
    setDestinationError(undefined);
    dispatch({ type: 'setRouteError', message: undefined });
    const isCurrentRide = (): boolean => {
      const current = lifecycleRef.current;
      const status = current.rideStatus ?? current.ride?.status;
      return authEpoch === authEpochRef.current
        && session.current() !== null
        && requestId === destinationRequestRef.current
        && current.ride?.id === rideId
        && current.terminalRideId !== rideId
        && !isTerminalRideStatus(status);
    };
    quote.clearError();
    resetTripRouteState();
    try {
      const outcome = await runDestinationChange({
        change: () => riderApi.changeDestination(
          rideId,
          next,
          rideExpectedVersion(currentRide),
        ),
        refresh: () => riderApi.getRide(rideId),
        isCurrent: isCurrentRide,
        isConflict: isDestinationConflict,
        failureFrom: toApiFailure,
      });
      if (outcome.kind === 'stale') return;
      if (outcome.kind === 'changed') {
        const confirmedRide = outcome.ride;
        const mergedStops = outcome.stops !== undefined
          ? mergeRiderStops(lifecycleRef.current.rideStops, outcome.stops)
          : lifecycleRef.current.rideStops;
        const confirmedDestination: ApiPoint | undefined =
          typeof confirmedRide.dropoff_lat === 'number'
          && typeof confirmedRide.dropoff_lng === 'number'
            ? {
                lat: confirmedRide.dropoff_lat,
                lng: confirmedRide.dropoff_lng,
                ...(confirmedRide.dropoff_address !== undefined
                  ? { label: confirmedRide.dropoff_address }
                  : {}),
              }
            : undefined;
        const destination = latestRiderDestination(confirmedDestination, next);
        if (isTerminalRideStatus(confirmedRide.status)) {
          // The ride ended while the destination request was in flight: apply
          // the authoritative terminal snapshot so the reducer moves to the
          // receipt/home instead of leaving an active-looking search screen.
          dispatch({
            type: 'rideSynced',
            ride: confirmedRide,
            ...(outcome.stops !== undefined ? { stops: outcome.stops } : {}),
          });
          dispatch({ type: 'setPendingDestination', destination: undefined });
          return;
        }
        dropoffRef.current = destination ?? next;
        setDropoff(dropoffRef.current);
        dispatch({
          type: 'rideSynced',
          ride: confirmedRide,
          ...(outcome.stops !== undefined ? { stops: outcome.stops } : {}),
        });
        dispatch({ type: 'setPendingDestination', destination: undefined });
        const from = pickupRef.current;
        if (!from || !destination) throw new Error('Missing ride endpoints');
        const routeOutcome = await runActiveTripRoute({
          rideId,
          from,
          destination,
          serverStops: mergedStops,
          stages: ['trip', 'search'],
          authEpoch,
          extraCurrent: isCurrentRide,
        });
        if (routeOutcome.kind === 'stale') return;
        if (routeOutcome.kind === 'error') throw routeOutcome.error;
        applyTripRouteSuccess(routeOutcome.result);
        dispatch({ type: 'setRideEta', eta: undefined });
        dispatch({ type: 'stage', stage: 'trip' });
        return;
      }
      if (outcome.kind === 'conflict') {
        if (outcome.ride === null) {
          setDestinationError(outcome.message);
          dispatch({ type: 'setRouteError', message: outcome.message });
          void restoreCurrentRide();
          return;
        }
        if (outcome.ride && outcome.ride.id === rideId) {
          const mergedStops = outcome.stops !== undefined
            ? mergeRiderStops(lifecycleRef.current.rideStops, outcome.stops)
            : lifecycleRef.current.rideStops;
          dispatch({
            type: 'rideSynced',
            ride: outcome.ride,
            ...(outcome.stops !== undefined ? { stops: outcome.stops } : {}),
          });
          if (
            outcome.ride.status === 'cancelled'
            || outcome.ride.status === 'no_driver_available'
            || outcome.ride.status === 'completed'
          ) {
            return;
          }
          const authoritative: ApiPoint | undefined =
            typeof outcome.ride.dropoff_lat === 'number'
            && typeof outcome.ride.dropoff_lng === 'number'
              ? {
                  lat: outcome.ride.dropoff_lat,
                  lng: outcome.ride.dropoff_lng,
                  ...(outcome.ride.dropoff_address !== undefined
                    ? { label: outcome.ride.dropoff_address }
                    : {}),
                }
              : undefined;
          if (authoritative) {
            dropoffRef.current = authoritative;
            setDropoff(authoritative);
            const from = pickupRef.current;
            if (from) {
              const routeOutcome = await runActiveTripRoute({
                rideId,
                from,
                destination: authoritative,
                serverStops: mergedStops,
                stages: ['trip', 'search'],
                authEpoch,
                extraCurrent: isCurrentRide,
              });
              if (routeOutcome.kind === 'stale') return;
              if (routeOutcome.kind === 'error') {
                console.error(
                  'Rider route refresh after destination conflict failed',
                  routeOutcome.error,
                );
                resetTripRouteState();
                dispatch({ type: 'setRideEta', eta: undefined });
                dispatch({
                  type: 'setRouteError',
                  message: apiFailureMessage(routeOutcome.error),
                });
              } else {
                applyTripRouteSuccess(routeOutcome.result);
                dispatch({ type: 'setRideEta', eta: undefined });
              }
            }
          } else {
            dispatch({ type: 'setRouteError', message: outcome.message });
          }
        } else {
          dispatch({ type: 'setRouteError', message: outcome.message });
        }
        setDestinationError(outcome.message);
        return;
      }
      if (!isCurrentRide()) return;
      console.error('Rider destination confirmation failed', outcome.message);
      resetTripRouteState();
      dispatch({ type: 'setRideEta', eta: undefined });
      dispatch({ type: 'setRouteError', message: outcome.message });
      dispatch({ type: 'stage', stage: 'trip' });
    } catch (cause) {
      if (!isCurrentRide()) return;
      console.error('Rider destination confirmation failed', cause);
      resetTripRouteState();
      dispatch({ type: 'setRideEta', eta: undefined });
      dispatch({ type: 'setRouteError', message: apiFailureMessage(cause) });
      dispatch({ type: 'stage', stage: 'trip' });
    } finally {
      if (requestId === destinationRequestRef.current) destinationBusyRef.current = false;
      setRequestBusy(false);
    }
  };

  const handleRetryRoute = async (): Promise<void> => {
    dispatch({ type: 'setRouteError', message: undefined });
    quote.clearError();
    if (stage === 'home') {
      quote.refresh();
      return;
    }

    const reset = riderRouteRetryReset();
    resetTripRouteState();
    dispatch({ type: 'setRideEta', eta: reset.rideEta });
    const current = lifecycleRef.current;
    const rideId = current.ride?.id;
    const authEpoch = authEpochRef.current;
    if (!rideId) return;
    const isStillCurrentRide = (): boolean => {
      const latest = lifecycleRef.current;
      const status = latest.rideStatus ?? latest.ride?.status;
      return authEpoch === authEpochRef.current
        && session.current() !== null
        && latest.ride?.id === rideId
        && latest.terminalRideId !== rideId
        && (latest.stage === 'matching' || latest.stage === 'trip')
        && !isTerminalRideStatus(status);
    };
    try {
      const destination = latestRiderDestination(dropoffRef.current ?? undefined, dropoff ?? undefined);
      const from = pickupRef.current;
      if (!from || !destination) throw new Error('Missing ride endpoints');
      const routeOutcome = await runActiveTripRoute({
        rideId,
        from,
        destination,
        serverStops: current.rideStops,
        stages: ['matching', 'trip'],
        authEpoch,
      });
      if (routeOutcome.kind === 'stale') return;
      if (routeOutcome.kind === 'error') throw routeOutcome.error;
      applyTripRouteSuccess(routeOutcome.result);
    } catch (cause) {
      if (!isStillCurrentRide()) return;
      console.error('Rider route retry failed', cause);
      const retryReset = riderRouteRetryReset();
      resetTripRouteState();
      dispatch({ type: 'setRideEta', eta: retryReset.rideEta });
      dispatch({ type: 'setRouteError', message: apiFailureMessage(cause) });
    }
  };

  const handleCancelRide = async (input: CancelRideConfirmInput): Promise<CancellationSubmitOutcome> => {
    const rideId = input.rideId;
    if (!rideId || cancelBusyRef.current) return { kind: 'stale' };
    cancelBusyRef.current = true;
    const authEpoch = authEpochRef.current;
    dispatch({ type: 'cancelStarted', rideId });
    const stateMatches = (): boolean => {
      const current = lifecycleRef.current;
      return (current.ride?.id ?? current.terminalRideId) === rideId;
    };
    const isCurrent = (): boolean =>
      authEpoch === authEpochRef.current
      && session.current() !== null
      && stateMatches();
    const reconcile = async (): Promise<CancellationReconcileResult> => {
      let current: Awaited<ReturnType<typeof riderApi.currentRide>> | undefined;
      let currentLoaded = false;
      try {
        current = await riderApi.currentRide();
        currentLoaded = true;
      } catch {
        current = undefined;
      }
      if (currentLoaded && current?.ride?.id === rideId) {
        return { ride: current.ride, stops: current.stops };
      }
      try {
        const detail = await riderApi.getRide(rideId);
        if (detail?.ride) return { ride: detail.ride, stops: detail.stops };
      } catch {
        // Fall through to the current-ride answer when detail lookup fails.
      }
      if (currentLoaded) {
        if (current?.ride) return { ride: current.ride, stops: current.stops };
        return { ride: null, stops: current?.stops };
      }
      throw new Error('Could not reconcile cancellation state');
    };
    try {
      const outcome = await submitCancellation({
        rideId,
        reasonCode: input.reasonCode,
        ...(input.note !== undefined ? { note: input.note } : {}),
        idempotencyKey: input.idempotencyKey,
        cancel: (id, body, key) => riderApi.cancelRide(id, body, key),
        reconcile,
        isCurrent,
        failureFrom: (cause) => toApiFailure(cause),
      });
      if (outcome.kind === 'stale') return outcome;
      if (outcome.kind === 'cancelled') {
        const priorNotice = lifecycleRef.current.driverCancelledNotice;
        setCancelResult(outcome.result);
        dispatch({ type: 'rideSynced', ride: outcome.ride });
        dispatch({ type: 'cancelSucceeded', rideId });
        if (priorNotice !== undefined) {
          const accountKey = session.accountKey?.() ?? null;
          if (accountKey) {
            void driverCancelledNoticeStore
              .dismiss(accountKey, priorNotice.rideId)
              .catch(() => undefined);
          }
        }
        return outcome;
      }
      dispatch({ type: 'cancelFailed', rideId, message: outcome.message });
      if (outcome.kind === 'conflict' || outcome.kind === 'ambiguous') {
        if (outcome.reconciled !== undefined) {
          const refreshedRide = outcome.reconciled.ride;
          if (refreshedRide && refreshedRide.status === 'cancelled') {
            setCancelResult(outcome.result ?? cancellationResultFromRide(refreshedRide));
          }
          if (refreshedRide) applyRideEndpoints(refreshedRide);
          dispatch({
            type: 'rideRestored',
            ride: refreshedRide,
            stops: outcome.reconciled.stops,
            cancelError: outcome.message,
          });
        }
      }
      return outcome;
    } finally {
      cancelBusyRef.current = false;
    }
  };

  const handleChangePaymentMethod = async (target: RidePaymentChangeTarget): Promise<void> => {
    const currentRide = lifecycleRef.current.ride;
    const rideId = currentRide?.id;
    if (!rideId || paymentBusyRef.current) return;
    const paymentBody = ridePaymentChangeBody(target, ridePaymentExpectedVersion(currentRide));
    if (paymentBody === undefined) return;
    paymentBusyRef.current = true;
    setPaymentRefreshError(undefined);
    const requestId = paymentRequestRef.current + 1;
    paymentRequestRef.current = requestId;
    const authEpoch = authEpochRef.current;
    dispatch({ type: 'paymentStarted', rideId, requestId });
    const isCurrent = (): boolean => {
      const current = lifecycleRef.current;
      const status = current.rideStatus ?? current.ride?.status;
      return authEpoch === authEpochRef.current
        && session.current() !== null
        && paymentRequestRef.current === requestId
        && current.ride?.id === rideId
        && current.terminalRideId !== rideId
        && status !== 'cancelled'
        && status !== 'no_driver_available';
    };
    try {
      const outcome = await runRidePaymentChange({
        change: () => riderApi.updateRidePaymentMethod(
          rideId,
          paymentBody,
          undefined,
          newIdempotencyKey(),
        ),
        refresh: () => riderApi.getRide(rideId),
        isCurrent,
        isConflict: isRidePaymentConflict,
        failureFrom: toApiFailure,
      });
      if (outcome.kind === 'stale') return;
      if (outcome.kind === 'changed') {
        dispatch({ type: 'paymentSucceeded', rideId, requestId, ride: outcome.ride });
        return;
      }
      if (outcome.kind === 'conflict') {
        const retryChange: RidePaymentChangeTarget = target;
        dispatch({
          type: 'paymentFailed',
          rideId,
          requestId,
          kind: 'change',
          message: outcome.message,
          retryChange,
        });
        if (outcome.ride && outcome.ride.id === rideId) {
          dispatch({
            type: 'rideSynced',
            ride: outcome.ride,
            ...(outcome.stops !== undefined ? { stops: outcome.stops } : {}),
            paymentConflict: { message: outcome.message, requestId, retryChange },
          });
          applyRideEndpoints(outcome.ride);
        }
        return;
      }
      dispatch({
        type: 'paymentFailed',
        rideId,
        requestId,
        kind: 'change',
        message: outcome.message,
      });
    } catch (cause) {
      if (!isCurrent()) return;
      const failure = toApiFailure(cause);
      dispatch({
        type: 'paymentFailed',
        rideId,
        requestId,
        kind: 'change',
        message: failure.message,
      });
    } finally {
      if (paymentRequestRef.current === requestId) paymentBusyRef.current = false;
    }
  };

  const handleRetryRidePayment = async (): Promise<void> => {
    const rideId = lifecycleRef.current.ride?.id;
    if (!rideId || paymentBusyRef.current) return;
    paymentBusyRef.current = true;
    setPaymentRefreshError(undefined);
    const requestId = paymentRequestRef.current + 1;
    paymentRequestRef.current = requestId;
    const authEpoch = authEpochRef.current;
    dispatch({ type: 'paymentStarted', rideId, requestId });
    try {
      const response = await riderApi.retryRidePayment(rideId, newIdempotencyKey());
      if (authEpoch !== authEpochRef.current || session.current() === null) return;
      if (!response.ride) {
        dispatch({
          type: 'paymentFailed',
          rideId,
          requestId,
          kind: 'retry',
          message: 'The server did not return the updated ride.',
        });
        return;
      }
      dispatch({ type: 'paymentSucceeded', rideId, requestId, ride: response.ride });
    } catch (cause) {
      if (authEpoch !== authEpochRef.current) return;
      const failure = toApiFailure(cause);
      const state = paymentRetryErrorState(failure);
      dispatch({
        type: 'paymentFailed',
        rideId,
        requestId,
        kind: 'retry',
        message: state.message,
        nonRetryable: state.nonRetryable,
      });
    } finally {
      if (paymentRequestRef.current === requestId) paymentBusyRef.current = false;
    }
  };

  const refreshRidePayment = useCallback(async (): Promise<void> => {
    const current = lifecycleRef.current;
    const rideId = current.ride?.id;
    if (!rideId || paymentRefreshInFlightRef.current) return;
    paymentRefreshInFlightRef.current = true;
    const requestId = paymentRefreshRequestRef.current + 1;
    paymentRefreshRequestRef.current = requestId;
    const authEpoch = authEpochRef.current;
    setPaymentRefreshing(true);
    setPaymentRefreshError(undefined);
    const isCurrent = (): boolean => {
      const latest = lifecycleRef.current;
      return authEpoch === authEpochRef.current
        && session.current() !== null
        && paymentRefreshRequestRef.current === requestId
        && latest.ride?.id === rideId
        && latest.stage !== 'login';
    };
    try {
      const rideResult = await riderApi.getRideResult(rideId);
      if (!isCurrent()) return;
      const refreshedRide = rideResult.data.ride;
      if (refreshedRide !== undefined && refreshedRide !== null) {
        dispatch({
          type: 'rideSynced',
          ride: refreshedRide,
          ...(rideResult.data.stops !== undefined ? { stops: rideResult.data.stops } : {}),
        });
      }
      if (lifecycleRef.current.stage === 'receipt') {
        const receiptResult = await riderApi.receiptResult(rideId);
        if (!isCurrent()) return;
        dispatch({ type: 'receiptLoaded', rideId, receipt: receiptResult.data });
      }
    } catch (cause) {
      if (!isCurrent()) return;
      setPaymentRefreshError(apiFailureMessage(cause));
    } finally {
      if (paymentRefreshRequestRef.current === requestId) {
        paymentRefreshInFlightRef.current = false;
        setPaymentRefreshing(false);
      }
    }
  }, [dispatch]);

  useEffect(() => {
    const subscription = AppState?.addEventListener?.('change', (next) => {
      if (next !== 'active') return;
      const current = lifecycleRef.current;
      if (current.stage === 'login' || current.ride === null) return;
      if (
        current.stage === 'receipt'
        || current.stage === 'trip'
        || current.stage === 'matching'
      ) {
        void refreshRidePayment();
      }
    });
    return () => {
      subscription?.remove?.();
    };
  }, [refreshRidePayment]);

  const submitCashReportIntent = useCallback(async (intent: CashReportIntent): Promise<void> => {
    const controller = getCashPaymentController();
    const generation = authEpochRef.current;
    const accountKey = intent.accountKey;
    const isCurrent = (): boolean =>
      authEpochRef.current === generation && activeAccountKey() === accountKey;
    const outcome = await submitCashPaymentReport({
      reportCashPayment: (rideId, idempotencyKey, expectedVersion) =>
        riderApi.reportRideCashPayment(rideId, idempotencyKey, expectedVersion),
      isCurrent,
    }, {
      rideId: intent.rideId,
      idempotencyKey: intent.idempotencyKey,
      ...(intent.expectedVersion !== undefined ? { expectedVersion: intent.expectedVersion } : {}),
    });
    if (outcome.kind === 'ignored' || !isCurrent()) return;
    if (outcome.kind === 'reported') {
      const current = lifecycleRef.current;
      if (current.ride?.id === outcome.ride.id) {
        dispatch({
          type: 'rideSynced',
          ride: outcome.ride,
          ...(outcome.stops !== undefined ? { stops: outcome.stops } : {}),
        });
      }
      controller.reportSucceeded(accountKey, intent.rideId);
      bumpCashPaymentSurface();
      return;
    }
    if (outcome.kind === 'conflict' || outcome.kind === 'unavailable') {
      if (outcome.kind === 'conflict') {
        controller.reconcileConflict(accountKey, intent.rideId);
      } else {
        controller.reconcileUnavailable(accountKey, intent.rideId);
      }
      bumpCashPaymentSurface();
      if (lifecycleRef.current.ride?.id === intent.rideId) {
        void refreshRidePayment();
      }
      return;
    }
    controller.reportFailed(accountKey, intent.rideId, {
      message: outcome.message,
      retryable: outcome.retryable,
    });
    bumpCashPaymentSurface();
  }, [
    bumpCashPaymentSurface,
    dispatch,
    getCashPaymentController,
    refreshRidePayment,
  ]);

  const confirmCashPaid = useCallback((): void => {
    const controller = getCashPaymentController();
    const window = controller.getActiveWindow();
    if (!window) return;
    const intent = controller.beginReport(window.accountKey, window.rideId);
    if (!intent) return;
    bumpCashPaymentSurface();
    void submitCashReportIntent(intent);
  }, [bumpCashPaymentSurface, getCashPaymentController, submitCashReportIntent]);

  const retryCashPaid = useCallback((): void => {
    const controller = getCashPaymentController();
    const window = controller.getActiveWindow();
    if (!window) return;
    const intent = controller.retryReport(window.accountKey, window.rideId);
    if (!intent) return;
    bumpCashPaymentSurface();
    void submitCashReportIntent(intent);
  }, [bumpCashPaymentSurface, getCashPaymentController, submitCashReportIntent]);

  const dismissCashConfirmation = useCallback((): void => {
    const controller = getCashPaymentController();
    const window = controller.getActiveWindow();
    if (!window) return;
    if (!controller.dismiss(window.accountKey, window.rideId)) return;
    bumpCashPaymentSurface();
  }, [bumpCashPaymentSurface, getCashPaymentController]);

  const retryCashConfirmTotal = useCallback((): void => {
    const controller = getCashPaymentController();
    const window = controller.getActiveWindow();
    if (!window || window.busy) return;
    cashPaymentTotalRequestRef.current += 1;
    controller.beginTotalLoad(window.accountKey, window.rideId);
    bumpCashPaymentSurface();
    setReceiptVersion((version) => version + 1);
  }, [bumpCashPaymentSurface, getCashPaymentController]);

  const openCashPaymentConfirmation = useCallback((): void => {
    const current = lifecycleRef.current;
    const rideSnapshot = current.ride;
    if (!rideSnapshot?.id || current.stage !== 'receipt') return;
    const status = current.rideStatus ?? rideSnapshot.status;
    if (!cashPaymentConfirmationEligibility(rideSnapshot, status).eligible) return;
    const accountKey = activeAccountKey();
    if (!accountKey) return;
    const controller = getCashPaymentController();
    const total = cashConfirmationReceiptTotalLabel(current.receipt);
    const expectedVersion = ridePaymentExpectedVersion(rideSnapshot);
    const opened = controller.openManual({
      accountKey,
      rideId: rideSnapshot.id,
      ...(total !== undefined ? { total } : {}),
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    });
    if (!opened) return;
    bumpCashPaymentSurface();
  }, [bumpCashPaymentSurface, getCashPaymentController]);

  // Authoritative ride/receipt re-evaluation: auto-prompt once per completed
  // ride per session, close/block on paid/reported, and ignore stale snapshots.
  useEffect(() => {
    if (stage !== 'receipt' || !ride?.id) return;
    const accountKey = activeAccountKey();
    if (!accountKey) return;
    const controller = getCashPaymentController();
    const status = rideStatus ?? ride.status;
    const eligibility = cashPaymentConfirmationEligibility(ride, status);
    if (!eligibility.eligible) {
      const changed = eligibility.reported
        ? controller.markReported(accountKey, ride.id)
        : eligibility.paid
          ? controller.markPaid(accountKey, ride.id)
          : controller.closeIneligible(accountKey, ride.id);
      if (changed) bumpCashPaymentSurface();
      return;
    }
    if (controller.getWindowFor(accountKey, ride.id)) return;
    const total = cashConfirmationReceiptTotalLabel(receipt);
    const expectedVersion = ridePaymentExpectedVersion(ride);
    if (controller.autoPrompt({
      accountKey,
      rideId: ride.id,
      eligible: true,
      ...(total !== undefined ? { total } : {}),
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    })) {
      bumpCashPaymentSurface();
    }
  }, [bumpCashPaymentSurface, getCashPaymentController, receipt, ride, rideStatus, stage]);

  // Resolve the prompt total from the already-loaded receipt without fabricating.
  useEffect(() => {
    if (stage !== 'receipt' || !ride?.id) return;
    const accountKey = activeAccountKey();
    if (!accountKey) return;
    const controller = getCashPaymentController();
    const window = controller.getWindowFor(accountKey, ride.id);
    if (!window || window.total.status !== 'loading') return;
    if (receipt?.receipt === undefined) {
      if (receiptError !== undefined) {
        if (controller.totalFailed(accountKey, ride.id, receiptError)) bumpCashPaymentSurface();
      }
      return;
    }
    const total = cashConfirmationReceiptTotalLabel(receipt);
    const changed = total === undefined
      ? controller.totalFailed(accountKey, ride.id, CASH_CONFIRM_TOTAL_UNAVAILABLE_MESSAGE)
      : controller.totalResolved(accountKey, ride.id, total);
    if (changed) bumpCashPaymentSurface();
  }, [bumpCashPaymentSurface, getCashPaymentController, receipt, receiptError, ride?.id, stage]);

  const cashPaymentAccountKey = activeAccountKey();
  const cashPaymentWindow = cashPaymentAccountKey
    ? getCashPaymentController().getActiveWindow()
    : undefined;
  const cashPaymentEligibility = cashPaymentConfirmationEligibility(ride, rideStatus ?? ride?.status);

  const ridePaymentProps: RidePaymentSectionProps = {
    ride,
    status: rideStatus ?? ride?.status,
    methods: paymentMethodList.methods,
    methodsLoading: paymentMethodList.loading,
    methodsError: paymentMethodList.error,
    onRetryMethods: paymentMethodList.reload,
    busy: paymentBusy,
    error: paymentError ?? paymentRefreshError,
    errorKind: paymentErrorKind,
    retryNonRetryable: paymentRetryNonRetryable,
    refreshing: paymentRefreshing,
    onRefresh: () => void refreshRidePayment(),
    onChangePaymentMethod: (target) => void handleChangePaymentMethod(target),
    onRetryPayment: () => void handleRetryRidePayment(),
    onRetryChangePaymentMethod: paymentRetryChange !== undefined
      ? () => void handleChangePaymentMethod(paymentRetryChange)
      : undefined,
  };

  const handleRate = (): void => {
    if (!ride?.id || ratingSubmittedRef.current) return;
    dispatch({ type: 'ratingToggled', rideId: ride.id });
  };

  const handleSubmitRating = async (score: number, comment?: string): Promise<boolean> => {
    const rideId = ride?.id;
    if (!rideId) return false;
    if (!canSubmitRating(score, ratingBusyRef.current, ratingSubmittedRef.current)) return false;
    ratingBusyRef.current = true;
    dispatch({ type: 'ratingStarted', rideId });
    try {
      await riderApi.rate(rideId, ratingRequestBody(score, comment));
      if (lifecycleRef.current.ride?.id === rideId) ratingSubmittedRef.current = true;
      dispatch({ type: 'ratingSucceeded', rideId, score });
      return true;
    } catch (cause) {
      dispatch({ type: 'ratingFailed', rideId, message: apiFailureMessage(cause) });
      return false;
    } finally {
      ratingBusyRef.current = false;
    }
  };

  const handlePromoSynced = useCallback(
    (updatedRide: ModelRide, stops?: readonly ModelRideStop[]): void => {
      dispatch({
        type: 'rideSynced',
        ride: updatedRide,
        ...(stops !== undefined ? { stops } : {}),
      });
    },
    [dispatch],
  );

  const handleCancelContinue = (): void => {
    setCancelResult(undefined);
    // Keep the previous pickup/dropoff and ordered stops so the rider can
    // request again quickly, but require a fresh vehicle-tier choice.
    setSelectedTier(undefined);
  };

  /**
   * Single request-draft reset shared by completed-receipt Done and sign-out.
   * Bumps every in-flight request generation so late location/geocode/search/
   * destination responses cannot restore the finished ride's draft fields.
   */
  const resetRequestDraft = useCallback((): void => {
    locationRequestRef.current += 1;
    locationGeocodeRef.current += 1;
    destinationRequestRef.current += 1;
    restoreRequestRef.current += 1;
    paymentRequestRef.current += 1;
    paymentRefreshRequestRef.current += 1;
    paymentRefreshInFlightRef.current = false;
    setPaymentRefreshing(false);
    setPaymentRefreshError(undefined);
    requestBusyRef.current = false;
    requestConfirmTokenRef.current += 1;
    requestConfirmRef.current = undefined;
    setRequestConfirm(undefined);
    destinationBusyRef.current = false;
    setRequestBusy(false);
    setSelectedTier(undefined);
    setRequestPaymentSelection(AUTO_REQUEST_PAYMENT_SELECTION);
    setCancelResult(undefined);
    setDestinationError(undefined);
    setSearchMode('dropoff');
    setSearchOrigin('home');
    setItineraryEditorOpen(false);
    setPlaceQuery('');
    setPlaceResults([]);
    setPlaceError(undefined);
    setPlaceLoading(false);
    setPlaceVersion(0);
    setPlaceDetail(initialPlaceDetailState());
    setPlaceDetailTarget(undefined);
    setPlaceDetailVersion(0);
    setLocationAddressStatus('idle');
    setLocationAddressError(undefined);
    pickupRef.current = null;
    setPickup(null);
    dropoffRef.current = null;
    setDropoff(null);
    tripRouteRequestRef.current += 1;
    setIntermediateStops([]);
    setRiderLocation(null);
    setLocationStatus('idle');
  }, []);

  const handleDone = (): void => {
    const current = lifecycleRef.current;
    const accountKey = activeAccountKey();
    if (current.stage === 'receipt' && current.ride?.id && accountKey) {
      getCashPaymentController().retireRide(accountKey, current.ride.id);
      bumpCashPaymentSurface();
    }
    ratingBusyRef.current = false;
    ratingSubmittedRef.current = false;
    paymentBusyRef.current = false;
    setReceiptVersion(0);
    resetRequestDraft();
    dispatch({ type: 'rideDone' });
  };

  const clearRiderAuthenticatedState = useCallback((notice?: string): void => {
    setPushState({ status: 'idle' });
    ratingBusyRef.current = false;
    ratingSubmittedRef.current = false;
    cancelBusyRef.current = false;
    noticeFetchRef.current += 1;
    noticeRecoveryRef.current += 1;
    resetCashPaymentSession();
    dispatch({ type: 'signOut' });
    resetRequestDraft();
    setAuthScreen('login');
    setAuthError(undefined);
    setAuthBusy(false);
    setAuthNotice(notice);
    setForgotSent(undefined);
    setResetToken('');
    setLoginError(undefined);
    setLoginBusy(false);
    setSocialError(undefined);
    setSocialBusy(false);
    socialBusyRef.current = false;
    setReceiptVersion(0);
  }, [dispatch, resetCashPaymentSession, resetRequestDraft]);

  /**
   * Session cleared by a failed token refresh, a persistent 401, or external
   * invalidation: stop authenticated work and return to the login screen
   * without calling server logout (the tokens are already unusable).
   */
  const handleSessionExpired = useCallback((): void => {
    if (signOutInProgressRef.current) return;
    if (sessionExpiryRef.current) return;
    if (session.current() !== null) return;
    if (lifecycleRef.current.stage === 'login') return;
    sessionExpiryRef.current = true;
    try {
      const noticeAccountKey = accountKeyRef.current;
      accountKeyRef.current = null;
      if (noticeAccountKey) {
        void driverCancelledNoticeStore
          .clearAccount(noticeAccountKey)
          .catch(() => undefined);
      }
      setMenuOpen(false);
      dispatch({ type: 'setMenuSection', section: null });
      authEpochRef.current += 1;
      restoreRequestRef.current += 1;
      paymentRequestRef.current += 1;
      destinationRequestRef.current += 1;
      paymentBusyRef.current = false;
      destinationBusyRef.current = false;
      requestBusyRef.current = false;
      rideSocket.stop();
      pushGenerationRef.current += 1;
      pushTokenRef.current = undefined;
      clearRiderAuthenticatedState(SESSION_EXPIRED_NOTICE);
    } finally {
      sessionExpiryRef.current = false;
    }
  }, [clearRiderAuthenticatedState, dispatch, driverCancelledNoticeStore]);

  useEffect(() => {
    if (!session.subscribe) return undefined;
    return session.subscribe(() => {
      if (session.current() === null) handleSessionExpired();
    });
  }, [handleSessionExpired]);

  const handleSignOut = async (): Promise<void> => {
    signOutInProgressRef.current = true;
    const noticeAccountKey = accountKeyRef.current ?? session.accountKey?.() ?? null;
    accountKeyRef.current = null;
    setMenuOpen(false);
    dispatch({ type: 'setMenuSection', section: null });
    authEpochRef.current += 1;
    restoreRequestRef.current += 1;
    paymentRequestRef.current += 1;
    destinationRequestRef.current += 1;
    paymentBusyRef.current = false;
    destinationBusyRef.current = false;
    requestBusyRef.current = false;
    rideSocket.stop();
    pushGenerationRef.current += 1;
    const registeredToken = pushTokenRef.current;
    pushTokenRef.current = undefined;
    const refreshToken = session.refreshToken();
    try {
      // Teardown calls must never refresh/rotate tokens mid-sign-out.
      await riderApi.withoutRefresh(async () => {
        if (registeredToken) {
          const unregistered = await unregisterPushDevice(riderApi, registeredToken);
          if (!unregistered) console.error('Rider push device unregister failed');
        }
        if (refreshToken) {
          try {
            await riderApi.logout(refreshToken);
          } catch (cause) {
            console.error('Rider sign-out failed', cause);
          }
        }
      });
    } finally {
      try {
        await session.clear();
      } catch (cause) {
        console.error('Rider session clear failed', cause);
      }
      if (noticeAccountKey) {
        try {
          await driverCancelledNoticeStore.clearAccount(noticeAccountKey);
        } catch (cause) {
          console.error('Rider driver-cancelled notice clear failed', cause);
        }
      }
      clearRiderAuthenticatedState(undefined);
      signOutInProgressRef.current = false;
    }
  };

  return (
    <SafeAreaView testID="rider-app-root" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      {stage === 'login' ? (
        authScreen === 'register' ? (
          <RegisterScreen
            onRegister={(email, phone, password) => void handleRegister(email, phone, password)}
            onLogin={() => goToLogin()}
            error={authError}
            busy={authBusy}
          />
        ) : authScreen === 'forgot' ? (
          <ForgotPasswordScreen
            onForgot={(email) => void handleForgotPassword(email)}
            onLogin={() => goToLogin()}
            error={authError}
            sentMessage={forgotSent}
            busy={authBusy}
          />
        ) : authScreen === 'reset' ? (
          <ResetPasswordScreen
            initialToken={resetToken}
            onReset={(token, newPassword) => void handleResetPassword(token, newPassword)}
            onLogin={() => goToLogin()}
            error={authError}
            busy={authBusy}
          />
        ) : (
          <LoginScreen
            onLogin={handleLogin}
            onRegister={() => openAuthScreen('register')}
            onForgotPassword={() => openAuthScreen('forgot')}
            error={loginError}
            notice={authNotice}
            onErrorDismiss={() => setLoginError(undefined)}
            busy={loginBusy || booting}
            appearancePreference={appearanceState.appearancePreference}
            onAppearanceChange={appearanceState.setAppearancePreference}
            socialProviders={SOCIAL_PROVIDERS}
            socialBusy={socialBusy}
            socialError={socialError}
            onSocial={(provider, token) => void handleSocialLogin(provider, token)}
            onSocialErrorDismiss={() => setSocialError(undefined)}
          />
        )
      ) : (
        <>
          <RiderTopBar
            open={menuOpen}
            stage={visibleStage}
            showEditorBack={itineraryEditorOpen && stage === 'home' && menuSection === null}
            onOpen={() => {
              setItineraryEditorOpen(false);
              setMenuOpen(true);
            }}
            onBack={() => {
              if (menuSection !== null) {
                dispatch({ type: 'setMenuSection', section: null });
                return;
              }
              if (stage === 'search') {
                if (
                  searchOrigin === 'editor-add-stop'
                  || searchOrigin === 'editor-change-destination'
                ) {
                  setSearchOrigin('home');
                  setSearchMode('dropoff');
                  setDestinationError(undefined);
                  dispatch({ type: 'stage', stage: 'home' });
                  setItineraryEditorOpen(dropoffRef.current !== null);
                  return;
                }
                if (searchMode === 'destination' || searchOrigin === 'trip-destination') {
                  setSearchOrigin('home');
                  dispatch({ type: 'stage', stage: 'trip' });
                  return;
                }
                setSearchOrigin('home');
                setSearchMode('dropoff');
                dispatch({ type: 'stage', stage: 'home' });
                return;
              }
              if (itineraryEditorOpen) {
                closeItineraryEditor();
                return;
              }
              setSearchMode('dropoff');
              dispatch({ type: 'stage', stage: 'home' });
            }}
          />
          <View style={{ flex: 1 }}>
            {menuSection === null ? (
              <>
            {stage === 'home' && ride === null ? (
              <HomeScreen
                pickup={pickup}
                dropoff={dropoff}
                stops={intermediateStops}
                snappedWaypoints={quote.snappedWaypoints}
                riderLocation={riderLocation}
                routeState={quote.routeState}
                totalDistanceM={quote.totalDistanceM}
                totalDurationS={quote.totalDurationS}
                estimates={quote.estimates}
                currency={quote.currency}
                etaSeconds={etaSeconds}
                selectedTier={selectedTier}
                loading={quote.loading}
                quoteError={displayedRouteError}
                requestError={requestError}
                requestBusy={requestBusy}
                nearbyDrivers={nearbyDrivers}
                notifications={pushState}
                locationStatus={locationStatus}
                locationAddressStatus={locationAddressStatus}
                locationAddressError={locationAddressError}
                onRetryLocationAddress={() => void retryLocationAddress()}
                onRetryNearbyDrivers={nearbyDrivers.retry}
                onUseCurrentLocation={() => void locateCurrentLocation()}
                onPickupPress={() => openSearch('pickup')}
                onDropoffPress={() => openSearch('dropoff')}
                onClearDropoff={handleClearDropoff}
                onSwap={handleSwapEndpoints}
                onAddStop={openItineraryEditor}
                onRemoveStop={handleRemoveStop}
                onSelectTier={setSelectedTier}
                onRetryQuote={handleRetryRoute}
                onReview={openRequestConfirmation}
                itineraryEditorOpen={itineraryEditorOpen}
                confirmation={requestConfirm ? (
                  <RequestConfirmOverlay
                    snapshot={requestConfirm}
                    stale={requestConfirmStale}
                    busy={requestBusy}
                    error={requestError}
                    onConfirm={() => void handleRequest(requestConfirm)}
                    onDismiss={handleDismissRequestConfirmation}
                    onRefresh={handleRefreshRequestConfirmation}
                  />
                ) : undefined}
                itineraryEditor={itineraryEditorOpen && dropoff !== null ? (
                  <ItineraryEditorSheet
                    pickup={pickup}
                    stops={intermediateStops}
                    destination={dropoff}
                    loading={quote.loading}
                    quoteError={displayedRouteError}
                    busy={requestBusy}
                    onClose={closeItineraryEditor}
                    onAddStop={handleEditorAddStop}
                    onChangeDestination={handleEditorChangeDestination}
                    onRemoveStop={handleRemoveStop}
                    onMoveStop={handleMoveStop}
                    onRetryQuote={handleRetryRoute}
                  />
                ) : undefined}
                cancelSuccess={cancelResult ? (
                  <CancelRideSuccess
                    result={cancelResult}
                    onDismiss={handleCancelContinue}
                  />
                ) : undefined}
                driverCancelledNotice={driverCancelledNotice && cancelResult === undefined ? (
                  <DriverCancelledNotice
                    notice={driverCancelledNotice}
                    onDismiss={clearDriverCancelledNotice}
                  />
                ) : undefined}
                paymentMethods={paymentMethodList.methods}
                paymentMethodsLoading={paymentMethodList.loading}
                paymentMethodsError={paymentMethodList.error}
                paymentSelection={requestPaymentSelection}
                onSelectPayment={setRequestPaymentSelection}
                onRetryPaymentMethods={paymentMethodList.reload}
                promo={promotionsEnabled && stage === 'home' && ride === null ? (
                  <PromotionsPanel
                    key="rider-promo-quote"
                    kind="quote"
                    context={quotePromoContext}
                    contextKey={quotePromoContextKey}
                  />
                ) : undefined}
              />
            ) : null}

            {stage === 'search' ? (
              <PlaceSearchScreen
                mode={searchMode}
                query={placeQuery}
                results={placeResults}
                error={placeError}
                loading={placeLoading}
                onQueryChange={handlePlaceQueryChange}
                onSelect={handleSelectPlace}
                onRetry={() => setPlaceVersion((version) => version + 1)}
                pickup={pickup}
                dropoff={dropoff}
                detailTarget={placeDetailTarget}
                detail={placeDetail}
                onOpenDetail={handleOpenPlaceDetail}
                onRetryDetail={handleRetryPlaceDetail}
                onCloseDetail={handleClosePlaceDetail}
                onConfirm={searchMode === 'destination' ? handleConfirmDestination : undefined}
                confirmLabel={requestBusy ? 'Saving…' : 'Confirm destination'}
                confirmError={searchMode === 'destination' ? destinationError : undefined}
                favoriteSavePoint={
                  searchMode === 'pickup'
                    ? pickup
                    : searchMode === 'dropoff' || searchMode === 'destination'
                      ? dropoff
                      : null
                }
                favoriteSaveLabel={placeSearchFavoriteSaveLabel(searchMode)}
              />
            ) : null}

            {stage === 'matching' && pickup && dropoff ? (
              <MatchingScreen
                pickup={pickup}
                dropoff={dropoff}
                routeState={quote.routeState}
                ride={ride}
                rideId={ride?.id}
                status={rideStatus}
                etaSeconds={etaSeconds}
                error={displayedRouteError}
                cancelBusy={cancelBusy}
                cancelError={cancelError}
                onConfirmCancel={handleCancelRide}
                onRefreshRide={() => void restoreCurrentRide()}
                onRetryRoute={handleRetryRoute}
                payment={ridePaymentProps}
                promo={promotionsEnabled && ride !== null ? (
                  <PromotionsPanel
                    key={`rider-promo-ride-${ride.id}`}
                    kind="ride"
                    ride={ride}
                    onRideSynced={handlePromoSynced}
                  />
                ) : undefined}
              />
            ) : null}

            {stage === 'trip' && pickup && dropoff ? (
              <TripScreen
                pickup={pickup}
                dropoff={dropoff}
                markerStops={[]}
                ride={ride}
                rideStops={rideStops}
                driver={driver}
                routeState={quote.routeState}
                rideId={ride?.id}
                status={rideStatus}
                etaSeconds={etaSeconds}
                error={displayedRouteError}
                cancelBusy={cancelBusy}
                cancelError={cancelError}
                onConfirmCancel={handleCancelRide}
                onRefreshRide={() => void restoreCurrentRide()}
                onChangeDestination={() => {
                  dispatch({ type: 'setPendingDestination', destination: undefined });
                  openSearch('destination', 'trip-destination');
                }}
                onRetryRoute={handleRetryRoute}
                payment={ridePaymentProps}
                promo={promotionsEnabled && ride !== null ? (
                  <PromotionsPanel
                    key={`rider-promo-ride-${ride.id}`}
                    kind="ride"
                    ride={ride}
                    onRideSynced={handlePromoSynced}
                  />
                ) : undefined}
              />
            ) : null}

            {stage === 'receipt' ? (
              <ReceiptScreen
                rideId={ride?.id}
                receipt={receipt}
                receiptError={receiptError}
                ratingOpen={ratingOpen}
                ratingBusy={ratingBusy}
                ratingError={ratingError}
                ratedScore={ratedScore}
                onRate={handleRate}
                onSubmitRating={handleSubmitRating}
                onDone={handleDone}
                onRetryReceipt={retryReceipt}
                onRefreshPayment={() => void refreshRidePayment()}
                paymentRefreshing={paymentRefreshing}
                payment={ridePaymentProps}
                onOpenCashPaymentConfirmation={openCashPaymentConfirmation}
                canOpenCashPaymentConfirmation={cashPaymentEligibility.manualAction}
              />
            ) : null}
              </>
            ) : (
              <>
                {menuSection === 'profile' ? <ProfileScreen /> : null}
                {menuSection === 'history' ? (
                  <HistoryScreen
                    onOpenPaymentMethods={() => dispatch({ type: 'setMenuSection', section: 'payments' })}
                  />
                ) : null}
                {menuSection === 'payments' ? <PaymentsScreen /> : null}
                {menuSection === 'safety' ? (
                  <SafetyScreen
                    rideId={ride?.id}
                    ridePickup={ride && typeof ride.pickup_lat === 'number' && typeof ride.pickup_lng === 'number'
                      ? { lat: ride.pickup_lat, lng: ride.pickup_lng }
                      : undefined}
                    pickup={pickup}
                    dropoff={dropoff}
                    ride={ride}
                    rideStops={rideStops}
                    driver={driver}
                    status={rideStatus ?? ride?.status}
                    etaSeconds={etaSeconds}
                    rideActive={stage === 'matching' || stage === 'trip'}
                  />
                ) : null}
                {menuSection === 'feedback' ? (
                  <FeedbackScreen currentRideId={ride?.id} />
                ) : null}
              </>
            )}
          </View>
          <RiderAppMenu
            open={menuOpen}
            stage={stage}
            section={menuSection}
            appearancePreference={appearanceState.appearancePreference}
            onClose={() => setMenuOpen(false)}
            onHome={() => {
              setMenuOpen(false);
              setItineraryEditorOpen(false);
              dispatch({ type: 'setMenuSection', section: null });
              if (stage !== 'matching' && stage !== 'trip') {
                dispatch({ type: 'stage', stage: 'home' });
              }
            }}
            onNavigate={openMenuSection}
            onAppearanceChange={appearanceState.setAppearancePreference}
            onSignOut={() => void handleSignOut()}
          />
          {cashPaymentWindow ? (
            <CashPaymentConfirmationWindow
              visible={cashPaymentWindow.open}
              total={cashPaymentWindow.total.status === 'ready'
                ? cashPaymentWindow.total.total
                : undefined}
              totalLoading={cashPaymentWindow.total.status === 'loading'}
              totalError={cashPaymentWindow.total.status === 'error'
                ? cashPaymentWindow.total.message
                : undefined}
              onRetryTotal={retryCashConfirmTotal}
              busy={cashPaymentWindow.busy}
              error={cashPaymentWindow.error}
              errorRetryable={cashPaymentWindow.errorRetryable}
              onConfirm={confirmCashPaid}
              onRetryConfirm={retryCashPaid}
              onDismiss={dismissCashConfirmation}
              confirmDisabled={cashPaymentWindow.locked}
              textScale={textScale}
            />
          ) : null}
        </>
      )}

      <StatusBar style={appearanceState.appearance === 'dark' ? 'light' : 'dark'} />
    </SafeAreaView>
  );
}

function RiderUiProvider({ children }: { children: ReactNode }) {
  const appearanceState = useAppearance();
  return (
    <TokenProvider mode="rider" appearance={appearanceState.appearance}>
      {children}
    </TokenProvider>
  );
}

export default function App() {
  const systemAppearance = useColorScheme() === 'dark' ? 'dark' : 'light';
  return (
    <ThemeProvider
      role="rider"
      systemAppearance={systemAppearance}
      storage={getDefaultStorage()}
      storageKey="ridehailing.rider.appearance"
    >
      <RiderUiProvider>
        <RiderApp />
      </RiderUiProvider>
    </ThemeProvider>
  );
}
