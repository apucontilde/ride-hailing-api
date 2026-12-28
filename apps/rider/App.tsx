import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { StatusBar } from 'expo-status-bar';
import { useColorScheme, View } from 'react-native';
import {
  hasKnownEta,
  type HandlerRideReceiptResponse,
  type ModelRide,
} from '@ride-hailing/api-client';
import { getDefaultStorage, loginFailureMessage } from '@poc/core';
import { ThemeProvider, useAppearance } from '@poc/theme';
import { TokenProvider, useTheme } from '@poc/ui';
import ForgotPasswordScreen from './src/features/auth/ForgotPasswordScreen';
import LoginScreen from './src/features/auth/LoginScreen';
import RegisterScreen from './src/features/auth/RegisterScreen';
import ResetPasswordScreen from './src/features/auth/ResetPasswordScreen';
import { resetTokenFromResponse } from './src/features/auth/resetToken';
import HomeScreen from './src/features/home/HomeScreen';
import { useLiveQuote } from './src/features/home/useLiveQuote';
import HistoryScreen from './src/features/history/HistoryScreen';
import type { MapPoint } from './src/features/map/types';
import { routeStateFromApi } from './src/features/map/route';
import ProfileScreen from './src/features/profile/ProfileScreen';
import MatchingScreen from './src/features/ride/MatchingScreen';
import ReceiptScreen from './src/features/ride/ReceiptScreen';
import TripScreen from './src/features/ride/TripScreen';
import SafetyScreen from './src/features/safety/SafetyScreen';
import FeedbackScreen from './src/features/support/FeedbackScreen';
import { tierIdFor } from './src/features/ride/format';
import {
  addStop,
  removeStop,
  reorderStop,
  RIDE_MAX_STOPS,
} from './src/features/ride/itinerary';
import {
  geocodePlaceLabel,
  normalizeGeocodePlace,
  normalizePlaces,
  type PlaceResult,
} from './src/features/ride/places';
import {
  driverPointFromRideMessage,
  etaFromRideMessage,
  isRiderLocationLive,
  latestRiderDestination,
  pointsFromStops,
  riderCancelReset,
  riderRouteRetryReset,
  riderEtaForStage,
  stageForStatus,
  stageFromRide,
  type RiderMenuSection,
  type RiderStage,
} from './src/features/ride/state';
import { canSubmitRating } from './src/features/ride/rating';
import { useLocationPing } from './src/features/ride/useLocationPing';
import { useNearbyDrivers } from './src/features/home/useNearbyDrivers';
import { RiderAppMenu, RiderTopBar } from './src/features/menu/AppMenu';
import PlaceSearchScreen from './src/features/search/PlaceSearchScreen';
import type { PlaceSearchMode } from './src/features/search/copy';
import { apiFailureMessage, riderApi, type ApiPoint } from './src/services/api';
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

type AuthScreen = 'login' | 'register' | 'forgot' | 'reset';

function RiderApp() {
  const theme = useTheme();
  const appearanceState = useAppearance();
  const [stage, setStage] = useState<RiderStage>('login');
  const [booting, setBooting] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuSection, setMenuSection] = useState<RiderMenuSection | null>(null);
  const [authScreen, setAuthScreen] = useState<AuthScreen>('login');
  const [authError, setAuthError] = useState<string | undefined>(undefined);
  const [authBusy, setAuthBusy] = useState(false);
  const [authNotice, setAuthNotice] = useState<string | undefined>(undefined);
  const [forgotSent, setForgotSent] = useState<string | undefined>(undefined);
  const [resetToken, setResetToken] = useState('');
  const [loginError, setLoginError] = useState<string | undefined>(undefined);
  const [loginBusy, setLoginBusy] = useState(false);
  const [pushState, setPushState] = useState<PushRegistrationState>({ status: 'idle' });
  const pushTokenRef = useRef<string | undefined>(undefined);
  const pushGenerationRef = useRef(0);

  const [pickup, setPickup] = useState<ApiPoint | null>(null);
  const [dropoff, setDropoff] = useState<ApiPoint | null>(null);
  const pickupRef = useRef<ApiPoint | null>(null);
  const dropoffRef = useRef<ApiPoint | null>(null);
  const [intermediateStops, setIntermediateStops] = useState<readonly ApiPoint[]>([]);
  const [locationStatus, setLocationStatus] = useState<RiderLocationStatus>('idle');
  const locationRequestRef = useRef(0);
  const [selectedTier, setSelectedTier] = useState<string | undefined>(undefined);
  const [requestError, setRequestError] = useState<string | undefined>(undefined);
  const [requestBusy, setRequestBusy] = useState(false);
  const [tripRouteError, setRouteErrorForTrip] = useState<string | undefined>(undefined);

  const [ride, setRide] = useState<ModelRide | null>(null);
  const [rideStops, setRideStops] = useState<readonly MapPoint[]>([]);
  const [rideStatus, setRideStatus] = useState<string | undefined>(undefined);
  const [rideEta, setRideEta] = useState<number | undefined>(undefined);
  const [driver, setDriver] = useState<MapPoint | undefined>(undefined);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState<string | undefined>(undefined);
  const cancelBusyRef = useRef(false);
  const [receipt, setReceipt] = useState<HandlerRideReceiptResponse | undefined>(undefined);
  const [receiptError, setReceiptError] = useState<string | undefined>(undefined);
  const [ratingOpen, setRatingOpen] = useState(false);
  const [ratingBusy, setRatingBusy] = useState(false);
  const [ratingError, setRatingError] = useState<string | undefined>(undefined);
  const [ratedScore, setRatedScore] = useState<number | undefined>(undefined);
  const ratingBusyRef = useRef(false);
  const ratingSubmittedRef = useRef(false);

  const [searchMode, setSearchMode] = useState<PlaceSearchMode>('dropoff');
  const [placeQuery, setPlaceQuery] = useState('');
  const [placeResults, setPlaceResults] = useState<readonly PlaceResult[]>([]);
  const [placeError, setPlaceError] = useState<string | undefined>(undefined);
  const [placeLoading, setPlaceLoading] = useState(false);
  const [placeVersion, setPlaceVersion] = useState(0);
  const [pendingDestination, setPendingDestination] = useState<PlaceResult | undefined>(undefined);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = appearanceState.appearance;
    document.documentElement.style.colorScheme = appearanceState.appearance;
    document.documentElement.style.backgroundColor = theme.color.bg;
  }, [appearanceState.appearance, theme.color.bg]);

  const quote = useLiveQuote(pickup, dropoff, intermediateStops, stage === 'home' && !booting);
  const nearbyDrivers = useNearbyDrivers(pickup, stage === 'home' && !booting);
  const etaSeconds = riderEtaForStage(stage, quote.etaSeconds, rideEta);
  const displayedRouteError = stage === 'home' ? quote.error : tripRouteError;
  const visibleStage: RiderStage = menuSection ?? stage;

  const locateCurrentLocation = useCallback(async (): Promise<void> => {
    const requestId = locationRequestRef.current + 1;
    locationRequestRef.current = requestId;
    setLocationStatus('loading');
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
    let next: ApiPoint = { lat: fix.lat, lng: fix.lng };
    try {
      const response = await riderApi.geocode(fix.lat, fix.lng);
      if (requestId !== locationRequestRef.current) return;
      const place = normalizeGeocodePlace(response.place);
      const label = geocodePlaceLabel(place);
      if (label !== undefined) next = { ...next, label };
    } catch (cause) {
      // Best effort: keep the real fix, never replace it with a guessed address.
      console.error('Rider current-location reverse geocode failed', cause);
    }
    if (requestId !== locationRequestRef.current) return;
    pickupRef.current = next;
    setPickup(next);
    setSelectedTier(undefined);
    setLocationStatus('ready');
  }, []);

  useEffect(() => {
    if (stage !== 'home' || pickup !== null || session.current() === null) return;
    void locateCurrentLocation();
  }, [stage, pickup, locateCurrentLocation]);

  // A stage change (including a WS-driven offer/acceptance) never leaves a drawer open.
  useEffect(() => {
    setMenuOpen(false);
  }, [stage]);

  // History is read-only and must never hide an active ride stage.
  useEffect(() => {
    if (
      menuSection === 'history'
      && (stage === 'matching' || stage === 'trip' || stage === 'receipt')
    ) {
      setMenuSection(null);
    }
  }, [menuSection, stage]);

  const openMenuSection = useCallback((section: RiderMenuSection): void => {
    setMenuOpen(false);
    if (
      section === 'history'
      && (stage === 'matching' || stage === 'trip' || stage === 'receipt')
    ) {
      return;
    }
    setMenuSection(section);
  }, [stage]);

  const restoreCurrentRide = useCallback(async () => {
    try {
      const current = await riderApi.currentRide();
      const active = current.ride ?? null;
      if (!active) {
        setRide(null);
        setRideStops([]);
        setRideStatus(undefined);
        return;
      }
      setRide(active);
      setRideStops(pointsFromStops(current.stops));
      setRideStatus(active.status);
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
      // A missing ride is the normal signed-in state; never surface its 404.
      setStage(stageFromRide(active.status));
    } catch {
      // No active ride: stay on the current screen.
    }
  }, []);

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
      try {
        const profile = await riderApi.me();
        if (profile.user?.role && profile.user.role !== 'rider') {
          await session.clear();
          if (!cancelled) setLoginError(NOT_A_RIDER);
          return;
        }
        rideSocket.connect();
        await restoreCurrentRide();
        if (!cancelled) {
          setStage((current) => (current === 'login' ? 'home' : current));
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
  }, [restoreCurrentRide, registerPushNotifications]);

  const clearRideLocalState = useCallback((): void => {
    const reset = riderCancelReset();
    setRide(reset.ride);
    setRideStops(reset.rideStops);
    setRideStatus(reset.rideStatus);
    setRideEta(reset.rideEta);
    setDriver(reset.driver);
    setRouteErrorForTrip(reset.tripRouteError);
    setRequestError(reset.requestError);
    setPendingDestination(reset.pendingDestination);
    setCancelError(undefined);
  }, []);

  useEffect(() => {
    const offRide = rideSocket.on('ride.updated', (message) => {
      if (message.status) {
        setRideStatus(message.status);
        setStage((current) => stageForStatus(message.status, current));
        if (message.status === 'cancelled' || message.status === 'no_driver_available') {
          clearRideLocalState();
        }
      }
      const nextEta = etaFromRideMessage(message);
      if (nextEta !== undefined) setRideEta(nextEta);
      const nextDriver = driverPointFromRideMessage(message);
      if (nextDriver) setDriver(nextDriver);
    });
    const offDriver = rideSocket.on('driver.location', (message) => {
      if (typeof message.lat === 'number' && typeof message.lng === 'number') {
        setDriver({ lat: message.lat, lng: message.lng, heading: message.heading, label: 'Driver' });
      }
    });
    const offStatus = rideSocket.onStatus((status) => {
      // A reconnect re-reads the authoritative current ride. Subscriptions are
      // installed once and torn down here, so reconnect never duplicates them.
      if (status === 'open') void restoreCurrentRide();
    });
    return () => {
      offRide();
      offDriver();
      offStatus();
    };
  }, [restoreCurrentRide, clearRideLocalState]);

  useEffect(() => {
    if (stage !== 'receipt' || !ride?.id) return;
    let alive = true;
    setReceiptError(undefined);
    riderApi.receipt(ride.id)
      .then((body) => {
        if (alive) setReceipt(body);
      })
      .catch((cause: unknown) => {
        if (alive) setReceiptError(apiFailureMessage(cause));
      });
    return () => {
      alive = false;
    };
  }, [stage, ride?.id]);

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

  const pingLocation = useCallback((point: ApiPoint) => riderApi.ping(point), []);
  useLocationPing(isRiderLocationLive(stage) && session.current() !== null, pingLocation);

  const goToLogin = (notice?: string): void => {
    setAuthScreen('login');
    setAuthError(undefined);
    setAuthNotice(notice);
    setForgotSent(undefined);
    setResetToken('');
    setLoginError(undefined);
  };

  const openAuthScreen = (screen: 'register' | 'forgot'): void => {
    setAuthScreen(screen);
    setAuthError(undefined);
    setAuthNotice(undefined);
    setLoginError(undefined);
    if (screen === 'forgot') setForgotSent(undefined);
  };

  const handleLogin = async (email: string, password: string): Promise<void> => {
    setLoginBusy(true);
    setLoginError(undefined);
    try {
      const tokens = await riderApi.login(email, password);
      if (!tokens.access_token || !tokens.refresh_token) {
        setLoginError('The server did not return a session.');
        return;
      }
      await session.save({
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
      });
      const profile = await riderApi.me();
      if (profile.user?.role && profile.user.role !== 'rider') {
        await session.clear();
        setLoginError(NOT_A_RIDER);
        return;
      }
      setAuthScreen('login');
      setAuthError(undefined);
      setAuthNotice(undefined);
      setForgotSent(undefined);
      setResetToken('');
      rideSocket.connect();
      await restoreCurrentRide();
      setStage((current) => (current === 'login' ? 'home' : current));
      void registerPushNotifications();
    } catch (cause) {
      setLoginError(loginFailureMessage(cause));
    } finally {
      setLoginBusy(false);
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

  const handleRequest = async (): Promise<void> => {
    if (selectedTier === undefined || requestBusy || pickup === null || dropoff === null) return;
    setRequestBusy(true);
    setRequestError(undefined);
    const index = quote.estimates.findIndex(
      (estimate, estimateIndex) => tierIdFor(estimate.vehicle_type, estimateIndex) === selectedTier,
    );
    const chosen = index >= 0 ? quote.estimates[index] : undefined;
    try {
      const created = await riderApi.requestRide(
        {
          pickup,
          dropoff,
          stops: intermediateStops,
          vehicleType: chosen?.vehicle_type,
        },
        newIdempotencyKey(),
      );
      setRide(created.ride ?? null);
      setRideStops(pointsFromStops(created.stops));
      setRideStatus(created.ride?.status ?? 'pending');
      setRideEta(undefined);
      setDriver(undefined);
      setCancelError(undefined);
      setRatingOpen(false);
      setRatingError(undefined);
      setRatedScore(undefined);
      ratingSubmittedRef.current = false;
      setStage('matching');
    } catch (cause) {
      setRequestError(apiFailureMessage(cause));
    } finally {
      setRequestBusy(false);
    }
  };

  const handleSelectPlace = (place: PlaceResult): void => {
    const selected: ApiPoint = {
      lat: place.lat,
      lng: place.lng,
      label: place.address ?? place.name,
    };
    if (searchMode === 'destination') {
      setPendingDestination(place);
      return;
    }
    if (searchMode === 'pickup') {
      locationRequestRef.current += 1;
      pickupRef.current = selected;
      setPickup(selected);
      setLocationStatus('ready');
    } else if (searchMode === 'stop') {
      setIntermediateStops((current) => addStop(current, selected));
    } else {
      dropoffRef.current = selected;
      setDropoff(selected);
    }
    setSelectedTier(undefined);
    setSearchMode('dropoff');
    setStage('home');
  };

  const handleClearDropoff = useCallback((): void => {
    dropoffRef.current = null;
    setDropoff(null);
    setSelectedTier(undefined);
  }, []);

  const handleSwapEndpoints = useCallback((): void => {
    if (pickup === null || dropoff === null) return;
    pickupRef.current = dropoff;
    dropoffRef.current = pickup;
    setPickup(dropoff);
    setDropoff(pickup);
    setSelectedTier(undefined);
    setLocationStatus('ready');
  }, [pickup, dropoff]);

  const handleRemoveStop = useCallback((index: number): void => {
    setIntermediateStops((current) => removeStop(current, index));
    setSelectedTier(undefined);
  }, []);

  const handleReorderStop = useCallback((index: number): void => {
    setIntermediateStops((current) => reorderStop(current, index));
    setSelectedTier(undefined);
  }, []);

  const openSearch = useCallback((mode: PlaceSearchMode): void => {
    setSearchMode(mode);
    setPlaceQuery('');
    setPlaceResults([]);
    setStage('search');
  }, []);

  const handleAddStop = useCallback((): void => {
    if (intermediateStops.length >= RIDE_MAX_STOPS) return;
    openSearch('stop');
  }, [intermediateStops.length, openSearch]);

  const handleConfirmDestination = async (): Promise<void> => {
    if (!pendingDestination || !ride?.id || requestBusy) return;
    const next: ApiPoint = {
      lat: pendingDestination.lat,
      lng: pendingDestination.lng,
      label: pendingDestination.address ?? pendingDestination.name,
    };
    setRequestBusy(true);
    setRouteErrorForTrip(undefined);
    quote.clearError();
    try {
      await riderApi.changeDestination(ride.id, next);
      dropoffRef.current = next;
      setDropoff(next);
      const destination = latestRiderDestination(dropoffRef.current ?? undefined, next);
      const from = pickupRef.current;
      if (!from || !destination) throw new Error('Missing ride endpoints');
      const route = await riderApi.route(from, destination);
      quote.setRouteState(routeStateFromApi(route, false));
      quote.setEtaSeconds(hasKnownEta(route.total_duration_s) ? route.total_duration_s : undefined);
      setRideEta(undefined);
      setStage('trip');
    } catch (cause) {
      console.error('Rider destination confirmation failed', cause);
      const reset = riderRouteRetryReset();
      quote.setRouteState(reset.routeState);
      quote.setEtaSeconds(reset.etaSeconds);
      setRideEta(reset.rideEta);
      setRouteErrorForTrip(apiFailureMessage(cause));
      setStage('trip');
    } finally {
      setRequestBusy(false);
    }
  };

  const handleRetryRoute = async (): Promise<void> => {
    setRouteErrorForTrip(undefined);
    quote.clearError();
    if (stage === 'home') {
      quote.refresh();
      return;
    }

    const reset = riderRouteRetryReset();
    quote.setRouteState(reset.routeState);
    quote.setEtaSeconds(reset.etaSeconds);
    setRideEta(reset.rideEta);
    try {
      const destination = latestRiderDestination(dropoffRef.current ?? undefined, dropoff ?? undefined);
      const from = pickupRef.current;
      if (!from || !destination) throw new Error('Missing ride endpoints');
      const route = await riderApi.route(from, destination);
      quote.setRouteState(routeStateFromApi(route, false));
      quote.setEtaSeconds(hasKnownEta(route.total_duration_s) ? route.total_duration_s : undefined);
    } catch (cause) {
      console.error('Rider route retry failed', cause);
      const reset = riderRouteRetryReset();
      quote.setRouteState(reset.routeState);
      quote.setEtaSeconds(reset.etaSeconds);
      setRideEta(reset.rideEta);
      setRouteErrorForTrip(apiFailureMessage(cause));
    }
  };

  const handleCancelRide = async (): Promise<void> => {
    if (!ride?.id || cancelBusyRef.current) return;
    cancelBusyRef.current = true;
    setCancelBusy(true);
    setCancelError(undefined);
    try {
      await riderApi.cancelRide(ride.id);
      clearRideLocalState();
      setStage('home');
    } catch (cause) {
      setCancelError(apiFailureMessage(cause));
    } finally {
      cancelBusyRef.current = false;
      setCancelBusy(false);
    }
  };

  const handleRate = (): void => {
    if (!ride?.id || ratingSubmittedRef.current) return;
    setRatingError(undefined);
    setRatingOpen((open) => !open);
  };

  const handleSubmitRating = async (score: number, comment?: string): Promise<boolean> => {
    if (!ride?.id) return false;
    if (!canSubmitRating(score, ratingBusyRef.current, ratingSubmittedRef.current)) return false;
    ratingBusyRef.current = true;
    setRatingBusy(true);
    setRatingError(undefined);
    try {
      await riderApi.rate(ride.id, score, comment);
      ratingSubmittedRef.current = true;
      setRatedScore(score);
      return true;
    } catch (cause) {
      setRatingError(apiFailureMessage(cause));
      return false;
    } finally {
      ratingBusyRef.current = false;
      setRatingBusy(false);
    }
  };

  const handleDone = (): void => {
    setRide(null);
    setRideStops([]);
    setRideStatus(undefined);
    setRideEta(undefined);
    setDriver(undefined);
    setReceipt(undefined);
    setReceiptError(undefined);
    setRatingOpen(false);
    setRatingBusy(false);
    setRatingError(undefined);
    setRatedScore(undefined);
    ratingBusyRef.current = false;
    ratingSubmittedRef.current = false;
    setCancelError(undefined);
    setSelectedTier(undefined);
    setStage('home');
  };

  const handleSignOut = async (): Promise<void> => {
    setMenuOpen(false);
    setMenuSection(null);
    rideSocket.stop();
    pushGenerationRef.current += 1;
    const registeredToken = pushTokenRef.current;
    pushTokenRef.current = undefined;
    const refreshToken = session.refreshToken();
    try {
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
    } finally {
      try {
        await session.clear();
      } catch (cause) {
        console.error('Rider session clear failed', cause);
      }
      setPushState({ status: 'idle' });
      locationRequestRef.current += 1;
      setRide(null);
      setRideStops([]);
      setRideStatus(undefined);
      setRideEta(undefined);
      setDriver(undefined);
      setReceipt(undefined);
      setReceiptError(undefined);
      setRatingOpen(false);
      setRatingBusy(false);
      setRatingError(undefined);
      setRatedScore(undefined);
      ratingBusyRef.current = false;
      ratingSubmittedRef.current = false;
      setCancelBusy(false);
      setCancelError(undefined);
      cancelBusyRef.current = false;
      setSelectedTier(undefined);
      setAuthScreen('login');
      setAuthError(undefined);
      setAuthBusy(false);
      setAuthNotice(undefined);
      setForgotSent(undefined);
      setResetToken('');
      setLoginError(undefined);
      setLoginBusy(false);
      setRequestError(undefined);
      setRequestBusy(false);
      setRouteErrorForTrip(undefined);
      setSearchMode('dropoff');
      setPlaceQuery('');
      setPlaceResults([]);
      setPlaceError(undefined);
      setPlaceLoading(false);
      setPlaceVersion(0);
      setPendingDestination(undefined);
      pickupRef.current = null;
      setPickup(null);
      dropoffRef.current = null;
      setDropoff(null);
      setIntermediateStops([]);
      setLocationStatus('idle');
      setStage('login');
    }
  };

  return (
    <View testID="rider-app-root" style={{ flex: 1, backgroundColor: theme.color.bg }}>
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
          />
        )
      ) : (
        <>
          <RiderTopBar
            open={menuOpen}
            stage={visibleStage}
            onOpen={() => setMenuOpen(true)}
            onBack={() => {
              if (menuSection !== null) {
                setMenuSection(null);
                return;
              }
              if (searchMode === 'destination') {
                setStage('trip');
                return;
              }
              setSearchMode('dropoff');
              setStage('home');
            }}
          />
          <View style={{ flex: 1 }}>
            {menuSection === null ? (
              <>
            {stage === 'home' ? (
              <HomeScreen
                pickup={pickup}
                dropoff={dropoff}
                stops={intermediateStops}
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
                onRetryNearbyDrivers={nearbyDrivers.retry}
                onUseCurrentLocation={() => void locateCurrentLocation()}
                onPickupPress={() => openSearch('pickup')}
                onDropoffPress={() => openSearch('dropoff')}
                onClearDropoff={handleClearDropoff}
                onSwap={handleSwapEndpoints}
                onAddStop={handleAddStop}
                onRemoveStop={handleRemoveStop}
                onReorderStop={handleReorderStop}
                onSelectTier={setSelectedTier}
                onRetryQuote={handleRetryRoute}
                onRequest={handleRequest}
              />
            ) : null}

            {stage === 'search' ? (
              <PlaceSearchScreen
                mode={searchMode}
                query={placeQuery}
                results={placeResults}
                error={placeError}
                loading={placeLoading}
                onQueryChange={setPlaceQuery}
                onSelect={handleSelectPlace}
                onRetry={() => setPlaceVersion((version) => version + 1)}
                onConfirm={searchMode === 'destination' ? handleConfirmDestination : undefined}
                confirmLabel={requestBusy ? 'Saving…' : 'Confirm destination'}
              />
            ) : null}

            {stage === 'matching' && pickup && dropoff ? (
              <MatchingScreen
                pickup={pickup}
                dropoff={dropoff}
                routeState={quote.routeState}
                status={rideStatus}
                etaSeconds={etaSeconds}
                error={displayedRouteError}
                cancelBusy={cancelBusy}
                cancelError={cancelError}
                onCancel={() => void handleCancelRide()}
                onRetryRoute={handleRetryRoute}
              />
            ) : null}

            {stage === 'trip' && pickup && dropoff ? (
              <TripScreen
                pickup={pickup}
                dropoff={dropoff}
                stops={rideStops}
                driver={driver}
                routeState={quote.routeState}
                status={rideStatus}
                etaSeconds={etaSeconds}
                error={displayedRouteError}
                cancelBusy={cancelBusy}
                cancelError={cancelError}
                onCancel={() => void handleCancelRide()}
                onChangeDestination={() => {
                  setSearchMode('destination');
                  setPendingDestination(undefined);
                  setPlaceQuery('');
                  setPlaceResults([]);
                  setStage('search');
                }}
                onRetryRoute={handleRetryRoute}
              />
            ) : null}

            {stage === 'receipt' ? (
              <ReceiptScreen
                receipt={receipt}
                receiptError={receiptError}
                ratingOpen={ratingOpen}
                ratingBusy={ratingBusy}
                ratingError={ratingError}
                ratedScore={ratedScore}
                onRate={handleRate}
                onSubmitRating={handleSubmitRating}
                onDone={handleDone}
              />
            ) : null}
              </>
            ) : (
              <>
                {menuSection === 'profile' ? <ProfileScreen /> : null}
                {menuSection === 'history' ? <HistoryScreen /> : null}
                {menuSection === 'safety' ? (
                  <SafetyScreen
                    rideId={ride?.id}
                    ridePickup={ride && typeof ride.pickup_lat === 'number' && typeof ride.pickup_lng === 'number'
                      ? { lat: ride.pickup_lat, lng: ride.pickup_lng }
                      : undefined}
                    pickup={pickup}
                    dropoff={dropoff}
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
              setMenuSection(null);
              if (stage !== 'matching' && stage !== 'trip') setStage('home');
            }}
            onNavigate={openMenuSection}
            onAppearanceChange={appearanceState.setAppearancePreference}
            onSignOut={() => void handleSignOut()}
          />
        </>
      )}

      <StatusBar style={appearanceState.appearance === 'dark' ? 'light' : 'dark'} />
    </View>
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
