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
import LoginScreen from './src/features/auth/LoginScreen';
import HomeScreen from './src/features/home/HomeScreen';
import { useLiveQuote } from './src/features/home/useLiveQuote';
import type { MapPoint } from './src/features/map/types';
import { routeStateFromApi } from './src/features/map/route';
import MatchingScreen from './src/features/ride/MatchingScreen';
import ReceiptScreen from './src/features/ride/ReceiptScreen';
import TripScreen from './src/features/ride/TripScreen';
import { tierIdFor } from './src/features/ride/format';
import { normalizePlaces, type PlaceResult } from './src/features/ride/places';
import {
  driverPointFromRideMessage,
  etaFromRideMessage,
  isRiderLocationLive,
  latestRiderDestination,
  pointsFromStops,
  riderRouteRetryReset,
  riderEtaForStage,
  stageForStatus,
  stageFromRide,
  type RiderStage,
} from './src/features/ride/state';
import { useLocationPing } from './src/features/ride/useLocationPing';
import { RiderAppMenu } from './src/features/menu/AppMenu';
import PlaceSearchScreen from './src/features/search/PlaceSearchScreen';
import { apiFailureMessage, riderApi, type ApiPoint } from './src/services/api';
import { newIdempotencyKey } from './src/services/idempotency';
import { session } from './src/services/session';
import { rideSocket } from './src/services/socket';

const DEFAULT_PICKUP: ApiPoint = { lat: 40.7128, lng: -74.006, label: 'Pickup' };
const DEFAULT_DROPOFF: ApiPoint = { lat: 40.758, lng: -73.9855, label: 'Destination' };
const NOT_A_RIDER = 'This account is not a rider.';

type SearchMode = 'pickup' | 'dropoff' | 'destination';

function RiderApp() {
  const theme = useTheme();
  const appearanceState = useAppearance();
  const [stage, setStage] = useState<RiderStage>('login');
  const [booting, setBooting] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [appearanceSettingsOpen, setAppearanceSettingsOpen] = useState(false);
  const [loginError, setLoginError] = useState<string | undefined>(undefined);
  const [loginBusy, setLoginBusy] = useState(false);

  const [pickup, setPickup] = useState<ApiPoint>(DEFAULT_PICKUP);
  const [dropoff, setDropoff] = useState<ApiPoint>(DEFAULT_DROPOFF);
  const pickupRef = useRef<ApiPoint>(DEFAULT_PICKUP);
  const dropoffRef = useRef<ApiPoint>(DEFAULT_DROPOFF);
  const [selectedTier, setSelectedTier] = useState<string | undefined>(undefined);
  const [requestError, setRequestError] = useState<string | undefined>(undefined);
  const [requestBusy, setRequestBusy] = useState(false);
  const [tripRouteError, setRouteErrorForTrip] = useState<string | undefined>(undefined);

  const [ride, setRide] = useState<ModelRide | null>(null);
  const [stops, setStops] = useState<readonly MapPoint[]>([]);
  const [rideStatus, setRideStatus] = useState<string | undefined>(undefined);
  const [rideEta, setRideEta] = useState<number | undefined>(undefined);
  const [driver, setDriver] = useState<MapPoint | undefined>(undefined);
  const [receipt, setReceipt] = useState<HandlerRideReceiptResponse | undefined>(undefined);
  const [receiptError, setReceiptError] = useState<string | undefined>(undefined);
  const [rated, setRated] = useState(false);

  const [searchMode, setSearchMode] = useState<SearchMode>('dropoff');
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

  const quote = useLiveQuote(pickup, dropoff, stage === 'home' && !booting);
  const etaSeconds = riderEtaForStage(stage, quote.etaSeconds, rideEta);
  const displayedRouteError = stage === 'home' ? quote.error : tripRouteError;

  // A stage change (including a WS-driven offer/acceptance) never leaves a drawer open.
  useEffect(() => {
    setMenuOpen(false);
  }, [stage]);

  const restoreCurrentRide = useCallback(async () => {
    try {
      const current = await riderApi.currentRide();
      const active = current.ride ?? null;
      if (!active) {
        setRide(null);
        setStops([]);
        setRideStatus(undefined);
        return;
      }
      setRide(active);
      setStops(pointsFromStops(current.stops));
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
        if (!cancelled) setStage((current) => (current === 'login' ? 'home' : current));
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
  }, [restoreCurrentRide]);

  useEffect(() => {
    const offRide = rideSocket.on('ride.updated', (message) => {
      if (message.status) {
        setRideStatus(message.status);
        setStage((current) => stageForStatus(message.status, current));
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
  }, [restoreCurrentRide]);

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
    if (stage !== 'search' || placeQuery.trim().length < 2) {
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
  }, [stage, placeQuery, placeVersion, pickup.lat, pickup.lng]);

  const pingLocation = useCallback((point: ApiPoint) => riderApi.ping(point), []);
  useLocationPing(isRiderLocationLive(stage) && session.current() !== null, pingLocation);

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
      rideSocket.connect();
      await restoreCurrentRide();
      setStage((current) => (current === 'login' ? 'home' : current));
    } catch (cause) {
      setLoginError(loginFailureMessage(cause));
    } finally {
      setLoginBusy(false);
    }
  };

  const handleRequest = async (): Promise<void> => {
    if (selectedTier === undefined || requestBusy) return;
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
          vehicleType: chosen?.vehicle_type,
        },
        newIdempotencyKey(),
      );
      setRide(created.ride ?? null);
      setStops(pointsFromStops(created.stops));
      setRideStatus(created.ride?.status ?? 'pending');
      setRideEta(undefined);
      setDriver(undefined);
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
      pickupRef.current = selected;
      setPickup(selected);
    } else {
      dropoffRef.current = selected;
      setDropoff(selected);
    }
    setSelectedTier(undefined);
    setStage('home');
  };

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
      const destination = latestRiderDestination(dropoffRef.current, next);
      const route = await riderApi.route(pickupRef.current, destination);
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
      const destination = latestRiderDestination(dropoffRef.current, dropoff);
      const route = await riderApi.route(pickupRef.current, destination);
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

  const handleRate = (): void => setRated(true);

  const handleDone = async (): Promise<void> => {
    if (ride?.id && rated) {
      try {
        await riderApi.rate(ride.id, 5);
      } catch (cause) {
        setReceiptError(apiFailureMessage(cause));
        return;
      }
    }
    setRide(null);
    setStops([]);
    setRideStatus(undefined);
    setRideEta(undefined);
    setDriver(undefined);
    setReceipt(undefined);
    setReceiptError(undefined);
    setRated(false);
    setSelectedTier(undefined);
    setStage('home');
  };

  const handleSignOut = async (): Promise<void> => {
    setMenuOpen(false);
    rideSocket.stop();
    await session.clear();
    setRide(null);
    setStops([]);
    setRideStatus(undefined);
    setRideEta(undefined);
    setDriver(undefined);
    setReceipt(undefined);
    setReceiptError(undefined);
    setRated(false);
    setSelectedTier(undefined);
    setAppearanceSettingsOpen(false);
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
    pickupRef.current = DEFAULT_PICKUP;
    setPickup(DEFAULT_PICKUP);
    dropoffRef.current = DEFAULT_DROPOFF;
    setDropoff(DEFAULT_DROPOFF);
    setStage('login');
  };

  return (
    <View testID="rider-app-root" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      {stage === 'login' ? (
        <LoginScreen
          onLogin={handleLogin}
          error={loginError}
          onErrorDismiss={() => setLoginError(undefined)}
          busy={loginBusy || booting}
          appearancePreference={appearanceState.appearancePreference}
          onAppearanceChange={appearanceState.setAppearancePreference}
        />
      ) : null}

      {stage === 'home' ? (
        <HomeScreen
          pickup={pickup}
          dropoff={dropoff}
          routeState={quote.routeState}
          estimates={quote.estimates}
          currency={quote.currency}
          etaSeconds={etaSeconds}
          selectedTier={selectedTier}
          loading={quote.loading}
          quoteError={displayedRouteError}
          requestError={requestError}
          requestBusy={requestBusy}
          appearancePreference={appearanceState.appearancePreference}
          appearanceSettingsOpen={appearanceSettingsOpen}
          onAppearanceChange={appearanceState.setAppearancePreference}
          onAppearanceSettingsPress={() => setAppearanceSettingsOpen((open) => !open)}
          onPickupPress={() => {
            setSearchMode('pickup');
            setPlaceQuery('');
            setPlaceResults([]);
            setStage('search');
          }}
          onDropoffPress={() => {
            setSearchMode('dropoff');
            setPlaceQuery('');
            setPlaceResults([]);
            setStage('search');
          }}
          onSelectTier={setSelectedTier}
          onRetryQuote={handleRetryRoute}
          onRequest={handleRequest}
        />
      ) : null}

      {stage === 'search' ? (
        <PlaceSearchScreen
          query={placeQuery}
          results={placeResults}
          error={placeError}
          loading={placeLoading}
          onQueryChange={setPlaceQuery}
          onSelect={handleSelectPlace}
          onBack={() => setStage(searchMode === 'destination' ? 'trip' : 'home')}
          onRetry={() => setPlaceVersion((version) => version + 1)}
          onConfirm={searchMode === 'destination' ? handleConfirmDestination : undefined}
          confirmLabel={requestBusy ? 'Saving…' : 'Confirm destination'}
        />
      ) : null}

      {stage === 'matching' ? (
        <MatchingScreen
          pickup={pickup}
          dropoff={dropoff}
          routeState={quote.routeState}
          status={rideStatus}
          etaSeconds={etaSeconds}
          error={displayedRouteError}
          onRetryRoute={handleRetryRoute}
        />
      ) : null}

      {stage === 'trip' ? (
        <TripScreen
          pickup={pickup}
          dropoff={dropoff}
          stops={stops}
          driver={driver}
          routeState={quote.routeState}
          status={rideStatus}
          etaSeconds={etaSeconds}
          error={displayedRouteError}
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
          rateError={receiptError}
          rated={rated}
          onRate={handleRate}
          onDone={handleDone}
        />
      ) : null}

      {stage !== 'login' ? (
        <RiderAppMenu
          open={menuOpen}
          stage={stage}
          appearancePreference={appearanceState.appearancePreference}
          onOpen={() => setMenuOpen(true)}
          onClose={() => setMenuOpen(false)}
          onHome={() => {
            setMenuOpen(false);
            if (stage !== 'matching' && stage !== 'trip') setStage('home');
          }}
          onAppearanceChange={appearanceState.setAppearancePreference}
          onSignOut={() => void handleSignOut()}
        />
      ) : null}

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
