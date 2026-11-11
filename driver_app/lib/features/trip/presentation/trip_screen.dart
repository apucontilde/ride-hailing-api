import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:go_router/go_router.dart';
import 'package:ride_hailing_shared/ride_hailing_shared.dart';
import 'package:latlong2/latlong.dart';
import '../../../core/location/location_service.dart';
import '../../../core/map/driver_map_tile.dart';
import '../../../core/ride/ride_state_notifier.dart';
import '../../rides/data/rated_rides_provider.dart';
import '../../rides/presentation/rate_sheet.dart';
import '../navigation_launcher.dart';
import '../providers/trip_notifier.dart';

/// Trip journey screen (US-D7/D8/D9, US-11): one stage-driven primary button
/// over a flutter_map route, driver-initiated cancel, and a clean landing
/// screen for a completed or cancelled trip.
///
/// Route origin is the driver's own live GPS fix ([lastPositionProvider]); the
/// target is the immediate next waypoint (the pickup until the trip starts,
/// then the next stop/destination). A route that the backend cannot road-follow
/// (500, or an `is_estimate` straight line) is drawn as a dashed overlay
/// instead. The map marks only the next waypoint; the bottom drawer lists the
/// whole itinerary.
class TripScreen extends ConsumerStatefulWidget {
  const TripScreen({super.key});

  @override
  ConsumerState<TripScreen> createState() => _TripScreenState();
}

class _TripScreenState extends ConsumerState<TripScreen> {
  final MapController _mapController = MapController();
  String? _fittedKey;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _publishArrivalFix();
      _syncRoute();
    });
  }

  /// Arrival is server-owned: the proximity geofence advances
  /// `accepted -> driver_arrived` only when a fix reaches
  /// `PUT /geo/driver/location`. A driver who accepts an offer while already
  /// at (or within the arrive radius of) the pickup emits no new geolocator
  /// fix — the stream's 10 m `distanceFilter` suppresses stationary updates —
  /// so without this push the trip would wait for an arrival that can never
  /// fire. Re-publishing the cached fix is a no-op when offline or before the
  /// first fix; duplicates are harmless (the geofence is idempotent).
  void _publishArrivalFix() {
    final ride = ref.read(rideStateProvider).currentRide;
    if (ride == null || ride.status != 'accepted') return;
    ref.read(locationServiceProvider).publishLastPosition();
  }

  /// Requests the road route to the current next waypoint. Safe to call on
  /// every position update: the notifier's 200 m cache collapses repeats, and
  /// `fetchRoute` itself dedupes concurrent calls.
  void _syncRoute() {
    final trip = ref.read(tripNotifierProvider);
    final position = ref.read(lastPositionProvider);
    final ride = trip.currentRide;
    if (ride == null || position == null) return;
    final target =
        ref.read(tripNotifierProvider.notifier).nextWaypoint(trip.stage, ride);
    if (target == null) return;
    ref.read(tripNotifierProvider.notifier).fetchRoute(
          fromLat: position.lat,
          fromLng: position.lng,
          toLat: target.lat,
          toLng: target.lng,
          currentLat: position.lat,
          currentLng: position.lng,
        );
  }

  void _fitTo(List<LatLng> points, String key) {
    if (points.length < 2 || _fittedKey == key) return;
    _fittedKey = key;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _mapController.fitCamera(
        CameraFit.coordinates(
          coordinates: points,
          padding: const EdgeInsets.all(48),
          maxZoom: 16,
        ),
      );
    });
  }

  /// Ends the trip locally: drop the held ride (so `/home` no longer routes
  /// back here) and the cached route, then land on home.
  void _finishTrip() {
    ref.read(rideStateProvider.notifier).clearRide();
    ref.read(tripNotifierProvider.notifier).reset();
    if (mounted) context.go('/home');
  }

  /// Hands the current leg to an external maps app for turn-by-turn guidance.
  ///
  /// Honest about failure: the app has no in-app guidance to fall back on, so a
  /// launch that does not happen says so instead of silently doing nothing.
  Future<void> _openNavigation() async {
    final trip = ref.read(tripNotifierProvider);
    final ride = trip.currentRide;
    if (ride == null) return;
    final target =
        ref.read(tripNotifierProvider.notifier).nextWaypoint(trip.stage, ride);
    if (target == null) return;
    final uri = navigationUri(
      target.lat,
      target.lng,
      isAndroid: navigatesViaAndroidIntent,
    );
    try {
      final launched = await ref.read(navigationLauncherProvider)(uri);
      if (launched || !mounted) return;
      _showMessage('No maps app available on this device.');
    } catch (_) {
      if (mounted) _showMessage('Could not open a maps app on this device.');
    }
  }

  void _showMessage(String message) {
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(message)),
    );
  }

  Future<void> _confirmCancel() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        key: const Key('trip-cancel-dialog'),
        title: const Text('Cancel this trip?'),
        content: const Text(
          'The rider is notified and the trip goes back to dispatch. '
          'This cannot be undone.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Keep driving'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Cancel trip'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    HapticFeedback.mediumImpact();
    await ref.read(tripNotifierProvider.notifier).cancelTrip();
  }

  Future<void> _confirmComplete() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        key: const Key('trip-complete-dialog'),
        title: const Text('Complete trip?'),
        content: const Text('Completing ends the trip and pays out the fare.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Confirm'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    HapticFeedback.heavyImpact();
    await ref.read(tripNotifierProvider.notifier).advance();
  }

  @override
  Widget build(BuildContext context) {
    final trip = ref.watch(tripNotifierProvider);
    final position = ref.watch(lastPositionProvider);
    final ride = trip.currentRide;
    final stage = trip.stage;
    // Watched, not read: a rating submitted from the sheet has to retire this
    // prompt, and only a subscription rebuilds the screen. Tri-state, so the
    // prompt appears only once the server's list of already-rated rides is on
    // screen and does not list this ride — while the list loads (and after it
    // fails) the answer is `unknown` and the prompt stays hidden rather than
    // claiming the driver never rated this trip. `valueOrNull` keeps a resolved
    // answer across a refresh; an unresolved future is `unknown`.
    final ratingStatus =
        ref.watch(ratedRideStatusProvider(ride?.id ?? '')).valueOrNull ??
            RatingStatus.unknown;
    final ratedRides = ref.watch(ratedRidesProvider);
    final canRate = ride != null &&
        ride.id.isNotEmpty &&
        ratingStatus.canPrompt;

    // The ordered itinerary and the immediate next waypoint (map marker + route
    // target). Reading through the notifier keeps the proximity heuristic in one
    // place; the screen rebuilds on the state/position changes below.
    final notifier = ref.read(tripNotifierProvider.notifier);
    final waypoints = ride == null ? const <TripWaypoint>[] : notifier.waypointsFor(ride);
    final next = ride == null ? null : notifier.nextWaypoint(stage, ride);

    // Refetch on GPS moves (collapsed by the 200 m cache), when the target
    // flips from pickup to dropoff as the trip starts, and when a `ride.updated`
    // moves the destination or pickup (the stage alone does not change on a
    // destination-only patch).
    ref.listen<GeoPoint?>(lastPositionProvider, (previous, next) {
      if (previous != next) _syncRoute();
    });
    ref.listen<TripState>(tripNotifierProvider, (previous, next) {
      final prevRide = previous?.currentRide;
      final nextRide = next.currentRide;
      final stageChanged = previous?.stage != next.stage;
      final destinationChanged = prevRide?.dropoffLat != nextRide?.dropoffLat ||
          prevRide?.dropoffLng != nextRide?.dropoffLng ||
          prevRide?.pickupLat != nextRide?.pickupLat ||
          prevRide?.pickupLng != nextRide?.pickupLng;
      if (stageChanged || destinationChanged) _syncRoute();
    });
    // A websocket accept mounts this screen on an accepted *placeholder*
    // before the server commits it, so the post-frame push can race the
    // accept. The server's `ride.updated` confirmation triggers one more push,
    // guaranteeing the geofence sees a fix after the ride is really accepted.
    ref.listen<RideState>(rideStateProvider, (previous, next) {
      if (next.currentRide?.status == 'accepted') _publishArrivalFix();
    });

    return PopScope(
      // A finished trip must not be left half-cleared by a back gesture.
      canPop: !trip.isTerminal,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) _finishTrip();
      },
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Trip'),
          // The trip is reached by `push`, so Flutter would otherwise synthesize
          // an implicit `Icons.arrow_back` whenever `leading` is null. Only the
          // explicit slot may render a glyph.
          automaticallyImplyLeading: false,
          // A terminal trip must not offer a way to bypass `_finishTrip`, so the
          // back arrow is suppressed exactly while `PopScope` blocks the pop.
          leading: trip.isTerminal ? null : const AppBackButton(),
          // Safety is one tap away for the whole journey: mid-trip is exactly
          // when a driver needs it, and `/safety` used to be reachable only from
          // Settings — four taps and a section change away.
          actions: [
            IconButton(
              key: const Key('trip-safety-button'),
              tooltip: 'Safety',
              icon: const Icon(Icons.health_and_safety_outlined),
              onPressed: () => context.push('/safety'),
            ),
          ],
        ),
        body: Column(
          children: [
            Expanded(
              flex: 3,
              child: ride == null
                  // A trip screen without a ride is a dead end; the only way out
                  // used to be the back arrow, and the fare/rating surface below
                  // has nothing to show either.
                  ? AppEmptyState(
                      icon: Icons.local_taxi,
                      message: 'No active trip',
                      description:
                          'Ride offers appear on the home screen while you are '
                          'online.',
                      topSpacing: AppSpacing.xl,
                      action: AppButton(
                        key: const Key('trip-no-ride-home'),
                        label: 'Back to home',
                        onPressed: _finishTrip,
                      ),
                    )
                  : _MapView(
                      controller: _mapController,
                      next: next,
                      driverPosition: position,
                      route: trip.route,
                      onFit: _fitTo,
                    ),
            ),
            Expanded(
              flex: 2,
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: _StageControls(
                  stage: stage,
                  ride: ride,
                  route: trip.route,
                  waypoints: waypoints,
                  next: next,
                  cancelledBy: trip.cancelledBy,
                  routeError: trip.routeError,
                  canCancel: trip.canCancel,
                  onAdvance: () {
                    HapticFeedback.mediumImpact();
                    ref.read(tripNotifierProvider.notifier).advance();
                  },
                  onCancel: _confirmCancel,
                  onComplete: _confirmComplete,
                  onFinish: _finishTrip,
                  // Guidance is what a driver needs while moving; after arrival
                  // at the pickup there is nothing left to navigate to.
                  onNavigate: (stage == TripStage.enrouteToPickup ||
                          stage == TripStage.driving)
                      ? _openNavigation
                      : null,
                  onRate: canRate
                      ? () => showRateSheet(context, ref, rideId: ride.id)
                      : null,
                ),
              ),
            ),
            // The prompt above is hidden while the rated list is unknown, so a
            // failed load needs to be visible and recoverable here too —
            // otherwise the post-trip screen silently loses the rating step.
            if (ratedRides.hasError)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                child: AppErrorRow(
                  key: const Key('trip-ratings-retry'),
                  message: ratedRidesErrorMessage,
                  onRetry: () =>
                      ref.read(ratedRidesProvider.notifier).refresh(),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _MapView extends ConsumerWidget {
  final MapController controller;

  /// The immediate next waypoint the map should point at, or `null` when the
  /// trip is over. Only this waypoint (and the driver) is marked; the full
  /// itinerary lives in the bottom drawer.
  final TripWaypoint? next;
  final GeoPoint? driverPosition;
  final RouteCache? route;
  final void Function(List<LatLng> points, String key) onFit;

  const _MapView({
    required this.controller,
    required this.next,
    required this.driverPosition,
    required this.route,
    required this.onFit,
  });

  LatLng? get _nextPoint =>
      next == null ? null : LatLng(next!.lat, next!.lng);

  IconData get _nextIcon {
    if (next == null) return Icons.place;
    if (next!.isPickup) return Icons.location_pin;
    if (next!.isDestination) return Icons.flag;
    return Icons.circle;
  }

  Color get _nextColor {
    if (next == null) return AppColors.info;
    if (next!.isPickup) return AppColors.success;
    if (next!.isDestination) return AppColors.danger;
    return AppColors.info;
  }

  /// The road-following points, or an empty list when there is no usable
  /// route (so the straight-line fallback draws instead).
  List<LatLng> get _roadPoints => (route?.polyline ?? const [])
      .map((p) => LatLng(
            (p['lat'] as num?)?.toDouble() ?? 0,
            (p['lng'] as num?)?.toDouble() ?? 0,
          ))
      .toList();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final nextPoint = _nextPoint;
    final driverPoint = driverPosition == null
        ? null
        : LatLng(driverPosition!.lat, driverPosition!.lng);
    final road = _roadPoints;
    // The straight line is the honest fallback: the request failed, or the
    // backend answered with its own estimate. It follows the same
    // driver → next-waypoint leg the road route does.
    final useFallback = road.length < 2 || (route?.isEstimate ?? false);
    final straight = <LatLng>[?driverPoint, ?nextPoint];

    final polylines = <Polyline>[
      if (straight.length == 2)
        Polyline(
          points: straight,
          strokeWidth: 2,
          color: AppColors.routeEstimate,
          pattern: StrokePattern.dashed(segments: const [12, 8]),
        ),
      if (!useFallback)
        Polyline(
          points: road,
          strokeWidth: 5,
          color: AppColors.routeReady,
        ),
    ];

    final focus = <LatLng>[
      ?driverPoint,
      ?nextPoint,
    ];
    final initialCenter = driverPoint ?? const LatLng(9.9281, -84.0907);
    if (focus.length >= 2) {
      // Fitted once per leg — keyed to the waypoint, not to the route's
      // `fetchedAt`. The route refetches as the driver moves (the notifier's
      // 200 m cache), so folding `fetchedAt` into the key yanked the camera
      // back every couple of hundred metres: the map could never be read ahead,
      // and panning was pointless. A destination change still moves `next`, so
      // a rerouted `ride.updated` still re-fits.
      onFit(focus, '${next?.lat},${next?.lng}');
    }

    final tileConfig = ref.watch(driverMapTileConfigProvider);
    final tile = ref.watch(mapTileLayerProvider(tileConfig));
    return Stack(
      // Tight constraints, so the map fills the slot it always did instead of
      // shrink-wrapping under a loose Stack.
      fit: StackFit.expand,
      children: [
        FlutterMap(
          mapController: controller,
          options: MapOptions(
            initialCenter: initialCenter,
            initialZoom: 13,
          ),
          children: [
            ?tile,
            PolylineLayer(polylines: polylines),
            MarkerLayer(
              markers: [
                if (nextPoint != null)
                  Marker(
                    point: nextPoint,
                    child: Icon(_nextIcon, color: _nextColor),
                  ),
                if (driverPoint != null)
                  Marker(
                    point: driverPoint,
                    child: const Icon(Icons.navigation, color: AppColors.info),
                  ),
              ],
            ),
            MapTileAttribution(config: tileConfig),
          ],
        ),
        // The map no longer re-centres itself on every position update, so the
        // way back to the driver has to be a control. Same pattern as the rider
        // home's my-location button.
        Positioned(
          right: 16,
          bottom: 16,
          child: FloatingActionButton.small(
            key: const Key('trip-recenter-button'),
            heroTag: null,
            tooltip: 'Centre on me',
            backgroundColor: AppColors.surface,
            onPressed: driverPoint == null
                ? null
                : () => controller.move(driverPoint, 16),
            child: const Icon(Icons.my_location, color: AppColors.info),
          ),
        ),
      ],
    );
  }
}

class _StageControls extends StatelessWidget {
  final TripStage stage;
  final Ride? ride;
  final RouteCache? route;

  /// The full ordered itinerary (pickup, intermediate stops, destination).
  final List<TripWaypoint> waypoints;

  /// The immediate next waypoint, marked in the itinerary list.
  final TripWaypoint? next;

  final String? cancelledBy;
  final String? routeError;
  final bool canCancel;
  final VoidCallback onAdvance;
  final VoidCallback onCancel;
  final VoidCallback onComplete;
  final VoidCallback onFinish;

  /// Opens the rating sheet for the just-finished ride, or `null` when there is
  /// no ride to rate (or it has already been rated this session).
  final VoidCallback? onRate;

  /// Hands the current leg to an external maps app, or `null` on the stages
  /// where there is no leg left to drive to.
  final VoidCallback? onNavigate;

  const _StageControls({
    required this.stage,
    required this.ride,
    required this.route,
    required this.waypoints,
    required this.next,
    required this.cancelledBy,
    required this.routeError,
    required this.canCancel,
    required this.onAdvance,
    required this.onCancel,
    required this.onComplete,
    required this.onFinish,
    required this.onRate,
    required this.onNavigate,
  });

  @override
  Widget build(BuildContext context) {
    // The descriptive block always lives in a scroll view so a short or
    // landscape viewport can never overflow the panel; the action buttons stay
    // pinned to the bottom.
    if (stage == TripStage.cancelled) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    'Trip cancelled',
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.headlineSmall,
                  ),
                  const SizedBox(height: 8),
                  Text(
                    cancelledBy == null || cancelledBy!.isEmpty
                        ? 'The trip was cancelled.'
                        : 'Cancelled by ${cancelledBy == 'rider' ? 'the rider' : cancelledBy!}.',
                    textAlign: TextAlign.center,
                  ),
                ],
              ),
            ),
          ),
          AppButton(
            key: const Key('trip-done-button'),
            label: 'Back to home',
            onPressed: onFinish,
          ),
        ],
      );
    }

    if (stage == TripStage.post) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: SingleChildScrollView(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    'Trip completed',
                    textAlign: TextAlign.center,
                    style: Theme.of(context).textTheme.headlineSmall,
                  ),
                  const SizedBox(height: 12),
                  AppCard(
                    padding: const EdgeInsets.all(AppSpacing.md),
                    child: Column(
                      children: [
                        _fareRow(
                          context,
                          'Base fare',
                          ride?.baseFare,
                          currency: ride?.fareCurrency,
                        ),
                        _fareRow(
                          context,
                          'Distance',
                          ride?.distanceFare,
                          currency: ride?.fareCurrency,
                          note: (ride?.gradeUpliftPct ?? 0) != 0
                              ? 'climb +${(ride!.gradeUpliftPct! * 100).toStringAsFixed(1)}%'
                              : null,
                        ),
                        _fareRow(
                          context,
                          'Time',
                          ride?.timeFare,
                          currency: ride?.fareCurrency,
                        ),
                        if ((ride?.surgeMultiplier ?? 0) > 0)
                          _lineRow(
                            context,
                            'Conditions multiplier',
                            '×${ride!.surgeMultiplier!.toStringAsFixed(2)}',
                          ),
                        const Divider(height: 16),
                        _fareRow(
                          context,
                          'Total',
                          ride?.totalFare,
                          bold: true,
                          currency: ride?.fareCurrency,
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
          AppButton(
            key: const Key('trip-done-button'),
            label: 'Back to home',
            onPressed: onFinish,
          ),
          if (onRate != null) ...[
            const SizedBox(height: 8),
            // US-D10: rate the rider while the trip is still on screen — the
            // ride is cleared by "Back to home", so this is the only moment
            // the driver has the fare in front of them.
            AppButton(
              key: const Key('trip-rate-button'),
              label: 'Rate the rider',
              variant: AppButtonVariant.secondary,
              icon: Icons.star_outline,
              onPressed: onRate,
            ),
          ],
        ],
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(
                  switch (stage) {
                    TripStage.pre => 'Waiting for the trip to start',
                    TripStage.enrouteToPickup => 'Drive to the pickup',
                    TripStage.arrived => 'Arrived at the pickup',
                    TripStage.driving => 'Driving to the dropoff',
                    TripStage.post => 'Trip completed',
                    TripStage.cancelled => 'Trip cancelled',
                  },
                  style: Theme.of(context).textTheme.headlineSmall,
                ),
                const SizedBox(height: 4),
                _ItineraryList(waypoints: waypoints, next: next),
                if (route != null && route!.distance > 0) ...[
                  const SizedBox(height: 4),
                  Text(
                    _legSummary(route!),
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ],
                if (routeError != null && routeError!.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  AppErrorRow(message: routeError!),
                ],
              ],
            ),
          ),
        ),
        const SizedBox(height: 8),
        // One primary button per stage, matching the server's transition map.
        // `enrouteToPickup` deliberately has no button: arrival is server-owned
        // (the proximity geofence broadcasts `driver_arrived`), so the driver
        // never sends `driver_arrived` itself.
        switch (stage) {
          TripStage.enrouteToPickup => Text(
              'Waiting for arrival…',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          TripStage.arrived => AppButton(
              key: const Key('trip-primary-button'),
              label: 'Start trip',
              onPressed: onAdvance,
            ),
          TripStage.driving => AppButton(
              key: const Key('trip-primary-button'),
              label: 'Complete trip',
              onPressed: onComplete,
            ),
          // `pending` has no driver-side transition, and there is nothing to
          // drive at all without a ride.
          TripStage.pre => ride == null
              ? const SizedBox.shrink()
              : AppButton(
                  key: const Key('trip-primary-button'),
                  label: 'Accept the offer to start',
                  variant: AppButtonVariant.secondary,
                  onPressed: null,
                ),
          TripStage.post || TripStage.cancelled =>
            const SizedBox.shrink(),
        },
        // Turn-by-turn is the one thing this screen cannot do, so the leg is
        // handed to the platform's maps app rather than left to the polyline.
        if (onNavigate != null) ...[
          const SizedBox(height: 8),
          AppButton(
            key: const Key('trip-navigate-button'),
            label: 'Navigate',
            variant: AppButtonVariant.secondary,
            icon: Icons.navigation_outlined,
            onPressed: onNavigate,
          ),
        ],
        const SizedBox(height: 8),
        if (canCancel)
          AppButton(
            key: const Key('trip-cancel-button'),
            label: 'Cancel trip',
            variant: AppButtonVariant.secondary,
            onPressed: onCancel,
          )
        // Only `driving` reaches this branch with a ride: the backend's
        // transition map allows nothing out of `in_progress` but `completed`
        // (`internal/service/ride.go` `validTransitions`), so neither party can
        // cancel a started trip. The old copy claimed the rider still could.
        else if (ride != null && stage == TripStage.driving)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: Text(
              'Cancelling is not possible after the trip has started.',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
      ],
    );
  }

  Widget _fareRow(
    BuildContext context,
    String label,
    double? amount, {
    bool bold = false,
    String? currency,
    String? note,
  }) {
    return _lineRow(
      context,
      label,
      // A missing/null fare keeps the placeholder; the currency comes from the
      // API and is never invented.
      amount == null ? '—' : formatMoney(amount, currency: currency),
      bold: bold,
      note: note,
    );
  }

  Widget _lineRow(
    BuildContext context,
    String label,
    String value, {
    bool bold = false,
    String? note,
  }) {
    final style = bold
        ? Theme.of(context).textTheme.titleMedium
        : Theme.of(context).textTheme.bodyMedium;
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: style),
              if (note != null)
                Text(
                  note,
                  style: Theme.of(context).textTheme.bodySmall,
                ),
            ],
          ),
        ),
        Text(value, style: style),
      ],
    );
  }

  static String _legSummary(RouteCache route) {
    final km = (route.distance / 1000).toStringAsFixed(1);
    final minutes = (route.duration / 60).ceil();
    final prefix = route.isEstimate ? 'Estimated ' : '';
    return '$prefix$km km · about $minutes min';
  }
}

/// The bottom drawer's ordered itinerary: pickup, intermediate stops, then the
/// destination, with the immediate next waypoint marked. The map shows only
/// that next waypoint.
class _ItineraryList extends StatelessWidget {
  final List<TripWaypoint> waypoints;
  final TripWaypoint? next;

  const _ItineraryList({required this.waypoints, required this.next});

  @override
  Widget build(BuildContext context) {
    if (waypoints.isEmpty) {
      return Text('—', style: Theme.of(context).textTheme.bodyMedium);
    }
    return Column(
      key: const Key('trip-itinerary'),
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final waypoint in waypoints)
          _row(context, waypoint, next != null && waypoint == next),
      ],
    );
  }

  Widget _row(BuildContext context, TripWaypoint waypoint, bool isNext) {
    final icon = waypoint.isPickup
        ? Icons.location_pin
        : waypoint.isDestination
            ? Icons.flag
            : Icons.circle;
    final color = waypoint.isPickup
        ? AppColors.success
        : waypoint.isDestination
            ? AppColors.danger
            : AppColors.info;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 2),
      child: Row(
        children: [
          Icon(icon, size: 16, color: color),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              waypoint.address,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.bodyMedium,
            ),
          ),
          if (isNext) AppBadge(label: 'Next', color: AppColors.info),
        ],
      ),
    );
  }
}
