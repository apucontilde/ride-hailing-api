import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:ride_hailing_shared/ride_hailing_shared.dart';
import 'package:rider_app/core/map/rider_map_tile.dart';
import '../data/home_provider.dart';
import '../data/home_route_preview.dart';
import '../data/location_ping_service.dart';
import '../data/location_service.dart';
import '../data/multi_leg_route_provider.dart';
import '../data/pickup_memory_provider.dart';
import '../data/trip_return.dart';
import '../model/place.dart';
import '../model/ride_estimate.dart';
import 'nearby_drivers_chip.dart';
import 'ride_estimate_options.dart';
import 'stop_list.dart';

/// Session-only memory of the Home booking panel's chosen size (a fraction of
/// the available height). It is deliberately not persisted: a cold start opens
/// the panel at its default size again.
final homePanelSizeProvider = StateProvider<double>((ref) => 0.25);

class HomeScreen extends ConsumerStatefulWidget {
  const HomeScreen({
    super.key,
    this.initialPickup,
    this.initialDestination,
    this.pickupMemory,
  });

  /// Seeds the pickup pin instead of resolving it from the platform location
  /// channel. Production leaves this `null`; the widget tests use it to reach
  /// the route preview without a live geolocator.
  final Place? initialPickup;

  /// Seeds the destination pin, so a test can land on the route preview
  /// without driving the `/location-search` flow.
  final Place? initialDestination;

  /// Seeds the pickup-return intent instead of consuming the global
  /// [pickupMemoryProvider]. Production leaves this `null`; the widget tests use
  /// it to drive a restore/reload without a live geolocator.
  final PickupMemory? pickupMemory;

  @override
  ConsumerState<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends ConsumerState<HomeScreen>
    with WidgetsBindingObserver {
  /// Fallback map/search-bias center when neither a pickup nor a device fix
  /// exists. It biases the place search only — it is never written into
  /// `_pickupLocation` or sent to the API.
  static const LatLng _defaultMapCenter = LatLng(9.9281, -84.0907);

  final MapController _mapController = MapController();
  LatLng? _currentPosition;
  Place? _pickupLocation;
  Place? _destination;

  /// The last resolved device-location state, driving the persistent notice.
  LocationAvailability? _locationStatus;

  /// Ordered intermediate stops. Order in this list **is** the itinerary; the
  /// final destination stays [_destination] (the API appends `dropoff_*` last).
  final List<Place> _stops = [];
  LocationPingService? _pingService;

  /// Drives the booking panel's snap and the map/FAB relayout.
  final DraggableScrollableController _sheetController =
      DraggableScrollableController();

  /// The size the panel opens at, restored from [homePanelSizeProvider].
  late double _initialSize;

  /// The full height the Home body is laid out in, captured each frame. The
  /// panel fractions and the map's layout box are relative to it.
  double _availableHeight = 0;

  /// The content-driven max snap point, measured from the booking form. `0` is
  /// the explicit "not measured yet" sentinel: until the first measure lands,
  /// the panel must not open at the remembered size (that would flash a large
  /// empty drawer), so the max is pinned to the handle minimum instead.
  double _sheetMax = 0;

  /// Identifies the booking-form content so [_scheduleSheetMaxMeasure] can read
  /// its intrinsic height.
  final GlobalKey _sheetContentKey = GlobalKey();

  /// Identifies the itinerary island. It is an overlay, so its height can only
  /// be read after layout and then feeds [_fitItinerary]'s top padding.
  final GlobalKey _islandKey = GlobalKey();

  /// The island's last measured height; 0 until the first post-frame measure.
  double _islandHeight = 0;

  /// An itinerary change has moved the island's content since the last measure,
  /// so [_islandHeight] is stale and the FAB must yield for this frame instead
  /// of being placed from the previous (shorter) height. Set on every mutation
  /// path and cleared only by the measure callback that refreshes the height.
  bool _islandDirty = false;

  /// The chosen price tier. Null until the first quote resolves; the quote
  /// listener keeps it valid (and defaults it to the first tier).
  String? _selectedVehicleType;

  /// The last good quote, so a refetch (stop edit, pickup change) keeps the
  /// previous prices on screen instead of blanking the drawer.
  List<RideEstimate>? _lastEstimates;

  /// The destination presence seen last build, so the one-shot auto-expand
  /// fires on the null→non-null transition and never on a stop edit.
  bool _hadDestination = false;

  /// Set by a destination pick and consumed once the price cards have rendered
  /// (the loading stub would measure far too short to grow into).
  bool _autoExpandPending = false;

  /// The rider has taken manual control of the panel — a list-scroll drag (the
  /// only resize gesture this layout has) or the handle's min↔opening toggle.
  /// No automatic move may override it until the next destination pick.
  bool _manualResizeSincePick = false;

  /// Whether the panel still follows the measured content height. Armed at
  /// mount, so the first frame can start at the handle and the panel then grows
  /// to `min(contentFit, 0.55)` on *every* content growth — not once: the async
  /// nearby-drivers chip and the first quote both land after the first measure.
  /// A manual resize or the destination pick-expand disarms it, so no later
  /// itinerary edit can move the drawer.
  bool _panelFollowsContent = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _pickupLocation = widget.initialPickup;
    _destination = widget.initialDestination;
    // A seeded destination is the starting state, not a pick: the one-shot
    // auto-expand belongs to the rider's own destination choice.
    _hadDestination = _destination != null;
    _pingService = ref.read(locationPingServiceProvider);
    _pingService!.start();
    _initialSize = ref.read(homePanelSizeProvider);
    _sheetController.addListener(_onSheetChanged);

    // The pickup memory outlives this screen, so read the pending return intent
    // here and restore only the pickup (never destination/stops). Provider
    // state cannot be mutated during `initState`, so the consume/reset is
    // deferred to the first post-frame callback.
    final PickupMemory returnIntent =
        widget.pickupMemory ?? ref.read<PickupMemory>(pickupMemoryProvider);
    final restore = returnIntent.restoreOnHome;
    if (restore == true && returnIntent.manualPickup != null) {
      _pickupLocation = returnIntent.manualPickup;
    }
    if (restore != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        if (widget.pickupMemory == null) {
          final memory = ref.read(pickupMemoryProvider.notifier);
          // A completed trip starts a fresh booking: drop the old pickup
          // instead of leaving it to resurface.
          if (restore) {
            memory.consumeReturn();
          } else {
            memory.clear();
          }
        }
        resetRideState(ref);
        if (restore && _pickupLocation != null) _fitItinerary();
      });
    }

    _initLocation();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _pingService?.stop();
    _sheetController
      ..removeListener(_onSheetChanged)
      ..dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _pingService?.start();
    } else if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.inactive) {
      _pingService?.stop();
    }
  }

  /// The shell chrome above the island's top edge: the status-bar inset plus
  /// the toggle block (pad + button + gap).
  ///
  /// `_toggleSize` is the shared `AppSidebarToggleButton`'s own height (a
  /// default `IconButton`). These were bare `8 + 48 + 8` literals that the
  /// non-overlap geometry depends on, so a toggle-size change would have
  /// desynced the FAB/island guarantees silently.
  static const double _toggleSize = 48;

  /// The my-location FAB's footprint above the drawer's top edge: `bottom: 16`
  /// plus the standard 56 dp FAB height.
  static const double _fabInset = AppSpacing.lg + 56;

  double _islandChrome(BuildContext context) =>
      MediaQuery.paddingOf(context).top +
      AppSpacing.sm +
      _toggleSize +
      AppSpacing.sm;

  /// Whether the island is showing. The map must host the chrome *and* a usable
  /// island (132 px = the 12 px margin plus a 120 px editor), which is what
  /// makes the no-overlap claim structural: while visible, [_islandMaxHeight]
  /// is at most `visibleMap - chrome - margin`, so the card's bottom edge stays
  /// at least 12 px above the drawer's top edge at every panel size, including
  /// the 8-stop cap. The 35 % term keeps the island hidden when the map is
  /// short for some other reason.
  bool _islandVisible(BuildContext context) =>
      _mapHeight(_availableHeight) >=
      math.max(_availableHeight * 0.35, _islandChrome(context) + 132);

  /// Reads the island's laid-out height. Deliberately rebuild-free: the value
  /// only feeds the camera fit's top padding.
  void _measureIsland() {
    final box = _islandKey.currentContext?.findRenderObject() as RenderBox?;
    if (box != null && box.hasSize) _islandHeight = box.size.height;
  }

  /// The island's height cap for the current panel size: at most the 45 %
  /// ceiling and at most the visible map minus the chrome above the card and a
  /// margin. Floored at 0 only — any larger floor could put the card's bottom
  /// edge under the drawer, which is why [_islandVisible] must guarantee the
  /// room before the card is shown at all.
  double _islandMaxHeight(BuildContext context) {
    final visibleMap = _mapHeight(_availableHeight);
    return math.max(
      0,
      math.min(
        _availableHeight * 0.45,
        visibleMap - _islandChrome(context) - AppSpacing.md,
      ),
    );
  }

  /// Whether the my-location FAB can show. The island is the booking form and
  /// must stay fully usable; the recenter control is a convenience (the camera
  /// is already fitted to the itinerary on every change), so it is the one that
  /// yields when the card's bottom edge would reach into the FAB's band. That
  /// band's top edge is `_mapHeight(A) - [_fabInset]`, and the FAB rides up with
  /// the panel, so `A - inset - panelPixels`.
  ///
  /// An unmeasured island (0) and a hidden island never hide the FAB — and a
  /// dirty island ([_islandDirty]) hides it for the one frame where the content
  /// already grew but its height has not been re-read yet, so the FAB is never
  /// hit-testable against the taller card.
  bool _fabVisible(BuildContext context) {
    if (!_islandVisible(context)) return true;
    if (_islandHeight <= 0) return true;
    // The height below is stale until the measure callback has run.
    if (_islandDirty) return false;
    final fabTop = _mapHeight(_availableHeight) - _fabInset;
    return _islandChrome(context) + _islandHeight <=
        fabTop - AppSpacing.md;
  }

  /// Fits the camera to the whole itinerary (pickup → stops → destination), so
  /// adding or moving a stop keeps every pin in frame. Falls back to centering
  /// when only one point exists.
  void _fitItinerary() {
    _frameItinerary();
    // Every mutation path lands here, and each one can change the island's
    // height in this very frame, so the recorded height is stale until the
    // measure below runs.
    _islandDirty = true;
    // A pick changes the island in the same frame (the stop list and the clear
    // button arrive with the destination), so re-frame once its new height is
    // laid out. Without this the first pick would frame for the shorter card
    // and leave the top pin under it.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final wasDirty = _islandDirty;
      // Cleared unconditionally — even when the measure below cannot run (no
      // available height, no laid-out box) — so a skipped measurement can never
      // leave the FAB hidden for good.
      _islandDirty = false;
      final previous = _islandHeight;
      _measureIsland();
      if ((_islandHeight - previous).abs() > 0.5) _frameItinerary();
      // The freshly read height is an input to `_fabVisible`, so the frame that
      // owns it is also the one that decides the FAB's fate.
      if (wasDirty) setState(() {});
    });
  }

  /// The actual camera move, using the island height measured so far.
  void _frameItinerary() {
    final points = <LatLng>[
      if (_pickupLocation != null)
        LatLng(_pickupLocation!.lat, _pickupLocation!.lng)
      else
        ?_currentPosition,
      for (final stop in _stops) LatLng(stop.lat, stop.lng),
      if (_destination != null) LatLng(_destination!.lat, _destination!.lng),
    ];
    if (points.isEmpty) return;
    try {
      if (points.length == 1) {
        _mapController.move(points.first, 15.0);
        return;
      }
      // Keep every pin inside the shrinking visible map: the panel covers the
      // bottom `panelPixels` and the island floats over the top, so both
      // paddings grow with what covers them. Together they can ask for more
      // than the map has, which would hand `CameraFit` a degenerate viewport,
      // so the top padding yields first (it is the one that can reach 0) and
      // ~40 px of visible map always survives.
      final visibleMap = _mapHeight(_availableHeight);
      final bottomPadding = _availableHeight <= 0
          ? 60.0
          : (_panelPixels(_availableHeight) + 60)
              .clamp(60.0, _availableHeight * 0.7);
      final topPadding = math.min(
        _islandVisible(context) ? _islandHeight + 60 : 60.0,
        math.max(0.0, visibleMap - 40 - bottomPadding),
      );
      _mapController.fitCamera(
        CameraFit.bounds(
          bounds: LatLngBounds.fromPoints(points),
          padding: EdgeInsets.fromLTRB(60, topPadding, 60, bottomPadding),
          maxZoom: 16.0,
        ),
      );
    } catch (_) {
      // The map camera is not attached yet (e.g. the first location fix lands
      // before the first frame); a later frame frames the itinerary.
    }
  }

  /// The route-preview plan for the current pickup/stops/destination, or null
  /// when there is not yet an origin/destination pair.
  RoutePlan? _routePlan() {
    final pickup = _pickupLocation != null
        ? LatLng(_pickupLocation!.lat, _pickupLocation!.lng)
        : _currentPosition;
    if (pickup == null || _destination == null) return null;
    return RoutePlan(
      fromLat: pickup.latitude,
      fromLng: pickup.longitude,
      toLat: _destination!.lat,
      toLng: _destination!.lng,
      stops: [for (final stop in _stops) RouteWaypoint(stop.lat, stop.lng)],
    );
  }

  /// The `POST /estimates/price` body for the current itinerary, or null until
  /// both an origin (pickup or device fix) and a destination exist. Stops are
  /// held by value, so the provider family key only changes when the itinerary
  /// does (see `PriceEstimateArgs`).
  PriceEstimateArgs? _estimateArgs() {
    final pickup = _pickupLocation != null
        ? LatLng(_pickupLocation!.lat, _pickupLocation!.lng)
        : _currentPosition;
    if (pickup == null || _destination == null) return null;
    return PriceEstimateArgs(
      pickupLat: pickup.latitude,
      pickupLng: pickup.longitude,
      dropoffLat: _destination!.lat,
      dropoffLng: _destination!.lng,
      stops: [
        for (final stop in _stops)
          EstimateStop(lat: stop.lat, lng: stop.lng, address: stop.address),
      ],
    );
  }

  /// Re-requests the quote for the current itinerary. A changed itinerary is a
  /// new provider key and fetches on its own; this covers re-picking an
  /// identical one, and it is also the error row's Retry.
  void _refreshEstimates() {
    final args = _estimateArgs();
    if (args == null) return;
    ref.invalidate(priceEstimatesProvider(args));
  }

  /// Memoizes the last good quote and keeps the selected tier valid: a refetch
  /// that still offers the type leaves the rider's choice alone, anything else
  /// falls back to the first tier the API returns (cheapest, by contract).
  void _onEstimatesChanged(
    AsyncValue<List<RideEstimate>>? previous,
    AsyncValue<List<RideEstimate>> next,
  ) {
    final estimates = next.valueOrNull;
    if (estimates == null || estimates.isEmpty) return;
    final current = _selectedVehicleType;
    final stillOffered =
        current != null && estimates.any((e) => e.vehicleType == current);
    final selection = stillOffered ? current : estimates.first.vehicleType;
    if (identical(estimates, _lastEstimates) && selection == current) return;
    setState(() {
      _lastEstimates = estimates;
      _selectedVehicleType = selection;
    });
  }

  /// The cards the drawer renders this frame: the live quote when it resolved,
  /// else the last good quote so a refetch never blanks the list. An error
  /// hides every card — a fail-closed pricing outage would fail the booking
  /// too, and a stale price beside an error row reads as a live quote.
  List<RideEstimate> _cardsFor(AsyncValue<List<RideEstimate>>? estimatesAsync) {
    if (estimatesAsync == null) return const [];
    if (estimatesAsync.hasError) return const [];
    final live = estimatesAsync.valueOrNull;
    if (live != null && live.isNotEmpty) return live;
    return _lastEstimates ?? const [];
  }

  /// The tier the render treats as chosen. Doing the fallback here as well as
  /// in the listener means a card is always highlighted whenever one exists.
  RideEstimate? _selectedFrom(List<RideEstimate> cards) {
    if (cards.isEmpty) return null;
    for (final estimate in cards) {
      if (estimate.vehicleType == _selectedVehicleType) return estimate;
    }
    return cards.first;
  }

  Future<void> _addStop() async {
    // The bias is the search request center only (pickup → device fix → map
    // center → default region). It is never written into `_pickupLocation`, so
    // a stop can be searched even with no device fix and no manual pickup.
    final bias = _searchBias();
    final place = await context.push<Place>(
      '/location-search',
      extra: {
        'hint': 'Add a stop',
        'lat': bias.latitude,
        'lng': bias.longitude,
      },
    );
    if (place != null && mounted) {
      setState(() => _stops.add(place));
      _refreshEstimates();
      _fitItinerary();
    }
  }

  void _removeStop(int index) {
    if (index < 0 || index >= _stops.length) return;
    setState(() => _stops.removeAt(index));
    _refreshEstimates();
    _fitItinerary();
  }

  void _reorderStops(int oldIndex, int newIndex) {
    setState(() => applyStopReorder(_stops, oldIndex, newIndex));
    _refreshEstimates();
    _fitItinerary();
  }

  Future<void> _initLocation() async {
    final service = ref.read(locationServiceProvider);
    final availability = await service.requestAvailability();
    if (!mounted) return;
    setState(() => _locationStatus = availability);

    if (availability == LocationAvailability.granted) {
      final position = await service.getCurrentPosition();
      if (!mounted) return;
      if (position != null) {
        setState(() {
          _currentPosition = LatLng(position.latitude, position.longitude);
        });
        // Never yank the camera off a restored/chosen pickup. With a pickup
        // present the itinerary is framed on the restore/selection path
        // instead; only the pickup-less device-fix path recenters.
        if (_pickupLocation == null) {
          try {
            _mapController.move(_currentPosition!, 15.0);
          } catch (_) {
            // Camera not attached yet; the default center still applies.
          }
        }
      } else {
        _showSnackBar('Unable to get current location');
      }
      return;
    }

    _showSnackBar(
      'Location permission is required to request rides',
      duration: const Duration(seconds: 5),
    );
  }

  /// `showSnackBar` requires a registered `Scaffold`; production's shell owns
  /// the only one. A bare mount (widget test, or a future shell-less context)
  /// degrades to the persistent notice instead of asserting.
  void _showSnackBar(String message, {Duration? duration}) {
    if (Scaffold.maybeOf(context) == null) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(message),
        duration: duration ?? const Duration(seconds: 4),
      ),
    );
  }

  /// The center used to bias `/places/autocomplete`: the chosen pickup, else the
  /// device fix, else the visible map center, else the default region constant.
  /// It is a search bias only — it is never written into `_pickupLocation`.
  LatLng _searchBias() {
    if (_pickupLocation != null) {
      return LatLng(_pickupLocation!.lat, _pickupLocation!.lng);
    }
    if (_currentPosition != null) return _currentPosition!;
    try {
      return _mapController.camera.center;
    } catch (_) {
      return _defaultMapCenter;
    }
  }

  /// Clears a manual pickup so the device fix (`_currentPosition`) takes over
  /// again. When there is no fix this simply removes the pickup.
  void _clearManualPickup() {
    setState(() => _pickupLocation = null);
    _refreshEstimates();
    _fitItinerary();
  }

  Future<void> _pickPickup() async {
    final bias = _searchBias();
    final place = await context.push<Place>(
      '/location-search',
      extra: {
        'hint': _currentPosition != null
            ? 'Pickup location'
            : 'Enter pickup location',
        'lat': bias.latitude,
        'lng': bias.longitude,
      },
    );
    if (place == null || !mounted) return;
    setState(() => _pickupLocation = place);
    _refreshEstimates();
    _fitItinerary();
  }

  Future<void> _pickDestination() async {
    // The destination field always opens the search. With no pickup and no
    // device fix the `_searchBias()` center only biases the request — it is
    // never written into `_pickupLocation` or the booking.
    final hasOrigin = _pickupLocation != null || _currentPosition != null;
    final bias = _searchBias();
    final place = await context.push<Place>(
      '/location-search',
      extra: {
        'hint': hasOrigin ? 'Where to?' : 'Enter destination',
        'lat': bias.latitude,
        'lng': bias.longitude,
      },
    );
    if (place == null || !mounted) return;
    setState(() => _destination = place);
    _refreshEstimates();
    _fitItinerary();
  }

  /// Drops the whole itinerary down to the pickup. Stops without a destination
  /// are not an itinerary, and clearing the destination is what makes the
  /// empty-stub drawer reachable again after a booking state was entered.
  void _clearDestination() {
    setState(() {
      _destination = null;
      _stops.clear();
      _selectedVehicleType = null;
      _lastEstimates = null;
      _autoExpandPending = false;
      _manualResizeSincePick = false;
      // The empty stub is back: let it settle at its own content height again.
      _panelFollowsContent = true;
      // The stop list and the destination's clear button leave this frame.
      _islandDirty = true;
    });
    _refreshEstimates();
    _fitItinerary();
  }

  /// The panel's current size as a fraction, falling back to the opening size
  /// before the sheet has attached.
  double get _panelSize =>
      _sheetController.isAttached ? _sheetController.size : _initialSize;

  /// The panel's current height in logical pixels.
  double _panelPixels(double availableHeight) => availableHeight * _panelSize;

  /// The map's layout height: the space the panel does not cover.
  double _mapHeight(double availableHeight) =>
      (availableHeight * (1 - _panelSize)).clamp(0.0, availableHeight);

  /// The handle-only minimum: the 48 dp handle touch target plus the sheet's
  /// top padding, clamped to a sane floor on very tall surfaces.
  double _minSheetSize(double availableHeight) {
    if (availableHeight <= 0) return 0.06;
    const handlePx = 64.0;
    return (handlePx / availableHeight).clamp(0.06, 0.10);
  }

  /// Remembers the chosen panel size for the session so returning to Home
  /// restores it. Deferred to a frame callback: the controller can notify during
  /// layout, and a provider must not be written mid-build.
  void _onSheetChanged() {
    if (!mounted || !_sheetController.isAttached) return;
    final size = _sheetController.size;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      ref.read(homePanelSizeProvider.notifier).state = size;
    });
  }

  /// The handle's accessible affordance: toggle between the handle-only minimum
  /// and the opening size. No second drag recognizer exists — resize stays
  /// list-scroll driven.
  void _togglePanelSize() {
    if (!_sheetController.isAttached) return;
    // A deliberate panel move, so the automatic content settle must stand down.
    _manualResizeSincePick = true;
    final minSize = _minSheetSize(_availableHeight);
    final target =
        _panelSize > (minSize + _initialSize) / 2 ? minSize : _initialSize;
    _sheetController.animateTo(
      target,
      duration: AppMotion.medium,
      curve: AppMotion.standard,
    );
  }

  /// Measures the booking form (inside a scroll view, so the child gets an
  /// unbounded main axis) and sets the max snap point to fit it, capped at 0.9.
  /// The floor is the handle minimum, not the remembered opening size, so an
  /// empty stub can present a genuinely small max.
  ///
  /// While `_panelFollowsContent` is armed the panel grows to the fit **on every
  /// content growth**, capped at 0.55 — deliberately not a one-shot: the first
  /// frame opens at the handle (see `_sheetMax`'s sentinel) and the async
  /// nearby-drivers chip and the first quote both land after the first measure,
  /// each growing the drawer so its tail is never left below the fold at rest.
  /// A manual touch or a pick-expand disarms the follow, after which only the
  /// rider and the pick move the panel.
  void _scheduleSheetMaxMeasure() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _availableHeight <= 0) return;
      final contentContext = _sheetContentKey.currentContext;
      final box = contentContext?.findRenderObject() as RenderBox?;
      if (box == null || !box.hasSize) return;
      final insets = MediaQuery.viewInsetsOf(contentContext!).bottom +
          // The scroll padding below adds the home-indicator inset too, so the
          // fit measurement has to count it or the drawer's tail (the Confirm
          // button) would sit below the fold at max size.
          MediaQuery.viewPaddingOf(contentContext).bottom;
      final contentHeight = box.size.height + AppSpacing.lg * 2 + insets;
      final target = (contentHeight / _availableHeight)
          .clamp(_minSheetSize(_availableHeight), 0.9);
      if ((target - _sheetMax).abs() <= 0.001) return;
      final grew = target > _sheetMax;
      setState(() => _sheetMax = target);
      // Shrinking is handled by the sheet's own max clamp; only growth needs
      // the panel to move with it.
      if (grew && _panelFollowsContent && !_manualResizeSincePick) {
        _growPanelToContent();
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final routePlan = _routePlan();
    final routeAsync =
        routePlan != null ? ref.watch(multiLegRouteProvider(routePlan)) : null;
    // One derivation feeds both the map and the info row, so they can never
    // disagree about what is drawn (the old `when(error:)` drew a straight line
    // while the row still showed the stale distance).
    final preview = HomeRoutePreview.fromAsync(routeAsync);

    // The shared tile factory owns the `TileLayer`; this screen only supplies
    // the app's tile config and renders whatever it returns (null in tests).
    final tileConfig = ref.watch(riderMapTileConfigProvider);
    final tile = ref.watch(mapTileLayerProvider(tileConfig));

    // Prices are live: the watched family key is the itinerary itself, so any
    // pickup/stop/destination change refetches without a second interaction.
    final estimateArgs = _estimateArgs();
    final estimatesAsync = estimateArgs == null
        ? null
        : ref.watch(priceEstimatesProvider(estimateArgs));
    if (estimateArgs != null) {
      ref.listen<AsyncValue<List<RideEstimate>>>(
        priceEstimatesProvider(estimateArgs),
        _onEstimatesChanged,
      );
    }
    final cards = _cardsFor(estimatesAsync);

    // The one-shot drawer growth belongs to the rider's destination pick. It
    // waits for the cards (the "Finding prices…" stub measures far too short),
    // and a stop edit never re-triggers it because the destination did not
    // change.
    final hasDestination = _destination != null;
    if (hasDestination != _hadDestination) {
      _hadDestination = hasDestination;
      _autoExpandPending = hasDestination;
      if (!hasDestination) _manualResizeSincePick = false;
    }
    if (_autoExpandPending && !_manualResizeSincePick && cards.isNotEmpty) {
      _autoExpandPending = false;
      _scheduleAutoExpand();
    }

    // Body-only: the shell (`RiderShell`, wired in `core/router/app_router.dart`)
    // owns the single `Scaffold` + drawer. Keeping no `Scaffold` here is what
    // makes the overlay toggle's `Scaffold.of(context)` open the shell drawer.
    return LayoutBuilder(
      builder: (context, constraints) {
        _availableHeight = constraints.maxHeight;
        return Stack(
          children: [
            // The map's layout box actually shrinks as the panel grows; it is
            // not merely covered by an overlay. `AnimatedBuilder` sizes a
            // wrapping `SizedBox` only, so the `FlutterMap` instance stays
            // stable (it is passed as `child`).
            Positioned(
              top: 0,
              left: 0,
              right: 0,
              child: AnimatedBuilder(
                animation: _sheetController,
                builder: (context, child) => SizedBox(
                  key: const ValueKey<String>('home-map'),
                  height: _mapHeight(_availableHeight),
                  width: double.infinity,
                  child: child,
                ),
                child: FlutterMap(
                  mapController: _mapController,
                  options: MapOptions(
                    initialCenter: _currentPosition ?? _defaultMapCenter,
                    initialZoom: 15.0,
                  ),
                  children: [
            ?tile,
            // `[ontrip]` parity: only the API's own geometry is ever drawn. A
            // ready route is solid blue; an API-flagged estimate is grey +
            // dashed so it cannot read as road following; a failure draws
            // nothing at all (the info row is the only surface).
            if (preview.polyline.length >= 2)
              PolylineLayer(
                polylines: [
                  Polyline(
                    points: preview.polyline,
                    color: preview.hasRoadRoute
                        ? AppColors.routeReady
                        : AppColors.routeEstimate,
                    strokeWidth: 4.0,
                    pattern: preview.hasRoadRoute
                        ? const StrokePattern.solid()
                        : StrokePattern.dashed(segments: const [12, 8]),
                  ),
                ],
              ),
            if (_currentPosition != null ||
                _pickupLocation != null ||
                _stops.isNotEmpty ||
                _destination != null)
              MarkerLayer(
                markers: [
                  if (_currentPosition != null)
                    Marker(
                      point: _currentPosition!,
                      width: 40,
                      height: 40,
                      child: const Icon(
                        Icons.my_location,
                        color: AppColors.info,
                        size: 40,
                      ),
                    ),
                  if (_pickupLocation != null)
                    Marker(
                      point: LatLng(_pickupLocation!.lat, _pickupLocation!.lng),
                      width: 40,
                      height: 40,
                      child: const Icon(
                        Icons.location_on,
                        color: AppColors.success,
                        size: 40,
                      ),
                    ),
                  for (final stop in _stops)
                    Marker(
                      point: LatLng(stop.lat, stop.lng),
                      width: 40,
                      height: 40,
                      child: const Icon(
                        Icons.trip_origin,
                        color: AppColors.warning,
                        size: 32,
                      ),
                    ),
                  if (_destination != null)
                    Marker(
                      point: LatLng(_destination!.lat, _destination!.lng),
                      width: 40,
                      height: 40,
                      child: const Icon(
                        Icons.location_on,
                        color: AppColors.danger,
                        size: 40,
                      ),
                    ),
                ],
              ),
            MapTileAttribution(config: tileConfig),
          ],
        ),
      ),
            ),
            // One top overlay group: the drawer toggle, then the itinerary
            // island. The inset is owned by the `SafeArea` alone — the old
            // `Positioned` added `MediaQuery.padding.top` *and* the `SafeArea`
            // added it again, so the toggle sat a status bar too low.
            Positioned(
              top: 0,
              left: 16,
              right: 16,
              child: SafeArea(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: AppSidebarToggleButton(
                        tooltip: 'Menu',
                        style: IconButton.styleFrom(
                          backgroundColor: AppColors.surface,
                          elevation: 2,
                        ),
                      ),
                    ),
                    const SizedBox(height: AppSpacing.sm),
                    _buildItineraryIsland(),
                  ],
                ),
              ),
            ),
            _buildBottomSheet(preview, _availableHeight, estimatesAsync, cards),
            // The my-location control used to live on home's own `Scaffold`;
            // body-only means it moves into the map's overlay stack. It rides
            // above the panel's current height so even the collapsed panel
            // never covers it — and it now also yields to the island, so the
            // card's right-edge controls (the destination clear, a stop's
            // remove) are never under it. Faded rather than unmounted so the
            // control does not pop in and out on every drag tick.
            Positioned(
              right: 16,
              bottom: 16,
              child: AnimatedBuilder(
                animation: _sheetController,
                builder: (context, child) {
                  final visible = _fabVisible(context);
                  return Transform.translate(
                    offset: Offset(0, -_panelPixels(_availableHeight)),
                    child: IgnorePointer(
                      ignoring: !visible,
                      child: AnimatedOpacity(
                        opacity: visible ? 1 : 0,
                        duration: AppMotion.fast,
                        curve: AppMotion.standard,
                        child: child,
                      ),
                    ),
                  );
                },
                child: FloatingActionButton(
                  onPressed: _initLocation,
                  backgroundColor: AppColors.surface,
                  child: const Icon(Icons.my_location, color: AppColors.info),
                ),
              ),
            ),
          ],
        );
      },
    );
  }

  Widget _buildBottomSheet(
    HomeRoutePreview preview,
    double availableHeight,
    AsyncValue<List<RideEstimate>>? estimatesAsync,
    List<RideEstimate> cards,
  ) {
    final minSize = _minSheetSize(availableHeight);
    final measured = _sheetMax > 0;
    // Until the content has been measured the panel is the handle alone: the
    // remembered size belongs to a panel whose content we know, and opening at
    // it would flash a large empty drawer for a frame. Once measured, the max
    // floors at the handle minimum (never the remembered size) so an empty stub
    // can clamp a remembered-large panel down instead of opening half a screen
    // with nothing in it.
    final maxSize = measured ? _sheetMax.clamp(minSize, 0.9) : minSize;
    final initialSize = measured ? _initialSize.clamp(minSize, maxSize) : minSize;
    final selected = _selectedFrom(cards);
    return DraggableScrollableSheet(
      controller: _sheetController,
      snap: true,
      snapAnimationDuration: AppMotion.medium,
      initialChildSize: initialSize,
      minChildSize: minSize,
      maxChildSize: maxSize,
      // The sheet implies `min` and `max`; `initial` is the middle snap point.
      snapSizes: [initialSize],
      builder: (context, scrollController) {
        // The form is measured after layout; its intrinsic height sets the max
        // snap point so expanding always fits the whole booking form.
        _scheduleSheetMaxMeasure();
        return AppBottomSheet(
          borderRadius: const BorderRadius.vertical(
            top: Radius.circular(AppRadii.lg),
          ),
          child: NotificationListener<UserScrollNotification>(
            // Resize is list-scroll driven here (there is no drag recognizer),
            // so a user scroll *is* the manual resize that must beat the
            // one-shot auto-expand.
            onNotification: (notification) {
              _manualResizeSincePick = true;
              return false;
            },
            child: SingleChildScrollView(
              controller: scrollController,
              // Explicit padding on a scroll view disables the automatic
              // bottom inset, so the drawer's last row (the Confirm button)
              // used to sit on the home indicator. `viewPadding` is zero while
              // the keyboard is up, so summing the two is safe.
              padding: EdgeInsets.fromLTRB(
                AppSpacing.lg,
                AppSpacing.lg,
                AppSpacing.lg,
                AppSpacing.lg +
                    MediaQuery.viewInsetsOf(context).bottom +
                    MediaQuery.viewPaddingOf(context).bottom,
              ),
              child: Column(
                key: _sheetContentKey,
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _buildSheetHandle(),
                  _buildNearbyDriversChip(),
                  if (_showLocationNotice) ...[
                    _buildLocationNotice(),
                    const SizedBox(height: 12),
                  ],
                  _buildRouteInfo(preview),
                  // The drawer is the price surface: the itinerary lives on the
                  // island, so everything below appears only once there is a
                  // destination to price (the empty-stub decision).
                  if (_destination != null) ...[
                    const SizedBox(height: AppSpacing.lg),
                    _buildEstimatesSection(estimatesAsync, cards, selected),
                    const SizedBox(height: AppSpacing.md),
                    _buildConfirmButton(selected),
                  ],
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  /// The itinerary island: pickup → stops → destination in visit order, over
  /// the top of the map. It fades out and stops taking taps once the drawer
  /// leaves too little map to host it, so the two surfaces never overlap.
  Widget _buildItineraryIsland() {
    return AnimatedBuilder(
      animation: _sheetController,
      builder: (context, child) {
        final visible = _islandVisible(context);
        return IgnorePointer(
          ignoring: !visible,
          child: AnimatedOpacity(
            opacity: visible ? 1 : 0,
            duration: AppMotion.fast,
            curve: AppMotion.standard,
            // The cap is evaluated here rather than baked into the cached
            // child: it follows the panel, so a drag that grows the drawer
            // shrinks the card in the same tick instead of leaving its lower
            // rows under the drawer.
            child: ConstrainedBox(
              constraints: BoxConstraints(
                maxHeight: _islandMaxHeight(context),
              ),
              child: child,
            ),
          ),
        );
      },
      child: KeyedSubtree(
        key: const ValueKey<String>('home-island'),
        child: Material(
          key: _islandKey,
          color: AppColors.surface,
          elevation: 2,
          borderRadius: BorderRadius.circular(AppRadii.lg),
          clipBehavior: Clip.antiAlias,
          child: Padding(
            padding: const EdgeInsets.all(AppSpacing.md),
            // The cap (applied by the builder) plus this internal scroll is
            // what keeps 8 stops from pushing the card over the drawer.
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _buildLocationField(
                    icon: Icons.circle,
                    iconColor: AppColors.success,
                    hint: 'Pickup location',
                    value: _pickupLocation?.name ??
                        (_currentPosition != null
                            ? 'Current location'
                            : null),
                    semanticsLabel: 'Pickup location',
                    trailing:
                        (_pickupLocation != null && _currentPosition != null)
                            ? TextButton(
                                onPressed: _clearManualPickup,
                                child: const Text('Use current location'),
                              )
                            : null,
                    onTap: _pickPickup,
                  ),
                  // A destination is enough to start an itinerary: stops can be
                  // searched with a bias even before an origin exists (the
                  // booking action still requires a pickup/fix).
                  if (_destination != null) ...[
                    const SizedBox(height: AppSpacing.xs),
                    StopList(
                      stops: _stops,
                      onAdd: _addStop,
                      onRemove: _removeStop,
                      onReorder: _reorderStops,
                    ),
                  ],
                  _buildLocationField(
                    icon: Icons.square,
                    iconColor: AppColors.danger,
                    hint: 'Where to?',
                    value: _destination?.name,
                    trailing: _destination != null
                        ? IconButton(
                            key: const ValueKey<String>(
                              'destination-clear-button',
                            ),
                            icon: const Icon(Icons.close),
                            tooltip: 'Clear destination',
                            onPressed: _clearDestination,
                          )
                        : null,
                    onTap: _pickDestination,
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// The drawer's price surface. Every state is derived from the watched quote
  /// plus the memoized last quote, and [_buildConfirmButton] gates on the same
  /// values, so what is shown and what can be booked cannot disagree.
  Widget _buildEstimatesSection(
    AsyncValue<List<RideEstimate>>? estimatesAsync,
    List<RideEstimate> cards,
    RideEstimate? selected,
  ) {
    if (_destination == null) return const SizedBox.shrink();

    if (_pickupLocation == null && _currentPosition == null) {
      return _buildPricePlaceholder('Add a pickup location to see prices');
    }

    if (estimatesAsync?.hasError ?? false) {
      return AppErrorRow(
        message: apiErrorMessage(
          estimatesAsync!.error!,
          'Could not fetch prices',
        ),
        onRetry: _refreshEstimates,
      );
    }

    if (cards.isEmpty) {
      if (estimatesAsync?.isLoading ?? false) {
        return _buildPricePlaceholder('Finding prices…');
      }
      return const SizedBox.shrink();
    }

    final loading = estimatesAsync?.isLoading ?? false;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        AppSectionHeader(
          title: 'Choose a ride',
          // During a refetch the previous cards stay up; this cue is the only
          // sign the numbers are being replaced (the fare is re-priced at
          // booking either way).
          trailing: loading
              ? const SizedBox(
                  width: 16,
                  height: 16,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              : null,
        ),
        const SizedBox(height: AppSpacing.xs),
        for (final estimate in cards)
          RideEstimateOptionCard(
            key: ValueKey<String>('estimate-card-${estimate.vehicleType}'),
            estimate: estimate,
            selected: estimate.vehicleType == selected?.vehicleType,
            onTap: () =>
                setState(() => _selectedVehicleType = estimate.vehicleType),
          ),
      ],
    );
  }

  /// A muted, non-interactive price-list line: the no-origin prompt and the
  /// in-flight placeholder share one quiet treatment.
  Widget _buildPricePlaceholder(String message) {
    return Row(
      children: [
        Icon(Icons.payments_outlined, size: 16, color: AppColors.muted),
        const SizedBox(width: AppSpacing.sm),
        Expanded(
          child: Text(
            message,
            style: AppTextStyles.body.copyWith(color: AppColors.mutedStrong),
          ),
        ),
      ],
    );
  }

  /// The panel's drag affordance: a 48 dp touch target with a `Semantics`
  /// min↔opening-size toggle. There is deliberately no `GestureDetector` —
  /// resize stays list-scroll driven — so the toggle is exposed to
  /// accessibility services only.
  Widget _buildSheetHandle() {
    return AnimatedBuilder(
      animation: _sheetController,
      builder: (context, child) {
        final minSize = _minSheetSize(_availableHeight);
        final expanded = _panelSize > (minSize + _initialSize) / 2;
        return Semantics(
          label: 'Drag to resize booking panel',
          value: expanded ? 'Expanded' : 'Collapsed',
          button: true,
          onTap: _togglePanelSize,
          child: const SizedBox(
            height: 48,
            child: Center(
              child: AppSheetHandle(
                margin: EdgeInsets.only(bottom: AppSpacing.lg),
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _buildNearbyDriversChip() {
    final center = _pickupLocation != null
        ? LatLng(_pickupLocation!.lat, _pickupLocation!.lng)
        : _currentPosition;
    if (center == null) return const SizedBox.shrink();
    return Align(
      alignment: Alignment.centerLeft,
      child: NearbyDriversChip(center: center),
    );
  }

  Widget _buildLocationField({
    required IconData icon,
    required Color iconColor,
    required String hint,
    String? value,
    VoidCallback? onTap,
    Widget? trailing,
    String? semanticsLabel,
  }) {
    return Semantics(
      container: true,
      button: onTap != null,
      label: semanticsLabel,
      child: InkWell(
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(
            horizontal: AppSpacing.md,
            vertical: 14,
          ),
          decoration: BoxDecoration(
            color: AppColors.surfaceMuted,
            borderRadius: BorderRadius.circular(AppRadii.md),
          ),
          child: Row(
            children: [
              Icon(icon, color: iconColor, size: 16),
              const SizedBox(width: AppSpacing.md),
              Expanded(
                child: Text(
                  value ?? hint,
                  style: AppTextStyles.subtitle.copyWith(
                    fontWeight: FontWeight.w400,
                    color: value != null ? null : AppColors.muted,
                  ),
                ),
              ),
              ?trailing,
            ],
          ),
        ),
      ),
    );
  }

  /// True when there is no device fix and the last location check did not grant
  /// access. The manual-entry notice keeps showing even after a manual pickup is
  /// chosen; it clears only once a device fix arrives.
  bool get _showLocationNotice =>
      _currentPosition == null &&
      _locationStatus != null &&
      _locationStatus != LocationAvailability.granted;

  /// The persistent explanation of a missing device fix, with the recovery
  /// affordance so the rider is never silently blocked. The search bias / map
  /// center is never offered here as a pickup.
  Widget _buildLocationNotice() {
    const message =
        'Location is off. Enter a pickup location, or enable location.';
    final status = _locationStatus;
    return Semantics(
      container: true,
      label: message,
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.all(AppSpacing.md),
        decoration: BoxDecoration(
          color: AppColors.warningTint,
          borderRadius: BorderRadius.circular(AppRadii.md),
          border: Border.all(color: AppColors.warningBorder),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Icon(
                  Icons.location_off,
                  size: 18,
                  color: AppColors.warning,
                ),
                const SizedBox(width: AppSpacing.sm),
                const Expanded(
                  child: Text(message, style: AppTextStyles.label),
                ),
              ],
            ),
            Row(
              children: [
                if (status == LocationAvailability.deniedPermanently)
                  TextButton(
                    onPressed: () =>
                        ref.read(locationServiceProvider).openAppSettings(),
                    child: const Text('Open settings'),
                  )
                else if (status == LocationAvailability.servicesDisabled)
                  TextButton(
                    onPressed: () =>
                        ref.read(locationServiceProvider).openLocationSettings(),
                    child: const Text('Open location settings'),
                  ),
                TextButton(
                  onPressed: _initLocation,
                  child: const Text('Try again'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildRouteInfo(HomeRoutePreview preview) {
    // Surfaced for a first-failure (`unavailable`) *and* a retained route whose
    // refresh failed (`isStale`): the map keeps the road geometry, the row tells
    // the truth about the refresh.
    if (preview.hasError) {
      return AppErrorRow(
        message: preview.message ?? HomeRoutePreview.unavailableReason,
        onRetry: _retryRoute,
      );
    }

    // Loading draws no geometry; a quiet affordance keeps the sheet from
    // looking inert while the first route is in flight.
    if (preview.isLoading) {
      return Row(
        children: [
          Icon(Icons.route, size: 16, color: AppColors.muted),
          const SizedBox(width: AppSpacing.sm),
          Text(
            'Finding route…',
            style: AppTextStyles.body.copyWith(color: AppColors.mutedStrong),
          ),
        ],
      );
    }

    if (!preview.hasRoute) return const SizedBox.shrink();

    final distanceKm = preview.totalDistanceM / 1000;
    final minutes = (preview.totalDurationS / 60).round();
    final prefix = preview.isEstimate ? 'Estimated ' : '';

    return Row(
      children: [
        Icon(Icons.route, size: 16, color: AppColors.muted),
        const SizedBox(width: AppSpacing.sm),
        Text(
          '$prefix${distanceKm.toStringAsFixed(1)} km  •  ~$minutes min',
          style: AppTextStyles.body.copyWith(
            color: AppColors.mutedStrong,
            fontWeight: FontWeight.w500,
          ),
        ),
      ],
    );
  }

  void _retryRoute() {
    final plan = _routePlan();
    if (plan == null) return;
    ref.invalidate(multiLegRouteProvider(plan));
  }

  /// The one booking action. It is disabled whenever the prices underneath are
  /// not bookable: no destination (the button is not rendered at all then), no
  /// origin, a first quote still loading, or a fail-closed pricing error.
  Widget _buildConfirmButton(RideEstimate? selected) {
    final rideState = ref.watch(rideCreationProvider);
    final canConfirm = _destination != null && selected != null;
    return AppButton(
      key: const ValueKey<String>('confirm-ride-button'),
      label: selected == null ? 'Confirm' : 'Confirm ${selected.displayName}',
      expand: true,
      isLoading: rideState.isLoading,
      onPressed: canConfirm
          ? () => _createRide(_destination!, selected.vehicleType)
          : null,
    );
  }

  /// Grows the drawer once per destination pick to the content fit, capped at
  /// 0.55 so the map never disappears (decision c). The extra frame is what
  /// makes the target honest: `build` schedules this before the sheet builder
  /// schedules its content measure, so the measure runs first and this fires on
  /// the build that publishes the new `maxChildSize`.
  void _scheduleAutoExpand() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      // The destination may have been cleared while the frame elapsed.
      if (_destination == null) return;
      // The pick owns the one automatic move of this booking; from here on only
      // the rider moves the panel.
      _panelFollowsContent = false;
      _growPanelToContent();
    });
  }

  /// Animates the panel to the current content fit, capped at 0.55. Deferred a
  /// frame because the sheet clamps a growth to the `maxChildSize` of its last
  /// build, and a manual resize always wins.
  void _growPanelToContent() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_sheetController.isAttached) return;
      if (_manualResizeSincePick || _sheetMax <= 0) return;
      final minSize = _minSheetSize(_availableHeight);
      final maxSize = math.max(_sheetMax, minSize);
      final target = math.min(_sheetMax, 0.55).clamp(minSize, maxSize);
      _sheetController.animateTo(
        target,
        duration: AppMotion.medium,
        curve: AppMotion.standard,
      );
    });
  }

  Future<void> _createRide(Place destination, String vehicleType) async {
    final pickupPos = _pickupLocation != null
        ? LatLng(_pickupLocation!.lat, _pickupLocation!.lng)
        : _currentPosition;

    if (pickupPos == null) return;

    // Persist the pickup the booking actually used so it survives Home's
    // disposal during the trip; `null` records "started from the device fix".
    ref.read(pickupMemoryProvider.notifier).remember(_pickupLocation);

    await ref
        .read(rideCreationProvider.notifier)
        .createRide(
          pickupLat: pickupPos.latitude,
          pickupLng: pickupPos.longitude,
          pickupAddress: _pickupLocation?.address ?? 'Current Location',
          dropoffLat: destination.lat,
          dropoffLng: destination.lng,
          dropoffAddress: destination.address,
          vehicleType: vehicleType,
          stops: List<Place>.of(_stops),
        );

    if (!mounted) return;
    final rideState = ref.read(rideCreationProvider);
    if (rideState.rideId != null) {
      context.go('/driver-matching');
    } else if (rideState.error != null) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(rideState.error!)));
    }
  }
}
