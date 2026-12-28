import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { StatusBar } from 'expo-status-bar';
import { Text, useColorScheme, View } from 'react-native';
import type {
  DriverLocationMessage,
  RideOfferMessage,
  RideUpdatedMessage,
} from '@ride-hailing/api-client';
import { getDefaultStorage, type ConnectionStatus } from '@poc/core';
import { ThemeProvider, useAppearance } from '@poc/theme';
import { TokenProvider, useTheme } from '@poc/ui';
import { driverApi, session } from './src/api/client';
import { rideSocket } from './src/api/socket';
import { publicMessage } from './src/core/errors';
import { asRecord, optionalNumber, parseRideResponse, type DriverStage, type OfferDetails, type PositionFix, type RideSnapshot } from './src/core/model';
import { offerFromMessage, secondsRemaining } from './src/core/offer';
import { stageAfterLocation, stageAfterRideUpdated, stageForStatus, type RideUpdatedLike } from './src/core/stage';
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
import { EarningsScreen } from './src/features/earnings/EarningsScreen';
import { HistoryScreen } from './src/features/history/HistoryScreen';
import { DriverAppMenu, DriverTopBar, type DriverSection } from './src/features/menu/AppMenu';
import { OnlineScreen } from './src/features/online/OnlineScreen';
import { OfferSheet } from './src/features/offer/OfferSheet';
import { ReceiptScreen } from './src/features/payment/ReceiptScreen';
import { ProfileScreen } from './src/features/profile/ProfileScreen';
import { FeedbackScreen } from './src/features/support/FeedbackScreen';
import { TripScreen } from './src/features/trip/TripScreen';
import { routeEndpointsForStage } from './src/features/trip/routeTargets';
import { useDriverRoute } from './src/features/trip/useDriverRoute';

const LOCATION_POLL_MS = 2_500;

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
  const [messageEta, setMessageEta] = useState<number | undefined>(undefined);
  const [receipt, setReceipt] = useState<ReceiptSnapshot | null>(null);
  const [earnings, setEarnings] = useState<EarningsSnapshot | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<RidePaymentSnapshot | null>(null);
  const [completionError, setCompletionError] = useState<string | undefined>(undefined);
  const [ratingError, setRatingError] = useState<string | undefined>(undefined);
  const [appError, setAppError] = useState<string | undefined>(undefined);
  const [offerAnnouncement, setOfferAnnouncement] = useState<string>('');

  const rideIdRef = useRef<string | undefined>(undefined);
  const offerIdRef = useRef<string | undefined>(undefined);
  const stageRef = useRef<DriverStage>('none');
  const restoredIdRef = useRef<string | undefined>(undefined);
  const lifecycleRef = useRef<RideLifecycle>(initialRideLifecycle());

  const routeEndpoints = routeEndpointsForStage(stage, driver, ride, offer);
  const routeInfo = useDriverRoute(routeEndpoints?.from, routeEndpoints?.to);
  const etaSeconds = messageEta ?? routeInfo.etaSeconds;
  const remaining = offer?.expiresAtMs === undefined
    ? undefined
    : secondsRemaining(offer.expiresAtMs, nowMs);

  const applyStage = useCallback((next: DriverStage) => {
    stageRef.current = next;
    setStage(next);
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
    setPaymentStatus(null);
    // Read-only payment status is additive: a slow or failed ride-detail read must
    // never delay or block fare/earnings/rating.
    void driverApi.getRideById(rideId)
      .then((response) => {
        if (isCurrent()) setPaymentStatus(paymentStatusFromRide(response));
      })
      .catch(() => {
        if (isCurrent()) setPaymentStatus(null);
      });
    try {
      const [receiptResponse, earningsResponse] = await Promise.all([
        driverApi.getReceipt(rideId),
        driverApi.getEarnings(),
      ]);
      if (!isCurrent()) return;
      setReceipt(receiptFrom(receiptResponse));
      setEarnings(earningsFrom(earningsResponse));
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
          applyStage('none');
        }
        return;
      }
      if (isExitedRide(lifecycleRef.current, parsed.id)) return;
      if (restoredIdRef.current === parsed.id && rideIdRef.current === parsed.id) return;
      restoredIdRef.current = parsed.id;
      rideIdRef.current = parsed.id;
      offerIdRef.current = undefined;
      setOffer(null);
      setRide(parsed);
      applyStage(stageForStatus(parsed.status));
      if (parsed.status === 'completed') void loadCompletion(parsed.id);
    } catch (cause) {
      if (!isCurrent()) return;
      setAppError(publicMessage(cause));
    }
  }, [applyStage, loadCompletion]);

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
      setMessageEta(details.etaSeconds);
      setNowMs(Date.now());
      // The server's offer frame carries the ride id; details come from the API.
      void driverApi.getRideById(rideId)
        .then((response) => {
          if (offerIdRef.current !== rideId) return;
          const parsed = parseRideResponse(response);
          if (!parsed) return;
          setOffer((current) => {
            if (!current || current.rideId !== rideId) return current;
            return {
              ...current,
              pickup: current.pickup ?? parsed.pickup,
              dropoff: current.dropoff ?? parsed.dropoff,
              pickupAddress: current.pickupAddress ?? parsed.pickupAddress,
              dropoffAddress: current.dropoffAddress ?? parsed.dropoffAddress,
              estimateMajor: current.estimateMajor ?? parsed.fareMajor,
              currency: current.currency ?? parsed.currency,
              etaSeconds: current.etaSeconds ?? parsed.etaSeconds,
            };
          });
        })
        .catch(() => {
          // The id-only offer remains renderable; no invented estimate/coordinates.
        });
    });

    const offUpdated = rideSocket.on('ride.updated', (message: RideUpdatedMessage) => {
      if (isIgnoredRideUpdated(lifecycleRef.current, rideIdRef.current, message as RideUpdatedLike)) return;
      if (message.ride_id) rideIdRef.current = message.ride_id;
      const eta = optionalNumber(asRecord(message)?.eta_seconds);
      if (eta !== undefined) setMessageEta(eta);
      applyStage(stageAfterRideUpdated(stageRef.current, message as RideUpdatedLike, rideIdRef.current));
      if (message.status === 'completed' && message.ride_id) void loadCompletion(message.ride_id);
    });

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
      offLocation();
      offStatus();
      rideSocket.stop();
    };
  }, [authenticated, applyStage, loadCompletion, restoreCurrentRide]);

  useEffect(() => {
    let alive = true;
    void session.ready
      .then(async (tokens) => {
        if (!alive) return;
        if (tokens) {
          try {
            const profile = await driverApi.getDriverMe();
            if (!alive) return;
            setOnline(profile.driver?.status === 'online');
            setAuthenticated(true);
          } catch {
            if (!alive) return;
            await session.clear();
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
  }, []);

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

  // Server geofence needs a live positions row even for a stationary driver.
  useEffect(() => {
    if (!online) return undefined;
    let cancelled = false;
    let stopWatch: (() => void) | undefined;
    let poll: ReturnType<typeof globalThis.setInterval> | undefined;
    const publish = (fix: PositionFix | undefined): void => {
      if (!fix) return;
      setDriver(fix);
      void driverApi.publishLocation(fix).catch(() => {
        // Best-effort telemetry: a dropped fix must not break the UI loop.
      });
    };
    void (async () => {
      const granted = await ensureLocationPermission();
      if (!granted || cancelled) return;
      publish(await currentPosition());
      stopWatch = await watchPosition(publish);
      poll = globalThis.setInterval(() => {
        void currentPosition().then(publish).catch(() => undefined);
      }, LOCATION_POLL_MS);
    })();
    return () => {
      cancelled = true;
      if (stopWatch) stopWatch();
      if (poll !== undefined) globalThis.clearInterval(poll);
    };
  }, [online]);

  const onAuthenticated = (): void => {
    setAuthenticated(true);
    void driverApi.getDriverMe()
      .then((profile) => setOnline(profile.driver?.status === 'online'))
      .catch((cause) => setAppError(publicMessage(cause)));
  };

  const toggleOnline = async (): Promise<void> => {
    setBusy(true);
    setAppError(undefined);
    try {
      const next = !online;
      await driverApi.setOnline(next ? 'online' : 'offline');
      setOnline(next);
      if (next) publishOnlineFix();
    } catch (cause) {
      setAppError(publicMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const publishOnlineFix = (): void => {
    void currentPosition()
      .then((fix) => {
        if (!fix) return;
        setDriver(fix);
        return driverApi.publishLocation(fix);
      })
      .catch(() => {
        // Permission can be denied; the loop stays usable without a fix.
      });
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
    const sentOverSocket = rideSocket.acceptRide(current.rideId);
    try {
      if (!sentOverSocket) await driverApi.acceptRide(current.rideId);
      lifecycleRef.current = beginRideLifecycle(lifecycleRef.current, current.rideId);
      offerIdRef.current = undefined;
      setOfferAnnouncement('Ride offer accepted.');
      setRatingError(undefined);
      setOffer(null);
      rideIdRef.current = current.rideId;
      restoredIdRef.current = current.rideId;
      setRide({
        id: current.rideId,
        status: 'accepted',
        pickup: current.pickup,
        dropoff: current.dropoff,
        pickupAddress: current.pickupAddress,
        dropoffAddress: current.dropoffAddress,
        currency: current.currency,
        fareMajor: current.estimateMajor,
        etaSeconds: current.etaSeconds,
        stops: [],
      });
      applyStage('enroute');
      void driverApi.getRideById(current.rideId)
        .then((response) => {
          const parsed = parseRideResponse(response);
          if (parsed && rideIdRef.current === current.rideId) setRide(parsed);
        })
        .catch(() => undefined);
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

  const startTrip = async (): Promise<void> => {
    if (!ride) return;
    setBusy(true);
    setAppError(undefined);
    try {
      await driverApi.setRideStatus(ride.id, 'in_progress');
      applyStage('in_progress');
    } catch (cause) {
      setAppError(publicMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const completeTrip = async (): Promise<void> => {
    if (!ride) return;
    setBusy(true);
    setAppError(undefined);
    try {
      await driverApi.setRideStatus(ride.id, 'completed');
      applyStage('completed');
      await loadCompletion(ride.id);
    } catch (cause) {
      setAppError(publicMessage(cause));
    } finally {
      setBusy(false);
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
    setOfferAnnouncement(reset.offerAnnouncement);
  }, [applyStage, ride]);

  const handleSignOut = async (): Promise<void> => {
    lifecycleRef.current = endDriverSessionLifecycle(lifecycleRef.current);
    setMenuOpen(false);
    rideSocket.stop();
    await session.clear();
    setAuthenticated(false);
    setMenuOpen(false);
    setSection('home');
    setOnline(false);
    setConnection('idle');
    applyStage('none');
    rideIdRef.current = undefined;
    offerIdRef.current = undefined;
    restoredIdRef.current = undefined;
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
    setAppError(undefined);
    setOfferAnnouncement('');
  };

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
                {stage === 'none' ? (
                  <OnlineScreen
                    online={online}
                    busy={busy}
                    connection={connection}
                    route={routeInfo.state}
                    routeError={routeInfo.error}
                    routeRetryable={routeInfo.retryable}
                    etaSeconds={undefined}
                    pickup={ride?.pickup ?? offer?.pickup}
                    dropoff={ride?.dropoff ?? offer?.dropoff}
                    driver={driver}
                    nearPickup={nearPickup}
                    offerActive={offer !== null}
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
                    busy={busy}
                    onStart={() => void startTrip()}
                    onComplete={() => void completeTrip()}
                    onLocationStatus={publishOnlineFix}
                    onRetryRoute={routeInfo.retry}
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
            {section === 'history' ? <HistoryScreen /> : null}
            {section === 'profile' ? <ProfileScreen /> : null}
            {section === 'feedback' ? <FeedbackScreen rideId={ride?.id} /> : null}
            {offer && stage === 'none' ? (
              <OfferSheet
                offer={offer}
                secondsRemaining={remaining}
                route={routeInfo.state}
                routeError={routeInfo.error}
                routeRetryable={routeInfo.retryable}
                routeEtaSeconds={routeInfo.etaSeconds}
                busy={busy}
                onAccept={() => void acceptOffer()}
                onPass={passOffer}
                onDismiss={dismissOffer}
                onRetryRoute={routeInfo.retry}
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
