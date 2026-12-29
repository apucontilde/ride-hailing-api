import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StatusBar } from 'expo-status-bar';
import { AppState, Text, useColorScheme, View } from 'react-native';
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
import { resolveArrivalGeofenceCapability } from './src/core/features';
import {
  canMarkArrivedManually,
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
import { LocationPublishController } from './src/core/locationPublish';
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
  const [arrivalGeofenceEnabled, setArrivalGeofenceEnabled] = useState(false);
  const [messageEta, setMessageEta] = useState<number | undefined>(undefined);
  const [receipt, setReceipt] = useState<ReceiptSnapshot | null>(null);
  const [earnings, setEarnings] = useState<EarningsSnapshot | null>(null);
  const [paymentStatus, setPaymentStatus] = useState<RidePaymentSnapshot | null>(null);
  const [completionError, setCompletionError] = useState<string | undefined>(undefined);
  const [ratingError, setRatingError] = useState<string | undefined>(undefined);
  const [appError, setAppError] = useState<string | undefined>(undefined);
  const [offerAnnouncement, setOfferAnnouncement] = useState<string>('');
  const [backgroundPermissions, setBackgroundPermissions] = useState<BackgroundTrackingPermissions>(() =>
    unsupportedBackgroundPermissions('web'));
  const [backgroundActive, setBackgroundActive] = useState(false);
  const [backgroundError, setBackgroundError] = useState(false);

  const rideIdRef = useRef<string | undefined>(undefined);
  const offerIdRef = useRef<string | undefined>(undefined);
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
        const published = await publisher().publish(fix, { force: true, online: true });
        if (published) await backgroundLocation.noteForegroundPublish().catch(() => undefined);
        return published;
      })
      .catch(() => {
        // Permission can be denied; the loop stays usable without a fix.
      });
  }, [publisher]);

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

  /**
   * Re-read the authoritative active ride after a manual status error/race.
   * Generation and ride-id guards prevent stale responses from resurrecting an
   * exited or replaced ride, and an unreadable refresh never guesses a stage.
   */
  const convergeRideFromServer = useCallback(async (rideId: string, generation: number) => {
    const isCurrent = (): boolean =>
      isCurrentRideGeneration(lifecycleRef.current, generation)
      && rideIdRef.current === rideId
      && !isExitedRide(lifecycleRef.current, rideId);
    try {
      const parsed = parseRideResponse(await driverApi.getCurrentRide());
      if (!isCurrent()) return;
      if (!parsed) {
        restoredIdRef.current = undefined;
        rideIdRef.current = undefined;
        setRide(null);
        applyStage('none');
        return;
      }
      if (parsed.id !== rideId) return;
      setRide(parsed);
      applyStage(stageForStatus(parsed.status));
      if (parsed.status === 'completed') void loadCompletion(parsed.id);
    } catch {
      // Keep the current screen and error; never synthesize a stage.
    }
  }, [applyStage, loadCompletion]);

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

  const backgroundNotice = useMemo(() => backgroundNoticeFor({
    permissions: backgroundPermissions,
    online: online && authenticated,
    error: backgroundError,
  }), [backgroundPermissions, online, authenticated, backgroundError]);
  const actionableBackgroundNotice = isActionableBackgroundNotice(backgroundNotice)
    ? backgroundNotice
    : undefined;

  const syncBackgroundTracking = useCallback(async (requestPermissions: boolean): Promise<void> => {
    if (!authenticatedRef.current || !onlineRef.current) {
      await backgroundLocation.disarm().catch(() => undefined);
      return;
    }
    try {
      const result = await backgroundLocation.arm({
        requestPermissions,
        lastFix: publisher().lastFix(),
      });
      if (!authenticatedRef.current || !onlineRef.current) {
        await backgroundLocation.disarm().catch(() => undefined);
        return;
      }
      applyBackgroundResult(result, false);
    } catch {
      const permissions = await backgroundLocation.getPermissions().catch(() => undefined);
      if (!authenticatedRef.current || !onlineRef.current) return;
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
    const publish = (fix: PositionFix | undefined): void => {
      if (!fix) return;
      setDriver(fix);
      if (backgroundActiveRef.current) {
        // The Android foreground service task is the single network publisher
        // while armed; keep the local map/last-fix state in sync.
        publisher().record(fix);
        return;
      }
      void publisher().publish(fix, { online: true });
    };
    void (async () => {
      const granted = await ensureLocationPermission();
      if (cancelled) return;
      // Publish the going-online fix through the foreground controller first;
      // arming the native service resets its shared throttle clock so the two
      // loops cannot both emit inside the 5 s contract window.
      if (granted) publish(await currentPosition());
      if (cancelled) return;
      void syncBackgroundTracking(granted);
      if (!granted) return;
      stopWatch = await watchPosition(publish);
      if (cancelled) {
        stopWatch?.();
        stopWatch = undefined;
        return;
      }
      poll = globalThis.setInterval(() => {
        void currentPosition().then(publish).catch(() => undefined);
      }, LOCATION_POLL_MS);
    })();
    return () => {
      cancelled = true;
      if (stopWatch) stopWatch();
      if (poll !== undefined) globalThis.clearInterval(poll);
    };
  }, [authenticated, online, publisher, syncBackgroundTracking]);

  // Privacy invariant: the Android foreground service is armed only while the
  // authenticated driver is online and is stopped (and its pending fix state
  // cleared) on offline/sign-out.
  useEffect(() => {
    if (authenticated && online) return undefined;
    backgroundActiveRef.current = false;
    setBackgroundActive(false);
    setBackgroundError(false);
    void backgroundLocation.disarm().catch(() => undefined);
    return undefined;
  }, [authenticated, online]);

  // Resuming the app re-publishes the last known position immediately and
  // re-checks permissions granted from the settings deep-link without prompting.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active' || !authenticatedRef.current || !onlineRef.current) return;
      void (async () => {
        const persisted = await backgroundLocation.getLastFix().catch(() => undefined);
        const lastFix = persisted ?? publisher().lastFix();
        if (lastFix) {
          setDriver(lastFix);
          const published = await publisher().publish(lastFix, { force: true, online: true });
          if (published) await backgroundLocation.noteForegroundPublish().catch(() => undefined);
        } else {
          publishOnlineFix();
        }
        await syncBackgroundTracking(false);
      })();
    });
    return () => subscription.remove();
  }, [publishOnlineFix, publisher, syncBackgroundTracking]);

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
    } catch (cause) {
      setAppError(publicMessage(cause));
    } finally {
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

  const markArrived = async (): Promise<void> => {
    if (!ride || arrivalGeofenceEnabled) return;
    if (!canMarkArrivedManually(stageRef.current, arrivalGeofenceEnabled)) return;
    const rideId = ride.id;
    const generation = lifecycleRef.current.generation;
    const isCurrent = (): boolean =>
      isCurrentRideGeneration(lifecycleRef.current, generation)
      && rideIdRef.current === rideId
      && !isExitedRide(lifecycleRef.current, rideId);
    setBusy(true);
    setAppError(undefined);
    try {
      const response = await driverApi.setRideStatus(rideId, 'driver_arrived');
      if (!isCurrent()) return;
      const parsed = parseRideResponse(response);
      if (parsed && parsed.id === rideId && parsed.status !== 'unknown') {
        setRide(parsed);
        applyStage(stageForStatus(parsed.status));
        if (parsed.status === 'completed') void loadCompletion(parsed.id);
      } else {
        await convergeRideFromServer(rideId, generation);
      }
    } catch (cause) {
      if (!isCurrent()) return;
      setAppError(publicMessage(cause));
      await convergeRideFromServer(rideId, generation);
    } finally {
      setBusy(false);
    }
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
    publisher().reset();
    void backgroundLocation.disarm().catch(() => undefined);
    await session.clear();
    setAuthenticated(false);
    setMenuOpen(false);
    setSection('home');
    setOnline(false);
    setConnection('idle');
    backgroundActiveRef.current = false;
    setBackgroundActive(false);
    setBackgroundError(false);
    setBackgroundPermissions(unsupportedBackgroundPermissions('web'));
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
