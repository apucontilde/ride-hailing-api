import 'dart:async';
import 'dart:math' as math;

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:go_router/go_router.dart';
import 'package:http_mock_adapter/http_mock_adapter.dart';
import 'package:latlong2/latlong.dart';
import 'package:ride_hailing_shared/ride_hailing_shared.dart';
import 'package:rider_app/core/api/endpoints.dart';
import 'package:rider_app/core/auth/auth_provider.dart';
import 'package:rider_app/features/home/data/location_service.dart';
import 'package:rider_app/features/home/data/multi_leg_route_provider.dart';
import 'package:rider_app/features/home/data/pickup_memory_provider.dart';
import 'package:rider_app/features/home/model/place.dart';
import 'package:rider_app/features/home/presentation/home_screen.dart';
import 'package:rider_app/features/home/presentation/location_search_screen.dart';

/// A configurable [LocationService] so the widget tests never touch the platform
/// location channel (which never answers under `flutter_test`).
class FakeLocationService implements LocationService {
  LocationAvailability availability = LocationAvailability.granted;
  Position? position;
  int openAppSettingsCalls = 0;
  int openLocationSettingsCalls = 0;

  @override
  Future<LocationAvailability> requestAvailability() async => availability;

  @override
  Future<Position?> getCurrentPosition() async => position;

  @override
  Future<bool> openAppSettings() async {
    openAppSettingsCalls++;
    return true;
  }

  @override
  Future<bool> openLocationSettings() async {
    openLocationSettingsCalls++;
    return true;
  }
}

const pickupPlace = Place(
  id: 'pickup',
  name: 'Pickup Point',
  address: 'Main St',
  lat: 9.9281,
  lng: -84.0907,
);

const destinationPlace = Place(
  id: 'dropoff',
  name: 'Dropoff Point',
  address: 'Airport Rd',
  lat: 9.94,
  lng: -84.10,
);

const stopPlace = Place(
  id: 'stop',
  name: 'Coffee Shop',
  address: 'Cafe St',
  lat: 9.934,
  lng: -84.095,
);

const stopPlace2 = Place(
  id: 'stop-2',
  name: 'Second Stop',
  address: 'Bakery St',
  lat: 9.936,
  lng: -84.098,
);

Position testPosition(double lat, double lng) => Position(
      longitude: lng,
      latitude: lat,
      timestamp: DateTime.utc(2026),
      accuracy: 1,
      altitude: 0,
      altitudeAccuracy: 0,
      heading: 0,
      headingAccuracy: 0,
      speed: 0,
      speedAccuracy: 0,
    );

/// A road-shaped answer with the API's three-point geometry (start, road
/// mid-point, end) — deliberately not the straight two-point client line, so a
/// test can tell which one the map drew.
Map<String, dynamic> routeBody({required bool estimate}) => {
      'polyline': [
        {'lat': 9.9281, 'lng': -84.0907},
        {'lat': 9.934, 'lng': -84.095},
        {'lat': 9.94, 'lng': -84.10},
      ],
      'total_distance_m': 1500.0,
      'total_duration_s': 180.0,
      'is_estimate': estimate,
    };

/// A road-shaped answer that reflects the requested leg, so a multi-leg
/// preview is visibly built from its legs rather than one collapsed line.
Map<String, dynamic> legRouteBody(RequestOptions options) {
  final fromLat = double.parse(options.queryParameters['from_lat'].toString());
  final fromLng = double.parse(options.queryParameters['from_lng'].toString());
  final toLat = double.parse(options.queryParameters['to_lat'].toString());
  final toLng = double.parse(options.queryParameters['to_lng'].toString());
  return {
    'polyline': [
      {'lat': fromLat, 'lng': fromLng},
      {'lat': (fromLat + toLat) / 2, 'lng': (fromLng + toLng) / 2},
      {'lat': toLat, 'lng': toLng},
    ],
    'total_distance_m': 1500.0,
    'total_duration_s': 180.0,
    'is_estimate': false,
  };
}

/// One fare class of a `POST /estimates/price` answer, shaped like the API's
/// entry: `total` is authoritative, the breakdown is what the expanded card
/// renders and `legs[]` are informational.
Map<String, dynamic> estimateTier(
  String vehicleType, {
  required double baseFare,
  required double distanceFare,
  required double timeFare,
  required double total,
  double surgeMultiplier = 1.0,
  double demandMultiplier = 1.0,
  double supplyMultiplier = 1.0,
  bool isEstimate = false,
}) =>
    {
      'vehicle_type': vehicleType,
      'base_fare': baseFare,
      'distance_fare': distanceFare,
      'time_fare': timeFare,
      'surge_multiplier': surgeMultiplier,
      'demand_multiplier': demandMultiplier,
      'supply_multiplier': supplyMultiplier,
      'grade_uplift_pct': 0.0,
      'total': total,
      'currency': 'USD',
      'is_estimate': isEstimate,
      'legs': [
        {
          'distance_m': 1650,
          'duration_s': 150,
          'distance_fare': distanceFare,
          'time_fare': timeFare,
        },
      ],
    };

/// The default three-class quote every Home test receives (sedan → suv →
/// luxury, the API's order, so the first tier is the default selection). Cases
/// that need a different answer register their own `onPost`, which wins because
/// `http_mock_adapter` resolves a request against the last matching route.
Map<String, dynamic> estimateBody({
  double sedanTotal = 8.5,
  double suvTotal = 12.4,
  double luxuryTotal = 19.8,
  bool isEstimate = false,
}) =>
    {
      'estimates': [
        estimateTier(
          'sedan',
          baseFare: 2.5,
          distanceFare: 4.2,
          timeFare: 1.8,
          total: sedanTotal,
          isEstimate: isEstimate,
        ),
        estimateTier(
          'suv',
          baseFare: 3.2,
          distanceFare: 6.4,
          timeFare: 2.4,
          total: suvTotal,
          surgeMultiplier: 1.08,
          demandMultiplier: 1.15,
          supplyMultiplier: 0.9,
          isEstimate: isEstimate,
        ),
        estimateTier(
          'luxury',
          baseFare: 5.0,
          distanceFare: 10.0,
          timeFare: 3.5,
          total: luxuryTotal,
          surgeMultiplier: 1.2,
          isEstimate: isEstimate,
        ),
      ],
    };

void main() {
  late ApiClient apiClient;
  late DioAdapter dioAdapter;
  late ProviderContainer container;
  late FakeLocationService fakeLocation;

  setUp(() {
    apiClient = ApiClient(baseUrl: 'http://localhost:8080');
    dioAdapter = DioAdapter(dio: apiClient.dio);
    fakeLocation = FakeLocationService();
    container = ProviderContainer(
      overrides: [
        apiClientProvider.overrideWithValue(apiClient),
        locationServiceProvider.overrideWithValue(fakeLocation),
        // No tiles: the map must not touch the network under flutter_test.
        mapTileLayerProvider.overrideWith((ref, config) => null),
      ],
    );
    addTearDown(container.dispose);
    // Watched once both pins exist; keep it quiet so the only unconsumed
    // request in a test is the one under assertion.
    dioAdapter.onGet(
      ApiEndpoints.nearbyDrivers,
      (server) => server.reply(200, {'drivers': <dynamic>[]}),
    );
    // Prices are live: every case that ends up with a pickup/device fix and a
    // destination hits `POST /estimates/price` with no button tap. Answer with
    // the API's three classes by default and let each case override it (a later
    // registration wins). Without this the auto-fetch would fail unmocked in
    // every destination test.
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.reply(200, estimateBody()),
      data: Matchers.any,
    );
  });

  Widget buildApp({
    Place? pickup,
    Place? destination,
    Place? pickupResult,
    Place? destinationResult,
    List<Place> addStopResults = const [],
    PickupMemory? pickupMemory,
    List<Map<String, dynamic>>? searchPushes,
  }) {
    // Consumed one per `/location-search` visit, so a case can add distinct
    // stops in order (duplicate stops would collide on `ObjectKey`).
    final stopQueue = List<Place>.of(addStopResults);
    final router = GoRouter(
      initialLocation: '/home',
      routes: [
        GoRoute(
          path: '/home',
          // `Material` (not `Scaffold`): production's shell owns the only
          // Scaffold, so the mount assertion below still holds.
          builder: (_, _) => Material(
            child: HomeScreen(
              initialPickup: pickup,
              initialDestination: destination,
              pickupMemory: pickupMemory,
            ),
          ),
        ),
        // The destination / add-stop / pickup-search round trip. Production
        // routes this to the real search screen, so the **real**
        // `LocationSearchScreen` is mounted here with the pushed bias. The
        // screen still records the pushed bias `extra` and pops a fixed `Place`
        // per hint, so the push contract (bias + which field) stays under test.
        // The screen's own blocking branch is covered by the negative-control
        // pair in `location_search_screen_test.dart`.
        if (addStopResults.isNotEmpty ||
            pickupResult != null ||
            destinationResult != null)
          GoRoute(
            path: '/location-search',
            builder: (_, state) {
              final extra =
                  (state.extra as Map?)?.cast<String, dynamic>() ?? {};
              searchPushes?.add(extra);
              final hint = extra['hint'] as String?;
              final Place? result = hint == 'Add a stop'
                  ? (stopQueue.isNotEmpty ? stopQueue.removeAt(0) : null)
                  : (hint == 'Pickup location' ||
                          hint == 'Enter pickup location')
                      ? pickupResult
                      : destinationResult;
              return Builder(
                builder: (context) {
                  WidgetsBinding.instance.addPostFrameCallback((_) {
                    if (context.mounted) context.pop<Place>(result);
                  });
                  return LocationSearchScreen(
                    hint: hint ?? 'Search destinations...',
                    lat: extra['lat'] as double?,
                    lng: extra['lng'] as double?,
                  );
                },
              );
            },
          ),
        // The post-book flow route, so completing a booking (which calls
        // `context.go('/driver-matching')`) has somewhere to land.
        GoRoute(
          path: '/driver-matching',
          builder: (_, _) => const Scaffold(body: Text('matching')),
        ),
      ],
    );
    addTearDown(router.dispose);
    return UncontrolledProviderScope(
      container: container,
      child: MaterialApp.router(routerConfig: router),
    );
  }

  /// Let the in-flight HTTP provider futures resolve (route preview, the live
  /// estimate quote, ride creation). Small positive pumps fire Dio's
  /// zero-duration timers without advancing anything else.
  Future<void> pumpRequests(WidgetTester tester) async {
    for (var i = 0; i < 8; i++) {
      await tester.pump(const Duration(milliseconds: 10));
    }
  }

  /// Mount the seeded home screen on a tall surface. The bottom sheet is 25% of
  /// the viewport, so the default 600 logical px would clip the price list out
  /// of the sheet's build window and make it unfindable.
  Future<void> pumpHome(
    WidgetTester tester, {
    Place? pickup,
    Place? destination,
    Place? pickupResult,
    Place? destinationResult,
    List<Place> addStopResults = const [],
    PickupMemory? pickupMemory,
    List<Map<String, dynamic>>? searchPushes,
    Size surface = const Size(800, 1600),
  }) async {
    tester.view.physicalSize = surface;
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      buildApp(
        pickup: pickup,
        destination: destination,
        pickupResult: pickupResult,
        destinationResult: destinationResult,
        addStopResults: addStopResults,
        pickupMemory: pickupMemory,
        searchPushes: searchPushes,
      ),
    );
    await pumpRequests(tester);
  }

  /// Mounts Home and pumps exactly one frame — no settling, so the first-frame
  /// panel state can be asserted (the content measure runs in a post-frame
  /// callback and only schedules the second frame).
  Future<void> pumpHomeOneFrame(
    WidgetTester tester, {
    Place? pickup,
    Place? destination,
    Place? pickupResult,
    Place? destinationResult,
    List<Place> addStopResults = const [],
    PickupMemory? pickupMemory,
    Size surface = const Size(800, 600),
  }) async {
    tester.view.physicalSize = surface;
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    await tester.pumpWidget(
      buildApp(
        pickup: pickup,
        destination: destination,
        pickupResult: pickupResult,
        destinationResult: destinationResult,
        addStopResults: addStopResults,
        pickupMemory: pickupMemory,
      ),
    );
  }

  /// Completes a pushed `/location-search` round trip: the stub pops in its
  /// first post-frame callback, so a handful of pumps dismisses the route and
  /// lets Home rebuild (and refetch prices) for the new itinerary.
  Future<void> pumpSearchReturn(WidgetTester tester) async {
    await tester.pump();
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 10));
    await pumpRequests(tester);
  }

  /// Whether the map is drawing a marker with [icon] anywhere.
  bool hasMarkerIcon(WidgetTester tester, IconData icon) {
    for (final element in find.byType(MarkerLayer).evaluate()) {
      final layer = element.widget as MarkerLayer;
      for (final marker in layer.markers) {
        final child = marker.child;
        if (child is Icon && child.icon == icon) return true;
      }
    }
    return false;
  }

  Polyline? drawnPolyline(WidgetTester tester) {
    final found = find.byType(PolylineLayer);
    if (found.evaluate().isEmpty) return null;
    final layer = tester.widget<PolylineLayer>(found);
    return layer.polylines.isEmpty ? null : layer.polylines.first;
  }

  Finder estimateCard(String vehicleType) =>
      find.byKey(ValueKey<String>('estimate-card-$vehicleType'));

  Finder confirmKey() => find.byKey(const ValueKey<String>('confirm-ride-button'));

  ElevatedButton confirmButton(WidgetTester tester) => tester.widget<ElevatedButton>(
        find.descendant(of: confirmKey(), matching: find.byType(ElevatedButton)),
      );

  /// Selects a tier through its card (scrolls it into the sheet's viewport
  /// first). Registration of the selection is observable through the expanded
  /// breakdown, which only the selected card renders.
  Future<void> tapEstimate(WidgetTester tester, String vehicleType) async {
    await tester.ensureVisible(estimateCard(vehicleType));
    await tester.pumpAndSettle();
    await tester.tap(estimateCard(vehicleType));
    await tester.pumpAndSettle();
  }

  // ---------------------------------------------------------------------------
  // The itinerary island + the drawer-as-price-surface layout.
  // ---------------------------------------------------------------------------

  testWidgets('the empty stub holds the itinerary island and no prices', (
    WidgetTester tester,
  ) async {
    await pumpHome(tester);

    // The itinerary is the floating island over the map, with the existing
    // single drawer toggle above it.
    final island = find.byKey(const ValueKey<String>('home-island'));
    expect(island, findsOneWidget);
    expect(find.byType(AppSidebarToggleButton), findsOneWidget);
    expect(
      find.descendant(of: island, matching: find.text('Pickup location')),
      findsOneWidget,
    );
    expect(
      find.descendant(of: island, matching: find.text('Where to?')),
      findsOneWidget,
    );

    // P2: with no destination the drawer is the empty stub — no stop editor,
    // no price list, no booking action.
    expect(find.byKey(const ValueKey<String>('add-stop-button')), findsNothing);
    expect(find.text('Choose a ride'), findsNothing);
    expect(estimateCard('sedan'), findsNothing);
    expect(confirmKey(), findsNothing);
  });

  testWidgets(
    'the island holds the ordered itinerary and the drawer holds the prices',
    (WidgetTester tester) async {
      await pumpHome(
        tester,
        pickup: pickupPlace,
        destination: destinationPlace,
        addStopResults: [stopPlace],
      );
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
      await pumpSearchReturn(tester);
      await tester.pumpAndSettle();

      final island = find.byKey(const ValueKey<String>('home-island'));
      expect(
        find.descendant(of: island, matching: find.text('Pickup Point')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: island, matching: find.text('Coffee Shop')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: island, matching: find.text('Dropoff Point')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: island, matching: find.text('Add stop')),
        findsOneWidget,
      );

      // Visit order top→bottom: pickup, stop, destination.
      final pickupY = tester.getTopLeft(
        find.descendant(of: island, matching: find.text('Pickup Point')),
      ).dy;
      final stopY = tester.getTopLeft(
        find.descendant(of: island, matching: find.text('Coffee Shop')),
      ).dy;
      final destinationY = tester.getTopLeft(
        find.descendant(of: island, matching: find.text('Dropoff Point')),
      ).dy;
      expect(pickupY, lessThan(stopY));
      expect(stopY, lessThan(destinationY));

      // The drawer is the price surface now: the cards live there and the
      // itinerary rows never do.
      final sheet = find.byType(DraggableScrollableSheet);
      expect(
        find.descendant(of: sheet, matching: find.text('Choose a ride')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: sheet, matching: estimateCard('sedan')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: sheet, matching: find.text('Dropoff Point')),
        findsNothing,
      );
    },
  );

  // ---------------------------------------------------------------------------
  // [map] route-failure honesty: the preview mirrors the active trip.
  // ---------------------------------------------------------------------------

  testWidgets('a 200 road route is drawn solid blue from the API geometry', (
    WidgetTester tester,
  ) async {
    dioAdapter.onGet(
      ApiEndpoints.navigationRoute,
      (server) => server.reply(200, routeBody(estimate: false)),
    );

    await pumpHome(tester, pickup: pickupPlace, destination: destinationPlace);

    final line = drawnPolyline(tester);
    expect(line, isNotNull);
    expect(line!.color, Colors.blue);
    expect(line.pattern, const StrokePattern.solid());
    // The API's midpoint, not the client's straight line.
    expect(line.points, hasLength(3));
    expect(line.points[1], const LatLng(9.934, -84.095));
    expect(find.textContaining('Estimated '), findsNothing);
    expect(find.text('Retry'), findsNothing);
  });

  testWidgets(
    'a 200 is_estimate is dashed from the API geometry and labeled "Estimated "',
    (WidgetTester tester) async {
      dioAdapter.onGet(
        ApiEndpoints.navigationRoute,
        (server) => server.reply(200, routeBody(estimate: true)),
      );

      await pumpHome(
        tester,
        pickup: pickupPlace,
        destination: destinationPlace,
      );

      final line = drawnPolyline(tester);
      expect(line, isNotNull);
      expect(line!.color, Colors.grey);
      expect(line.pattern, isNot(const StrokePattern.solid()));
      // The estimate keeps the API's geometry — never the client straight line.
      expect(line.points, hasLength(3));
      expect(line.points[1], const LatLng(9.934, -84.095));
      expect(find.textContaining('Estimated '), findsOneWidget);
    },
  );

  testWidgets(
    'a 500 route response draws nothing and surfaces message + Retry',
    (WidgetTester tester) async {
      dioAdapter.onGet(
        ApiEndpoints.navigationRoute,
        (server) => server.reply(500, {
          'error': {'code': 'INTERNAL', 'message': 'failed to calculate route'},
        }),
      );

      await pumpHome(
        tester,
        pickup: pickupPlace,
        destination: destinationPlace,
      );

      expect(
        drawnPolyline(tester),
        isNull,
        reason: 'an outage must not synthesize a straight line',
      );
      expect(find.text('failed to calculate route'), findsOneWidget);
      expect(find.text('Retry'), findsOneWidget);
    },
  );

  testWidgets(
    'a 422 route response draws nothing and surfaces message + Retry',
    (WidgetTester tester) async {
      dioAdapter.onGet(
        ApiEndpoints.navigationRoute,
        (server) => server.reply(422, {
          'error': {
            'code': 'VALIDATION_ERROR',
            'message': 'invalid coordinates',
          },
        }),
      );

      await pumpHome(
        tester,
        pickup: pickupPlace,
        destination: destinationPlace,
      );

      expect(drawnPolyline(tester), isNull);
      expect(find.text('invalid coordinates'), findsOneWidget);
      expect(find.text('Retry'), findsOneWidget);
    },
  );

  testWidgets(
    'a failed refresh keeps the previous road route, never a straight swap',
    (WidgetTester tester) async {
      var calls = 0;
      dioAdapter.onGet(
        ApiEndpoints.navigationRoute,
        (server) => server.replyCallback(200, (_) {
          calls++;
          if (calls == 1) return routeBody(estimate: false);
          // The refresh answers malformed: a failure, not a route.
          return {'polyline': <dynamic>[], 'is_estimate': false};
        }),
      );

      await pumpHome(
        tester,
        pickup: pickupPlace,
        destination: destinationPlace,
      );

      final before = drawnPolyline(tester);
      expect(before!.color, Colors.blue);
      expect(before.points, hasLength(3));

      // Refresh the same family instance; Riverpod keeps the previous value on
      // the resulting error (`copyWithPrevious`).
      container.invalidate(
        multiLegRouteProvider(
          const RoutePlan(
            fromLat: 9.9281,
            fromLng: -84.0907,
            toLat: 9.94,
            toLng: -84.10,
          ),
        ),
      );
      await pumpRequests(tester);

      final after = drawnPolyline(tester);
      expect(after, isNotNull, reason: 'the previous road route is retained');
      expect(after!.color, Colors.blue);
      expect(
        after.points,
        hasLength(3),
        reason: 'never a two-point straight-line swap',
      );
      expect(after.points[1], const LatLng(9.934, -84.095));
      expect(find.text('Retry'), findsOneWidget);
      expect(find.textContaining('No road route is available'), findsOneWidget);
    },
  );

  // ---------------------------------------------------------------------------
  // [multi] pre-booking stop list.
  // ---------------------------------------------------------------------------

  testWidgets(
    'adding a stop routes through /location-search and previews every leg',
    (WidgetTester tester) async {
      dioAdapter.onGet(
        ApiEndpoints.navigationRoute,
        (server) => server.replyCallback(200, legRouteBody),
      );

      await pumpHome(
        tester,
        pickup: pickupPlace,
        destination: destinationPlace,
        addStopResults: [stopPlace],
      );

      // Before any stop: one pickup→destination leg.
      expect(drawnPolyline(tester)!.points, hasLength(3));

      await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
      await pumpSearchReturn(tester);

      // The picked place lands in the ordered stop list.
      expect(find.text('Coffee Shop'), findsOneWidget);
      // pickup → stop → destination: two legs concatenated, sharing the stop.
      final line = drawnPolyline(tester);
      expect(line, isNotNull);
      expect(line!.points, hasLength(5));
      expect(line.points[2], const LatLng(9.934, -84.095));
      expect(line.points.last, const LatLng(9.94, -84.10));
    },
  );

  // ---------------------------------------------------------------------------
  // [fare] live price estimates on the itinerary.
  // ---------------------------------------------------------------------------

  testWidgets(
    'prices appear right after the destination is picked, no button tap',
    (WidgetTester tester) async {
      fakeLocation
        ..availability = LocationAvailability.granted
        ..position = testPosition(9.92, -84.08);
      final estimateRequests = <Map<String, dynamic>>[];
      dioAdapter.onPost(
        ApiEndpoints.priceEstimate,
        (server) => server.replyCallback(200, (options) {
          estimateRequests.add(Map<String, dynamic>.from(options.data as Map));
          return estimateBody();
        }),
        data: Matchers.any,
      );

      await pumpHome(tester, destinationResult: destinationPlace);

      expect(estimateRequests, isEmpty, reason: 'no destination picked yet');
      expect(find.byKey(const ValueKey<String>('estimate-card-sedan')),
          findsNothing);

      // Picking the destination is the only interaction: no Request Trip tap.
      await tester.tap(find.text('Where to?'));
      await pumpSearchReturn(tester);

      expect(find.text('Dropoff Point'), findsOneWidget);
      expect(estimateRequests, hasLength(1));
      expect(estimateRequests.single['dropoff_lat'], destinationPlace.lat);

      // All three tiers render with their totals...
      expect(estimateCard('sedan'), findsOneWidget);
      expect(estimateCard('suv'), findsOneWidget);
      expect(estimateCard('luxury'), findsOneWidget);
      expect(find.text('Choose a ride'), findsOneWidget);
      // ...the first (cheapest) tier is selected, so its breakdown is expanded.
      expect(
        find.descendant(
          of: estimateCard('sedan'),
          matching: find.text('USD8.50'),
        ),
        findsNWidgets(2),
      );
      expect(
        find.descendant(
          of: estimateCard('suv'),
          matching: find.text('USD12.40'),
        ),
        findsOneWidget,
      );
      expect(
        find.descendant(
          of: estimateCard('luxury'),
          matching: find.text('USD19.80'),
        ),
        findsOneWidget,
      );
      // The old two-tap path is gone.
      expect(find.text('Request Trip'), findsNothing);
      expect(find.text('Confirm Ride'), findsNothing);
      expect(find.widgetWithText(ElevatedButton, 'Confirm Sedan'), findsOneWidget);
    },
  );

  testWidgets(
    'the estimate POST body carries the itinerary on auto-fetch',
    (WidgetTester tester) async {
      final estimateRequests = <Map<String, dynamic>>[];
      dioAdapter.onPost(
        ApiEndpoints.priceEstimate,
        (server) => server.replyCallback(200, (options) {
          estimateRequests.add(Map<String, dynamic>.from(options.data as Map));
          return estimateBody();
        }),
        data: Matchers.any,
      );

      await pumpHome(
        tester,
        pickup: pickupPlace,
        destination: destinationPlace,
        addStopResults: [stopPlace],
      );
      await tester.pumpAndSettle();

      // Destination present + pickup: exactly one auto-fetch, no vehicle_type
      // (the endpoint returns every class in one call).
      expect(estimateRequests, hasLength(1));
      expect(estimateRequests.single, {
        'pickup_lat': pickupPlace.lat,
        'pickup_lng': pickupPlace.lng,
        'dropoff_lat': destinationPlace.lat,
        'dropoff_lng': destinationPlace.lng,
      });
      expect(
        estimateRequests.single.containsKey('vehicle_type'),
        isFalse,
        reason: 'the client asks for all tiers, never one',
      );

      // Adding a stop is a new itinerary → one more POST carrying the stop in
      // visit order.
      await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
      await pumpSearchReturn(tester);
      await tester.pumpAndSettle();

      expect(estimateRequests, hasLength(2));
      expect(estimateRequests.last, {
        'pickup_lat': pickupPlace.lat,
        'pickup_lng': pickupPlace.lng,
        'dropoff_lat': destinationPlace.lat,
        'dropoff_lng': destinationPlace.lng,
        'stops': [
          {
            'lat': stopPlace.lat,
            'lng': stopPlace.lng,
            'address': stopPlace.address,
          },
        ],
      });
    },
  );

  testWidgets('a stop edit refetches and the new total renders', (
    WidgetTester tester,
  ) async {
    var calls = 0;
    final estimateRequests = <Map<String, dynamic>>[];
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.replyCallback(200, (options) {
        estimateRequests.add(Map<String, dynamic>.from(options.data as Map));
        calls++;
        return calls == 1
            ? estimateBody()
            : estimateBody(
                sedanTotal: 15.25,
                suvTotal: 18.75,
                luxuryTotal: 26.5,
              );
      }),
      data: Matchers.any,
    );

    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
      addStopResults: [stopPlace, stopPlace2],
    );
    await tester.pumpAndSettle();

    // The initial quote is on screen (header + expanded Total for the selected
    // first tier).
    expect(find.text('USD8.50'), findsNWidgets(2));

    await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();

    expect(estimateRequests, hasLength(2));
    expect(find.text('USD15.25'), findsWidgets);
    expect(find.text('USD18.75'), findsOneWidget);
    expect(find.text('USD8.50'), findsNothing, reason: 'the quote was replaced');

    // The add affordance keeps working: a second stop is another POST whose
    // body carries both stops in order.
    await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();

    expect(estimateRequests, hasLength(3));
    expect(estimateRequests.last['stops'], [
      {'lat': stopPlace.lat, 'lng': stopPlace.lng, 'address': stopPlace.address},
      {
        'lat': stopPlace2.lat,
        'lng': stopPlace2.lng,
        'address': stopPlace2.address,
      },
    ]);
    expect(find.text('Coffee Shop'), findsOneWidget);
    expect(find.text('Second Stop'), findsOneWidget);
  });

  testWidgets('removing a stop issues exactly one estimate POST', (
    WidgetTester tester,
  ) async {
    final estimateRequests = <Map<String, dynamic>>[];
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.replyCallback(200, (options) {
        estimateRequests.add(Map<String, dynamic>.from(options.data as Map));
        return estimateBody();
      }),
      data: Matchers.any,
    );

    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
      addStopResults: [stopPlace],
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();
    expect(estimateRequests, hasLength(2));

    await tester.tap(find.byTooltip('Remove stop'));
    await tester.pumpAndSettle();

    expect(find.text('Coffee Shop'), findsNothing);
    // The itinerary lost its stop: exactly one refetch whose body has no
    // `stops` key at all (an empty list is omitted by the provider).
    expect(estimateRequests, hasLength(3));
    expect(estimateRequests.last, {
      'pickup_lat': pickupPlace.lat,
      'pickup_lng': pickupPlace.lng,
      'dropoff_lat': destinationPlace.lat,
      'dropoff_lng': destinationPlace.lng,
    });
  });

  testWidgets('reordering stops issues exactly one estimate POST in the new order', (
    WidgetTester tester,
  ) async {
    final estimateRequests = <Map<String, dynamic>>[];
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.replyCallback(200, (options) {
        estimateRequests.add(Map<String, dynamic>.from(options.data as Map));
        return estimateBody();
      }),
      data: Matchers.any,
    );

    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
      addStopResults: [stopPlace, stopPlace2],
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();
    expect(estimateRequests, hasLength(3));

    // Drag the first row's handle below the second: array position is the
    // visit order the API prices. A timed drag is the reorderable-list pattern
    // (the immediate drag recognizer needs the pointer to travel while live).
    await tester.timedDrag(
      find.byIcon(Icons.drag_handle).first,
      const Offset(0, 90),
      const Duration(milliseconds: 400),
    );
    await tester.pumpAndSettle();

    expect(estimateRequests, hasLength(4));
    expect(estimateRequests.last, {
      'pickup_lat': pickupPlace.lat,
      'pickup_lng': pickupPlace.lng,
      'dropoff_lat': destinationPlace.lat,
      'dropoff_lng': destinationPlace.lng,
      'stops': [
        {
          'lat': stopPlace2.lat,
          'lng': stopPlace2.lng,
          'address': stopPlace2.address,
        },
        {
          'lat': stopPlace.lat,
          'lng': stopPlace.lng,
          'address': stopPlace.address,
        },
      ],
    });
  });

  testWidgets('the selected tier survives a refetch', (
    WidgetTester tester,
  ) async {
    var calls = 0;
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.replyCallback(200, (_) {
        calls++;
        return calls == 1
            ? estimateBody()
            : estimateBody(
                sedanTotal: 15.25,
                suvTotal: 18.75,
                luxuryTotal: 26.5,
              );
      }),
      data: Matchers.any,
    );

    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
      addStopResults: [stopPlace],
    );
    await tester.pumpAndSettle();

    await tapEstimate(tester, 'suv');

    // The selection is observable: only the SUV card shows the breakdown.
    expect(
      find.descendant(of: estimateCard('suv'), matching: find.text('Base fare')),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: estimateCard('sedan'),
        matching: find.text('Base fare'),
      ),
      findsNothing,
    );
    expect(find.widgetWithText(ElevatedButton, 'Confirm SUV'), findsOneWidget);

    // A stop edit refetches; the rider's tier must survive while it is still
    // offered.
    await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();

    expect(calls, 2);
    expect(
      find.descendant(of: estimateCard('suv'), matching: find.text('Base fare')),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: estimateCard('suv'),
        matching: find.text('USD18.75'),
      ),
      findsWidgets,
    );
    expect(
      find.descendant(
        of: estimateCard('sedan'),
        matching: find.text('Base fare'),
      ),
      findsNothing,
    );
    expect(find.widgetWithText(ElevatedButton, 'Confirm SUV'), findsOneWidget);
  });

  testWidgets('an estimate 500 shows the API message and disables confirm', (
    WidgetTester tester,
  ) async {
    var calls = 0;
    dioAdapter.onGet(
      ApiEndpoints.navigationRoute,
      (server) => server.reply(200, routeBody(estimate: false)),
    );
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.replyCallback(500, (_) {
        calls++;
        return {
          'error': {
            'code': 'INTERNAL',
            'message': 'failed to compute estimate',
          },
        };
      }),
      data: Matchers.any,
    );

    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
    );
    await tester.pumpAndSettle();

    expect(calls, 1);
    // The API's own sentence, never the raw exception.
    expect(find.text('failed to compute estimate'), findsOneWidget);
    expect(find.textContaining('Error fetching estimates'), findsNothing);
    // A fail-closed pricing outage would fail the booking too: no cards, no
    // enabled action, and no tier name in the label.
    expect(estimateCard('sedan'), findsNothing);
    expect(find.text('Confirm'), findsOneWidget);
    expect(confirmButton(tester).onPressed, isNull);

    // Retry re-issues the POST with the same itinerary.
    await tester.tap(find.text('Retry'));
    await pumpRequests(tester);

    expect(calls, 2);
    expect(find.text('failed to compute estimate'), findsOneWidget);
    expect(confirmButton(tester).onPressed, isNull);
  });

  testWidgets('the first quote shows the in-flight placeholder', (
    WidgetTester tester,
  ) async {
    final gate = Completer<void>();
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.replyCallbackAsync(200, (options) async {
        await gate.future;
        return estimateBody();
      }),
      data: Matchers.any,
    );

    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
    );

    // No previous quote to memoize: the drawer says it is working, keeps the
    // price list absent, and cannot book yet.
    expect(find.text('Finding prices…'), findsOneWidget);
    expect(estimateCard('sedan'), findsNothing);
    expect(find.text('Confirm'), findsOneWidget);
    expect(confirmButton(tester).onPressed, isNull);

    gate.complete();
    await tester.pumpAndSettle();

    expect(find.text('Finding prices…'), findsNothing);
    expect(estimateCard('sedan'), findsOneWidget);
    expect(confirmButton(tester).onPressed, isNotNull);
  });

  testWidgets('a quote failure without an API message shows the fallback copy', (
    WidgetTester tester,
  ) async {
    // A 2xx with an unparseable entry: the server cannot describe this, so
    // `apiErrorMessage(err, 'Could not fetch prices')` supplies the sentence.
    // (A transport error would carry Dio's own verbose message instead.)
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.reply(200, {
        'estimates': [
          {'vehicle_type': 'sedan', 'total': 'not-a-number'},
        ],
      }),
      data: Matchers.any,
    );

    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
    );
    await tester.pumpAndSettle();

    expect(find.text('Could not fetch prices'), findsOneWidget);
    expect(estimateCard('sedan'), findsNothing);
    expect(confirmButton(tester).onPressed, isNull);
  });

  testWidgets('the destination clear returns to the empty stub', (
    WidgetTester tester,
  ) async {
    final estimateRequests = <Map<String, dynamic>>[];
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.replyCallback(200, (options) {
        estimateRequests.add(Map<String, dynamic>.from(options.data as Map));
        return estimateBody();
      }),
      data: Matchers.any,
    );

    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
      addStopResults: [stopPlace],
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();

    expect(find.text('Coffee Shop'), findsOneWidget);
    expect(estimateCard('sedan'), findsOneWidget);
    expect(estimateRequests, hasLength(2));

    await tester.tap(
      find.byKey(const ValueKey<String>('destination-clear-button')),
    );
    await tester.pumpAndSettle();

    // Destination and stops are gone together: stops without a destination are
    // not an itinerary.
    expect(find.text('Dropoff Point'), findsNothing);
    expect(find.text('Where to?'), findsOneWidget);
    expect(find.text('Coffee Shop'), findsNothing);
    expect(find.byKey(const ValueKey<String>('add-stop-button')), findsNothing);

    // Back to the empty stub: no price list, no booking action, and nothing
    // left to price.
    expect(find.text('Choose a ride'), findsNothing);
    expect(estimateCard('sedan'), findsNothing);
    expect(confirmKey(), findsNothing);
    expect(estimateRequests, hasLength(2));
  });

  // ---------------------------------------------------------------------------
  // [location] manual pickup fallback.
  // ---------------------------------------------------------------------------

  testWidgets('denied location shows the notice and opens the manual search', (
    WidgetTester tester,
  ) async {
    fakeLocation
      ..availability = LocationAvailability.denied
      ..position = null;
    const manual = Place(
      id: 'manual',
      name: 'Manual Pickup',
      address: 'Somewhere Rd',
      lat: 9.95,
      lng: -84.05,
    );

    await pumpHome(tester, pickupResult: manual);

    expect(
      find.text(
        'Location is off. Enter a pickup location, or enable location.',
      ),
      findsOneWidget,
    );
    expect(find.text('Try again'), findsOneWidget);
    // A plain denial has no settings deep-link.
    expect(find.text('Open settings'), findsNothing);

    // The pickup field always opens the search, even with no device fix.
    await tester.tap(find.text('Pickup location'));
    await pumpSearchReturn(tester);

    expect(find.text('Manual Pickup'), findsOneWidget);
  });

  testWidgets('services off offers the location-settings action', (
    WidgetTester tester,
  ) async {
    fakeLocation
      ..availability = LocationAvailability.servicesDisabled
      ..position = null;

    await pumpHome(tester);

    expect(find.text('Open location settings'), findsOneWidget);
    expect(find.text('Try again'), findsOneWidget);
  });

  testWidgets('a permanent denial offers the app-settings action', (
    WidgetTester tester,
  ) async {
    fakeLocation
      ..availability = LocationAvailability.deniedPermanently
      ..position = null;

    await pumpHome(tester);

    expect(find.text('Open settings'), findsOneWidget);
  });

  testWidgets('a manual pickup drives the route leg and the estimate', (
    WidgetTester tester,
  ) async {
    fakeLocation
      ..availability = LocationAvailability.granted
      ..position = testPosition(9.92, -84.08);
    const manual = Place(
      id: 'manual',
      name: 'Manual Pickup',
      address: 'Somewhere Rd',
      lat: 9.95,
      lng: -84.05,
    );

    final routeRequests = <Map<String, dynamic>>[];
    dioAdapter.onGet(
      ApiEndpoints.navigationRoute,
      (server) => server.replyCallback(200, (options) {
        routeRequests.add(Map<String, dynamic>.from(options.queryParameters));
        return legRouteBody(options);
      }),
    );
    final estimateRequests = <Map<String, dynamic>>[];
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.replyCallback(200, (options) {
        estimateRequests.add(Map<String, dynamic>.from(options.data as Map));
        return estimateBody();
      }),
      data: Matchers.any,
    );

    await pumpHome(tester, destination: destinationPlace, pickupResult: manual);

    // The device fix is the initial origin (and it already prices the trip).
    expect(routeRequests.last['from_lat'], 9.92);
    expect(estimateRequests, hasLength(1));
    expect(estimateRequests.single, {
      'pickup_lat': 9.92,
      'pickup_lng': -84.08,
      'dropoff_lat': destinationPlace.lat,
      'dropoff_lng': destinationPlace.lng,
    });

    // Choosing a place overrides it for the preview and the next quote — no
    // Request Trip tap. A changed pickup is one itinerary edit, so exactly one
    // new POST.
    await tester.tap(find.text('Current location'));
    await pumpSearchReturn(tester);

    expect(find.text('Manual Pickup'), findsOneWidget);
    expect(routeRequests.last['from_lat'], manual.lat);
    expect(routeRequests.last['from_lng'], manual.lng);
    expect(estimateRequests, hasLength(2));
    expect(estimateRequests.last, {
      'pickup_lat': manual.lat,
      'pickup_lng': manual.lng,
      'dropoff_lat': destinationPlace.lat,
      'dropoff_lng': destinationPlace.lng,
    });
  });

  testWidgets('no device fix and no pickup fabricates nothing', (
    WidgetTester tester,
  ) async {
    fakeLocation
      ..availability = LocationAvailability.denied
      ..position = null;
    var routeCalls = 0;
    dioAdapter.onGet(
      ApiEndpoints.navigationRoute,
      (server) => server.replyCallback(200, (_) {
        routeCalls++;
        return routeBody(estimate: false);
      }),
    );
    var estimateCalls = 0;
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.replyCallback(200, (_) {
        estimateCalls++;
        return estimateBody();
      }),
      data: Matchers.any,
    );

    await pumpHome(tester, destination: destinationPlace);
    await tester.pumpAndSettle();

    // A destination exists, but no origin: no route, no device marker, no
    // estimate (there is no pickup to price from), and the search bias /
    // default center is never treated as a pickup.
    expect(routeCalls, 0);
    expect(estimateCalls, 0, reason: 'no pickup to price from');
    expect(hasMarkerIcon(tester, Icons.my_location), isFalse);
    expect(find.text('Pickup location'), findsOneWidget);
    expect(find.text('Add a pickup location to see prices'), findsOneWidget);
    expect(find.text('Confirm'), findsOneWidget);
    expect(confirmButton(tester).onPressed, isNull);
  });

  testWidgets('Use current location clears the manual pickup', (
    WidgetTester tester,
  ) async {
    fakeLocation
      ..availability = LocationAvailability.granted
      ..position = testPosition(9.92, -84.08);

    await pumpHome(tester, pickup: pickupPlace, destination: destinationPlace);

    expect(find.text('Pickup Point'), findsOneWidget);
    expect(find.text('Use current location'), findsOneWidget);

    await tester.tap(find.text('Use current location'));
    await pumpRequests(tester);

    expect(find.text('Current location'), findsOneWidget);
    expect(find.text('Pickup Point'), findsNothing);
    expect(find.text('Use current location'), findsNothing);
  });

  // ---------------------------------------------------------------------------
  // [trip] pickup recovery after a trip ends.
  // ---------------------------------------------------------------------------

  testWidgets('a cancelled trip restores the remembered pickup', (
    WidgetTester tester,
  ) async {
    fakeLocation
      ..availability = LocationAvailability.denied
      ..position = null;
    const restored = Place(
      id: 'restored',
      name: 'Restored Pickup',
      address: 'Old Rd',
      lat: 9.9281,
      lng: -84.0907,
    );
    container.read(pickupMemoryProvider.notifier)
      ..remember(restored)
      ..markReturning(restorePickup: true);

    await pumpHome(tester);

    expect(find.text('Restored Pickup'), findsOneWidget);
    // The pending intent is consumed exactly once.
    expect(container.read(pickupMemoryProvider).restoreOnHome, isNull);
  });

  testWidgets('a completed trip does not restore and clears the pickup', (
    WidgetTester tester,
  ) async {
    fakeLocation
      ..availability = LocationAvailability.denied
      ..position = null;
    const restored = Place(
      id: 'restored',
      name: 'Restored Pickup',
      address: 'Old Rd',
      lat: 9.96,
      lng: -84.02,
    );
    container.read(pickupMemoryProvider.notifier)
      ..remember(restored)
      ..markReturning(restorePickup: false);

    await pumpHome(tester);

    expect(find.text('Restored Pickup'), findsNothing);
    expect(find.text('Pickup location'), findsOneWidget);
    expect(container.read(pickupMemoryProvider).manualPickup, isNull);
    expect(container.read(pickupMemoryProvider).restoreOnHome, isNull);
  });

  testWidgets('the constructor pickupMemory override drives a restore', (
    WidgetTester tester,
  ) async {
    fakeLocation
      ..availability = LocationAvailability.granted
      ..position = null;
    const restored = Place(
      id: 'ctor',
      name: 'Ctor Pickup',
      address: 'Old Rd',
      lat: 9.9281,
      lng: -84.0907,
    );

    await pumpHome(
      tester,
      pickupMemory: const PickupMemory(
        manualPickup: restored,
        restoreOnHome: true,
      ),
    );

    expect(find.text('Ctor Pickup'), findsOneWidget);

    await tester.pumpWidget(const SizedBox());
  });

  // ---------------------------------------------------------------------------
  // Bug #19 — the widget-coverage holes the [location]/[trip] plans recorded.
  // ---------------------------------------------------------------------------

  testWidgets(
    'the permanent-denial Open settings action dispatches to the service',
    (WidgetTester tester) async {
      fakeLocation
        ..availability = LocationAvailability.deniedPermanently
        ..position = null;

      await pumpHome(tester);
      // The drawer settles at its measured content height on the frame after
      // mount; tapping mid-grow lands on a row that is still moving.
      await tester.pumpAndSettle();

      expect(find.text('Open settings'), findsOneWidget);
      await tester.tap(find.text('Open settings'));
      await tester.pump();

      expect(fakeLocation.openAppSettingsCalls, 1);
      expect(fakeLocation.openLocationSettingsCalls, 0);

      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'the services-off action dispatches to the location-settings service',
    (WidgetTester tester) async {
      fakeLocation
        ..availability = LocationAvailability.servicesDisabled
        ..position = null;

      await pumpHome(tester);
      await tester.pumpAndSettle();

      expect(find.text('Open location settings'), findsOneWidget);
      await tester.tap(find.text('Open location settings'));
      await tester.pump();

      expect(fakeLocation.openLocationSettingsCalls, 1);
      expect(fakeLocation.openAppSettingsCalls, 0);

      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets('a restored pickup drives the route leg with its own coordinates', (
    WidgetTester tester,
  ) async {
    // The restore path re-fits the camera, which makes flutter_map fetch tiles;
    // under `flutter_test` every HTTP request answers 400, so the image codec
    // reports a load failure. Those are unrelated to the route/estimate
    // contract this test pins, so they are filtered out.
    final originalOnError = FlutterError.onError;
    FlutterError.onError = (details) {
      if (details.library == 'image resource service') return;
      originalOnError?.call(details);
    };
    addTearDown(() => FlutterError.onError = originalOnError);

    fakeLocation
      ..availability = LocationAvailability.denied
      ..position = null;
    const restored = Place(
      id: 'restored',
      name: 'Restored Pickup',
      address: 'Old Rd',
      lat: 9.95,
      lng: -84.05,
    );
    final routeRequests = <Map<String, dynamic>>[];
    dioAdapter.onGet(
      ApiEndpoints.navigationRoute,
      (server) => server.replyCallback(200, (options) {
        routeRequests.add(Map<String, dynamic>.from(options.queryParameters));
        return legRouteBody(options);
      }),
    );
    final estimateRequests = <Map<String, dynamic>>[];
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.replyCallback(200, (options) {
        estimateRequests.add(Map<String, dynamic>.from(options.data as Map));
        return estimateBody();
      }),
      data: Matchers.any,
    );

    await pumpHome(
      tester,
      destination: destinationPlace,
      pickupMemory: const PickupMemory(
        manualPickup: restored,
        restoreOnHome: true,
      ),
    );

    // The restored name is shown AND the route leg + live quote start at the
    // restored pickup's coordinates — not the device fix or the destination.
    expect(find.text('Restored Pickup'), findsOneWidget);
    expect(routeRequests, isNotEmpty);
    expect(routeRequests.last['from_lat'], restored.lat);
    expect(routeRequests.last['from_lng'], restored.lng);
    expect(estimateRequests, hasLength(1));
    expect(estimateRequests.single['pickup_lat'], restored.lat);
    expect(estimateRequests.single['pickup_lng'], restored.lng);

    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('booking a trip remembers the pickup used (remember call-site)', (
    WidgetTester tester,
  ) async {
    fakeLocation
      ..availability = LocationAvailability.granted
      ..position = testPosition(9.92, -84.08);
    const manual = Place(
      id: 'manual',
      name: 'Manual Pickup',
      address: 'Somewhere Rd',
      lat: 9.95,
      lng: -84.05,
    );
    dioAdapter.onGet(
      ApiEndpoints.navigationRoute,
      (server) => server.replyCallback(200, legRouteBody),
    );
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.reply(200, estimateBody()),
      data: Matchers.any,
    );
    dioAdapter.onPost(
      ApiEndpoints.rides,
      (server) => server.reply(200, {
        'ride': {'id': 'ride-42', 'status': 'pending'},
      }),
      data: Matchers.any,
    );

    await pumpHome(tester, destination: destinationPlace, pickupResult: manual);

    // Choose the manual pickup, replacing the device fix.
    await tester.tap(find.text('Current location'));
    await pumpSearchReturn(tester);
    expect(find.text('Manual Pickup'), findsOneWidget);
    expect(container.read(pickupMemoryProvider).manualPickup, isNull);

    // Complete the booking: the drawer's Confirm triggers `_createRide`, which
    // is the `remember(_pickupLocation)` call-site.
    await tester.pumpAndSettle();
    await tester.ensureVisible(confirmKey());
    await tester.pumpAndSettle();
    await tester.tap(confirmKey());
    await tester.pumpAndSettle();

    expect(container.read(pickupMemoryProvider).manualPickup?.id, manual.id);

    await tester.pumpWidget(const SizedBox());
  });

  // ---------------------------------------------------------------------------
  // Bug #20 — destination/stop search with neither a device fix nor a manual
  // pickup. The `_searchBias()` center biases the request only; it is never
  // written into `_pickupLocation`/`_destination` or the booking.
  // ---------------------------------------------------------------------------

  testWidgets(
    'no fix and no pickup: the destination field opens the search with a bias',
    (WidgetTester tester) async {
      fakeLocation
        ..availability = LocationAvailability.denied
        ..position = null;
      final pushes = <Map<String, dynamic>>[];
      var estimateCalls = 0;
      dioAdapter.onPost(
        ApiEndpoints.priceEstimate,
        (server) => server.replyCallback(200, (_) {
          estimateCalls++;
          return estimateBody();
        }),
        data: Matchers.any,
      );

      await pumpHome(
        tester,
        destinationResult: destinationPlace,
        searchPushes: pushes,
      );

      // The field starts empty and the old blocking guard's snackbar is gone.
      expect(find.text('Where to?'), findsOneWidget);
      expect(find.text('Could not determine your location'), findsNothing);

      await tester.tap(find.text('Where to?'));
      await pumpSearchReturn(tester);

      // The search opened (not the old early-return) with a non-null bias, and
      // the picked place landed in the destination field.
      expect(pushes, hasLength(1));
      expect(pushes.single['hint'], 'Enter destination');
      expect(pushes.single['lat'], isNotNull);
      expect(pushes.single['lng'], isNotNull);
      expect(find.text('Dropoff Point'), findsOneWidget);

      // The bias is a search center only: no pickup was fabricated, so there is
      // nothing to price and the booking action stays disabled.
      expect(estimateCalls, 0);
      expect(find.text('Add a pickup location to see prices'), findsOneWidget);
      expect(confirmButton(tester).onPressed, isNull);

      await tester.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'no fix and no pickup: adding a stop opens the search with a bias',
    (WidgetTester tester) async {
      fakeLocation
        ..availability = LocationAvailability.denied
        ..position = null;
      final pushes = <Map<String, dynamic>>[];

      // A destination alone exposes the stop editor, even with no origin.
      await pumpHome(
        tester,
        destination: destinationPlace,
        addStopResults: [stopPlace],
        searchPushes: pushes,
      );

      expect(
        find.byKey(const ValueKey<String>('add-stop-button')),
        findsOneWidget,
      );

      await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
      await pumpSearchReturn(tester);

      // The stop search opened with a real bias and the picked stop landed in
      // the itinerary.
      expect(pushes, hasLength(1));
      expect(pushes.single['hint'], 'Add a stop');
      expect(pushes.single['lat'], isNotNull);
      expect(pushes.single['lng'], isNotNull);
      expect(find.text('Coffee Shop'), findsOneWidget);
    },
  );

  testWidgets(
    'selecting a destination with a device fix drives the route and estimate',
    (WidgetTester tester) async {
      fakeLocation
        ..availability = LocationAvailability.granted
        ..position = testPosition(9.92, -84.08);
      final routeRequests = <Map<String, dynamic>>[];
      dioAdapter.onGet(
        ApiEndpoints.navigationRoute,
        (server) => server.replyCallback(200, (options) {
          routeRequests.add(Map<String, dynamic>.from(options.queryParameters));
          return legRouteBody(options);
        }),
      );
      final estimateRequests = <Map<String, dynamic>>[];
      dioAdapter.onPost(
        ApiEndpoints.priceEstimate,
        (server) => server.replyCallback(200, (options) {
          estimateRequests.add(Map<String, dynamic>.from(options.data as Map));
          return estimateBody();
        }),
        data: Matchers.any,
      );

      await pumpHome(tester, destinationResult: destinationPlace);

      await tester.tap(find.text('Where to?'));
      await pumpSearchReturn(tester);

      // The picked destination is set and the preview leg ends at its coords.
      expect(find.text('Dropoff Point'), findsOneWidget);
      expect(routeRequests, isNotEmpty);
      expect(routeRequests.last['to_lat'], destinationPlace.lat);
      expect(routeRequests.last['to_lng'], destinationPlace.lng);

      // The live quote follows the same itinerary automatically.
      expect(estimateRequests, hasLength(1));
      expect(estimateRequests.single['dropoff_lat'], destinationPlace.lat);
      expect(estimateRequests.single['dropoff_lng'], destinationPlace.lng);
      expect(estimateRequests.single['pickup_lat'], 9.92);
    },
  );

  // ---------------------------------------------------------------------------
  // Booking end-to-end: the price list and its one confirm action book the
  // selected tier through the existing `_createRide` path.
  // ---------------------------------------------------------------------------

  testWidgets(
    'Confirm <tier> books the itinerary through POST /rides and navigates',
    (WidgetTester tester) async {
      fakeLocation
        ..availability = LocationAvailability.denied
        ..position = null;
      final rideRequests = <Map<String, dynamic>>[];
      final idempotencyKeys = <String?>[];
      final rideGate = Completer<void>();
      dioAdapter.onGet(
        ApiEndpoints.navigationRoute,
        (server) => server.replyCallback(200, legRouteBody),
      );
      dioAdapter.onPost(
        ApiEndpoints.rides,
        (server) => server.replyCallbackAsync(200, (options) async {
          rideRequests.add(Map<String, dynamic>.from(options.data as Map));
          idempotencyKeys.add(
            options.headers['Idempotency-Key'] as String?,
          );
          await rideGate.future;
          return {
            'ride': {'id': 'ride-42', 'status': 'pending'},
          };
        }),
        data: Matchers.any,
      );

      await pumpHome(
        tester,
        pickup: pickupPlace,
        destination: destinationPlace,
        addStopResults: [stopPlace],
      );
      await tester.pumpAndSettle();

      await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
      await pumpSearchReturn(tester);
      await tester.pumpAndSettle();

      // The drawer's single action names the selected tier.
      await tester.ensureVisible(confirmKey());
      await tester.pumpAndSettle();
      expect(find.widgetWithText(ElevatedButton, 'Confirm Sedan'), findsOneWidget);
      expect(confirmButton(tester).onPressed, isNotNull);

      await tester.tap(confirmKey());
      await pumpRequests(tester);

      // Booking in flight: the action is disabled so a second tap cannot create
      // a second ride.
      expect(rideRequests, hasLength(1));
      expect(confirmButton(tester).onPressed, isNull);

      rideGate.complete();
      await tester.pumpAndSettle();

      expect(rideRequests, hasLength(1));
      expect(rideRequests.single, {
        'pickup_lat': pickupPlace.lat,
        'pickup_lng': pickupPlace.lng,
        'pickup_address': pickupPlace.address,
        'dropoff_lat': destinationPlace.lat,
        'dropoff_lng': destinationPlace.lng,
        'dropoff_address': destinationPlace.address,
        'vehicle_type': 'sedan',
        'stops': [
          {
            'lat': stopPlace.lat,
            'lng': stopPlace.lng,
            'address': stopPlace.address,
          },
        ],
      });
      // LC-0: the booking carries an idempotency key so a retry replays instead
      // of duplicating the ride.
      expect(idempotencyKeys.single, isNotNull);
      expect(idempotencyKeys.single, isNotEmpty);
      expect(find.text('matching'), findsOneWidget);
    },
  );

  // ---------------------------------------------------------------------------
  // [home] resizable bottom panel (scroll-driven; no drag recognizer).
  // ---------------------------------------------------------------------------

  // A shorter surface than the tall default so the content-driven max is
  // actually above the initial 0.25 and the panel has room to grow.
  const resizeSurface = Size(800, 600);

  DraggableScrollableSheet sheetWidget(WidgetTester tester) => tester
      .widget<DraggableScrollableSheet>(find.byType(DraggableScrollableSheet));

  /// The booking sheet's own scroll view. The island has one too, so panel
  /// gestures must target the sheet's (dragging the island would do nothing).
  Finder sheetScrollView() => find.descendant(
        of: find.byType(DraggableScrollableSheet),
        matching: find.byType(SingleChildScrollView),
      );

  /// The sheet's current size as a fraction of the viewport.
  double sheetSize(WidgetTester tester) => tester
      .widget<FractionallySizedBox>(
        find.descendant(
          of: find.byType(DraggableScrollableSheet),
          matching: find.byType(FractionallySizedBox),
        ),
      )
      .heightFactor!;

  double mapHeight(WidgetTester tester) =>
      tester.getSize(find.byKey(const ValueKey<String>('home-map'))).height;

  /// The panel's resting size under the content-follow contract: the measured
  /// content fit, capped at 0.55. `initialChildSize` is the *remembered* opening
  /// size (the handle toggle's target), not where the panel comes to rest.
  double restingSize(WidgetTester tester) =>
      math.min(sheetWidget(tester).maxChildSize, 0.55);

  testWidgets(
    'scrolling the panel up reaches the content-driven max and shrinks the map',
    (WidgetTester tester) async {
      await pumpHome(
        tester,
        pickup: pickupPlace,
        destination: destinationPlace,
        surface: resizeSurface,
      );
      await tester.pumpAndSettle();

      final sheet = sheetWidget(tester);
      expect(sheet.snap, isTrue);
      expect(sheet.maxChildSize, lessThanOrEqualTo(0.9));
      expect(sheet.minChildSize, lessThan(sheet.initialChildSize));
      expect(sheet.initialChildSize, lessThan(sheet.maxChildSize));
      // The remembered opening size (the default 0.25) is only the handle
      // toggle's target now; the panel rests at the content fit capped at 0.55.
      expect(sheet.initialChildSize, closeTo(0.25, 0.001));
      final resting = restingSize(tester);
      expect(resting, greaterThan(sheet.initialChildSize));
      expect(sheetSize(tester), closeTo(resting, 0.01));

      final beforeMap = mapHeight(tester);
      expect(beforeMap, closeTo(600 * (1 - resting), 2));

      await tester.drag(sheetScrollView(), const Offset(0, -600));
      await tester.pumpAndSettle();

      final maxSheet = sheetWidget(tester).maxChildSize;
      expect(sheetSize(tester), closeTo(maxSheet, 0.01));
      expect(mapHeight(tester), lessThan(beforeMap));
      expect(mapHeight(tester), closeTo(600 * (1 - maxSheet), 2));
    },
  );

  testWidgets('the empty stub clamps a remembered-large panel down', (
    WidgetTester tester,
  ) async {
    // A remembered half-screen panel must not open a half-screen drawer that
    // holds only the handle: the max follows the (empty) content now.
    container.read(homePanelSizeProvider.notifier).state = 0.8;

    await pumpHome(tester, surface: resizeSurface);
    await tester.pumpAndSettle();

    final sheet = sheetWidget(tester);
    expect(sheet.snap, isTrue);
    expect(sheet.maxChildSize, lessThanOrEqualTo(0.9));
    expect(sheet.minChildSize, lessThan(sheet.maxChildSize));
    expect(
      sheet.maxChildSize,
      lessThan(0.3),
      reason: 'the empty stub measures to a handle-sized panel',
    );
    expect(sheet.initialChildSize, closeTo(sheet.maxChildSize, 0.001));
    expect(sheetSize(tester), closeTo(sheet.initialChildSize, 0.001));
    expect(mapHeight(tester), closeTo(600 * (1 - sheet.initialChildSize), 2));
    // The empty stub has no booking action at all.
    expect(confirmKey(), findsNothing);
  });

  testWidgets(
    'scrolling the panel down reaches handle-only min and lifts the FAB',
    (WidgetTester tester) async {
      await pumpHome(
        tester,
        pickup: pickupPlace,
        destination: destinationPlace,
        surface: resizeSurface,
      );
      await tester.pumpAndSettle();

      await tester.drag(sheetScrollView(), const Offset(0, 600));
      await tester.pumpAndSettle();

      final minSheet = sheetWidget(tester).minChildSize;
      expect(sheetSize(tester), closeTo(minSheet, 0.01));
      expect(mapHeight(tester), closeTo(600 * (1 - minSheet), 2));

      // The my-location control rides above the collapsed panel: its bottom edge
      // never dips below the panel's top.
      final fab = tester.getRect(find.byType(FloatingActionButton));
      final panel = tester.getRect(find.byType(AppBottomSheet));
      expect(fab.bottom, lessThanOrEqualTo(panel.top));
    },
  );

  testWidgets('a released drag snaps to the nearest snap point', (
    WidgetTester tester,
  ) async {
    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
      surface: resizeSurface,
    );
    await tester.pumpAndSettle();

    // Reach the content-driven max, then a small downward drag with no
    // velocity settles back to it — the nearest snap point (the resting content
    // fit is between the remembered opening and the max, so a released drag
    // always lands on one of the real snap points).
    await tester.drag(sheetScrollView(), const Offset(0, -600));
    await tester.pumpAndSettle();
    final maxSheet = sheetWidget(tester).maxChildSize;
    expect(sheetSize(tester), closeTo(maxSheet, 0.01));

    await tester.drag(sheetScrollView(), const Offset(0, 40));
    await tester.pumpAndSettle();
    expect(sheetSize(tester), closeTo(maxSheet, 0.01));

    // A drag well past the midpoint snaps down to the handle-only minimum.
    await tester.drag(sheetScrollView(), const Offset(0, 600));
    await tester.pumpAndSettle();
    final minSheet = sheetWidget(tester).minChildSize;
    expect(sheetSize(tester), closeTo(minSheet, 0.01));
  });

  testWidgets('the panel auto-expands once when the destination is picked', (
    WidgetTester tester,
  ) async {
    await pumpHome(
      tester,
      pickup: pickupPlace,
      destinationResult: destinationPlace,
      surface: resizeSurface,
    );
    await tester.pumpAndSettle();

    // The empty stub opens small (content-driven), not at the remembered 0.25
    // floor.
    final emptySize = sheetSize(tester);
    expect(emptySize, lessThan(0.25));

    await tester.tap(find.text('Where to?'));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();

    // The price list arrived and the drawer grew once to min(content, 0.55).
    expect(estimateCard('sedan'), findsOneWidget);
    expect(sheetSize(tester), greaterThan(emptySize + 0.1));
    expect(sheetSize(tester), closeTo(0.55, 0.02));
  });

  testWidgets('the island fades out when the drawer leaves no map to host it', (
    WidgetTester tester,
  ) async {
    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
      surface: resizeSurface,
    );
    await tester.pumpAndSettle();

    final island = find.byKey(const ValueKey<String>('home-island'));
    final opacity = find
        .ancestor(of: island, matching: find.byType(AnimatedOpacity))
        .first;
    final ignorePointer = find
        .ancestor(of: island, matching: find.byType(IgnorePointer))
        .first;

    expect(tester.widget<AnimatedOpacity>(opacity).opacity, 1);
    expect(tester.widget<IgnorePointer>(ignorePointer).ignoring, isFalse);

    // Growing the drawer to its max leaves a map sliver too short for the
    // island: it fades out and stops taking taps so it can never sit on the
    // drawer.
    await tester.drag(sheetScrollView(), const Offset(0, -600));
    await tester.pumpAndSettle();

    expect(tester.widget<AnimatedOpacity>(opacity).opacity, 0);
    expect(tester.widget<IgnorePointer>(ignorePointer).ignoring, isTrue);
  });

  testWidgets('the first frame is handle-only, never the remembered size', (
    WidgetTester tester,
  ) async {
    container.read(homePanelSizeProvider.notifier).state = 0.8;
    // The empty stub's tail is the async nearby-drivers chip, so it has to be
    // part of the settled content height.
    dioAdapter.onGet(
      ApiEndpoints.nearbyDrivers,
      (server) => server.reply(200, {
        'drivers': [
          {'driver_id': 'd1', 'lat': 9.9281, 'lng': -84.0907},
        ],
      }),
    );

    await pumpHomeOneFrame(tester, pickup: pickupPlace);

    // Frame 1: `_sheetMax` is still the "not measured" sentinel, so the panel is
    // the handle alone. A remembered 0.8 must never open a large empty drawer,
    // not even for one frame.
    final firstFrame = sheetWidget(tester);
    expect(sheetSize(tester), closeTo(firstFrame.minChildSize, 0.001));
    expect(
      firstFrame.maxChildSize,
      closeTo(firstFrame.minChildSize, 0.001),
    );
    expect(sheetSize(tester), lessThan(0.2));

    // The first content measure settles the panel at its own content height
    // (handle + nearby-drivers chip), not at the remembered 0.8.
    await tester.pumpAndSettle();
    final settled = sheetWidget(tester);
    final resting = math.min(settled.maxChildSize, 0.55);
    expect(resting, greaterThan(settled.minChildSize));
    expect(sheetSize(tester), closeTo(resting, 0.01));
    expect(sheetSize(tester), lessThan(0.3));
    expect(find.text('1 driver nearby'), findsOneWidget);
  });

  testWidgets(
    'the island keeps a 12 px gap above the drawer across sampled panel sizes',
    (WidgetTester tester) async {
      // 400 px is where the old 35 %-only gate failed: the chrome alone is
      // 64 px, so the map must keep max(140, 196) = 196 px — the drawer may only
      // rise to 0.51. The gesture below samples several panel sizes so both the
      // visible branch (12 px drawer gap on real geometry) and the hidden branch
      // (opacity + IgnorePointer) are exercised, not just one boundary point.
      await pumpHome(
        tester,
        pickup: pickupPlace,
        destination: destinationPlace,
        surface: const Size(800, 400),
      );
      await tester.pumpAndSettle();

      final island = find.byKey(const ValueKey<String>('home-island'));
      final opacity = find
          .ancestor(of: island, matching: find.byType(AnimatedOpacity))
          .first;
      final ignorePointer = find
          .ancestor(of: island, matching: find.byType(IgnorePointer))
          .first;

      // Collapse to the handle minimum: a released drag would snap, so every
      // boundary size below is held with one gesture.
      await tester.drag(sheetScrollView(), const Offset(0, 600));
      await tester.pumpAndSettle();
      expect(
        sheetSize(tester),
        closeTo(sheetWidget(tester).minChildSize, 0.01),
      );

      final gesture =
          await tester.startGesture(tester.getCenter(sheetScrollView()));

      Future<void> stepTo(double target) async {
        for (var i = 0; i < 300 && sheetSize(tester) < target; i++) {
          await gesture.moveBy(const Offset(0, -4));
          await tester.pump();
        }
      }

      // 0.35 is well inside the gate, 0.49 sits on the visible side, 0.51 is
      // the boundary and 0.52 is past it (400 * (1 - 0.52) = 192 < 196 px).
      for (final target in <double>[0.35, 0.49, 0.51, 0.52]) {
        await stepTo(target);

        final size = sheetSize(tester);
        expect(size, greaterThanOrEqualTo(target));
        expect(size, lessThan(target + 0.03));
        final mapPx = 400 * (1 - size);
        final visible = tester.widget<AnimatedOpacity>(opacity).opacity == 1;

        // Visibility is exactly the 196 px map gate: either side of the
        // boundary is asserted, so a gate that is too small or too large fails.
        expect(
          visible,
          mapPx >= 196,
          reason: 'at size=$size the map is ${mapPx}px',
        );

        if (visible) {
          final islandRect = tester.getRect(island);
          final drawerRect = tester.getRect(find.byType(AppBottomSheet));
          expect(islandRect.height, greaterThan(0));
          expect(
            islandRect.bottom,
            lessThanOrEqualTo(drawerRect.top - 12 + 0.01),
            reason:
                'at size=$size the visible island must keep 12 px above the '
                'drawer (island=${islandRect.bottom}, drawer=${drawerRect.top})',
          );
        } else {
          expect(tester.widget<IgnorePointer>(ignorePointer).ignoring, isTrue);
          expect(
            mapPx,
            lessThan(196),
            reason: 'a hidden island must be the short-map case',
          );
        }
      }

      await gesture.up();
      await tester.pumpAndSettle();
    },
  );

  testWidgets('the my-location FAB yields to the island so the clear stays tappable', (
    WidgetTester tester,
  ) async {
    // 800x600 is where the island's bottom edge reaches into the lifted FAB's
    // band at the pick's auto-expand: the island must win and the recenter
    // control must yield, or the ✕ tap lands on the FAB and recenters instead
    // of clearing the destination.
    await pumpHome(
      tester,
      pickup: pickupPlace,
      destinationResult: destinationPlace,
      addStopResults: [stopPlace],
      surface: resizeSurface,
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('Where to?'));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();

    // The state under test: the pick's auto-expanded drawer and an island tall
    // enough (destination + one stop) to reach the FAB's band.
    expect(sheetSize(tester), closeTo(0.55, 0.02));
    expect(find.text('Coffee Shop'), findsOneWidget);

    final fab = find.byType(FloatingActionButton);
    final fabOpacity = find
        .ancestor(of: fab, matching: find.byType(AnimatedOpacity))
        .first;
    final fabIgnorePointer = find
        .ancestor(of: fab, matching: find.byType(IgnorePointer))
        .first;
    final island = find.byKey(const ValueKey<String>('home-island'));
    final islandOpacity = find
        .ancestor(of: island, matching: find.byType(AnimatedOpacity))
        .first;

    expect(tester.widget<AnimatedOpacity>(islandOpacity).opacity, 1);
    // The collision is real: the card's bottom edge would reach into the FAB's
    // band, so the FAB is yielded — opacity 0 and hit-test disabled.
    final islandRect = tester.getRect(island);
    final fabRect = tester.getRect(fab);
    expect(
      islandRect.bottom,
      greaterThan(fabRect.top - 12),
      reason: 'this is the overlap the rule exists to resolve',
    );
    expect(tester.widget<AnimatedOpacity>(fabOpacity).opacity, 0);
    expect(tester.widget<IgnorePointer>(fabIgnorePointer).ignoring, isTrue);

    // Behavior level: with the FAB out of the way the ✕ is tappable and clears
    // the destination (before the rule it landed on the FAB and recentered).
    // The island scrolls internally at this size, so bring the row into view.
    await tester.ensureVisible(
      find.byKey(const ValueKey<String>('destination-clear-button')),
    );
    await tester.pumpAndSettle();
    final clearRect = tester.getRect(
      find.byKey(const ValueKey<String>('destination-clear-button')),
    );
    expect(
      tester.getRect(island).contains(clearRect.center),
      isTrue,
      reason: 'the ✕ must be inside the card (not clipped) before the tap',
    );

    await tester.tap(
      find.byKey(const ValueKey<String>('destination-clear-button')),
    );
    await tester.pumpAndSettle();

    // Cleared, not recentered: the empty stub is back.
    expect(find.text('Dropoff Point'), findsNothing);
    expect(find.text('Where to?'), findsOneWidget);
    expect(find.text('Coffee Shop'), findsNothing);
    expect(estimateCard('sedan'), findsNothing);
    expect(confirmKey(), findsNothing);

    // The stub clamps the drawer down, so the collision is gone and the FAB
    // returns — it is yielded only while the island needs the room.
    expect(tester.widget<AnimatedOpacity>(fabOpacity).opacity, 1);
    expect(tester.widget<IgnorePointer>(fabIgnorePointer).ignoring, isFalse);
    final restoredIsland = tester.getRect(island);
    final restoredFab = tester.getRect(fab);
    expect(
      restoredIsland.bottom,
      lessThanOrEqualTo(restoredFab.top - 12),
      reason: 'a visible FAB must keep 12 px of clearance below the island',
    );
  });

  testWidgets('the FAB yields on the mutation frame and returns once measured', (
    WidgetTester tester,
  ) async {
    // The handle-toggle target is the remembered size. 0.30 leaves the FAB's
    // band clear both with and without the stop, so the one-frame assertion
    // isolates the dirty-flag rule: the stale height would still fit, and only
    // the flag can yield the FAB on that frame.
    container.read(homePanelSizeProvider.notifier).state = 0.30;

    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
      addStopResults: [stopPlace],
      surface: resizeSurface,
    );
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();
    expect(find.text('Coffee Shop'), findsOneWidget);

    // The content-follow opened the drawer at 0.55; drop it to the remembered
    // 0.30 through the handle (a drag would snap to 0.25).
    Semantics handle() => tester
        .widgetList<Semantics>(find.byType(Semantics))
        .firstWhere(
          (widget) => widget.properties.label == 'Drag to resize booking panel',
        );
    handle().properties.onTap!();
    await tester.pumpAndSettle();
    handle().properties.onTap!();
    await tester.pumpAndSettle();
    expect(sheetSize(tester), closeTo(0.30, 0.01));

    final fab = find.byType(FloatingActionButton);
    final fabOpacity = find
        .ancestor(of: fab, matching: find.byType(AnimatedOpacity))
        .first;
    final fabIgnorePointer = find
        .ancestor(of: fab, matching: find.byType(IgnorePointer))
        .first;
    final island = find.byKey(const ValueKey<String>('home-island'));

    // Starting state: clear geometry, so the FAB is up and keeps its gap.
    expect(tester.widget<AnimatedOpacity>(fabOpacity).opacity, 1);
    expect(tester.widget<IgnorePointer>(fabIgnorePointer).ignoring, isFalse);
    expect(
      tester.getRect(island).bottom,
      lessThanOrEqualTo(tester.getRect(fab).top - 12),
    );

    // Remove the stop and pump exactly ONE frame: the island already shrank,
    // but `_islandHeight` still describes the taller card, so the dirty flag
    // must yield the FAB for this frame even though the stale height fits.
    await tester.tap(find.byTooltip('Remove stop'));
    await tester.pump();

    expect(find.text('Coffee Shop'), findsNothing);
    expect(tester.widget<AnimatedOpacity>(fabOpacity).opacity, 0);
    expect(tester.widget<IgnorePointer>(fabIgnorePointer).ignoring, isTrue);

    // The measure callback clears the flag. The smaller card is clear of the
    // FAB's band, so it must come back — a never-cleared flag would leave it
    // hidden here.
    await tester.pumpAndSettle();
    expect(tester.widget<AnimatedOpacity>(fabOpacity).opacity, 1);
    expect(tester.widget<IgnorePointer>(fabIgnorePointer).ignoring, isFalse);

    final settledIsland = tester.getRect(island);
    expect(
      settledIsland.bottom,
      lessThanOrEqualTo(tester.getRect(fab).top - 12),
      reason: 'a visible FAB keeps 12 px of clearance below the island',
    );
    expect(
      settledIsland.bottom,
      lessThanOrEqualTo(
        tester.getRect(find.byType(AppBottomSheet)).top - 12 + 0.01,
      ),
      reason: 'the island still clears the drawer by the 12 px margin',
    );
  });

  testWidgets('a manual resize suppresses the pick auto-expand', (
    WidgetTester tester,
  ) async {
    await pumpHome(
      tester,
      pickup: pickupPlace,
      destinationResult: destinationPlace,
      surface: resizeSurface,
    );
    await tester.pumpAndSettle();

    // The rider collapses the drawer by scrolling its list — the manual resize
    // this layout exposes.
    await tester.drag(sheetScrollView(), const Offset(0, 600));
    await tester.pumpAndSettle();
    final manualSize = sheetSize(tester);
    expect(manualSize, closeTo(sheetWidget(tester).minChildSize, 0.01));

    await tester.tap(find.text('Where to?'));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();

    // Prices arrived, but the rider's size wins: no automatic grow.
    expect(estimateCard('sedan'), findsOneWidget);
    expect(sheetSize(tester), closeTo(manualSize, 0.005));
  });

  testWidgets('the auto-expand fires once per pick, not on stop edits', (
    WidgetTester tester,
  ) async {
    // Tall surface: the island is never height-capped here, so the lifted
    // my-location FAB cannot sit over the destination row (see the report on
    // that separate, pre-existing FAB/island overlap on short screens).
    // The route preview is mocked so the drawer's info row keeps one height:
    // a loading→error transition is unrelated to the auto-expand under test.
    dioAdapter.onGet(
      ApiEndpoints.navigationRoute,
      (server) => server.replyCallback(200, legRouteBody),
    );
    await pumpHome(
      tester,
      pickup: pickupPlace,
      destinationResult: destinationPlace,
      addStopResults: [stopPlace],
    );
    await tester.pumpAndSettle();

    final emptySize = sheetSize(tester);
    await tester.tap(find.text('Where to?'));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();
    final expanded = sheetSize(tester);
    expect(expanded, closeTo(restingSize(tester), 0.02));
    expect(expanded, greaterThan(emptySize));

    // A stop edit must not move the panel again: the pick owned the one
    // automatic move of this booking.
    await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();
    expect(find.text('Coffee Shop'), findsOneWidget);
    expect(sheetSize(tester), closeTo(expanded, 0.01));

    // Clearing re-arms the one-shot, so the next pick expands again.
    await tester.tap(
      find.byKey(const ValueKey<String>('destination-clear-button')),
    );
    await tester.pumpAndSettle();
    expect(find.text('Dropoff Point'), findsNothing);
    final stubSize = sheetSize(tester);
    expect(stubSize, lessThan(expanded));

    await tester.tap(find.text('Where to?'));
    await pumpSearchReturn(tester);
    await tester.pumpAndSettle();
    expect(estimateCard('sedan'), findsOneWidget);
    expect(sheetSize(tester), closeTo(restingSize(tester), 0.02));
    expect(sheetSize(tester), greaterThan(stubSize));
  });

  testWidgets('the previous quote stays while the next one loads', (
    WidgetTester tester,
  ) async {
    final gate = Completer<void>();
    var calls = 0;
    dioAdapter.onPost(
      ApiEndpoints.priceEstimate,
      (server) => server.replyCallbackAsync(200, (options) async {
        calls++;
        if (calls == 1) return estimateBody();
        await gate.future;
        return estimateBody(
          sedanTotal: 15.25,
          suvTotal: 18.75,
          luxuryTotal: 26.5,
        );
      }),
      data: Matchers.any,
    );

    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
      addStopResults: [stopPlace],
    );
    await tester.pumpAndSettle();
    expect(find.text('USD8.50'), findsNWidgets(2));

    await tester.tap(find.byKey(const ValueKey<String>('add-stop-button')));
    await pumpSearchReturn(tester);

    // The second quote is parked in flight: the previous totals stay up, the
    // section shows its progress cue, and booking stays enabled (the server
    // re-prices at booking, so the quote is never the booked fare).
    expect(calls, 2);
    expect(find.text('USD8.50'), findsNWidgets(2));
    expect(find.text('USD15.25'), findsNothing);
    expect(
      find.descendant(
        of: find.byType(AppSectionHeader),
        matching: find.byType(CircularProgressIndicator),
      ),
      findsOneWidget,
    );
    expect(confirmButton(tester).onPressed, isNotNull);
    expect(find.widgetWithText(ElevatedButton, 'Confirm Sedan'), findsOneWidget);

    gate.complete();
    await tester.pumpAndSettle();

    expect(find.text('USD15.25'), findsWidgets);
    expect(find.text('USD8.50'), findsNothing);
    expect(
      find.descendant(
        of: find.byType(AppSectionHeader),
        matching: find.byType(CircularProgressIndicator),
      ),
      findsNothing,
    );
  });

  testWidgets('the keyboard inset pads the sheet without collapsing it', (
    WidgetTester tester,
  ) async {
    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
      surface: resizeSurface,
    );
    await tester.pumpAndSettle();
    final before = sheetSize(tester);

    tester.view.viewInsets = const FakeViewPadding(bottom: 200);
    addTearDown(tester.view.resetViewInsets);
    await tester.pump();
    await tester.pump();

    // A focused field being lifted does not shrink the panel.
    expect(sheetSize(tester), closeTo(before, 0.01));
    await tester.ensureVisible(confirmKey());
    await tester.pump();
    expect(confirmKey(), findsOneWidget);
  });

  testWidgets('the handle toggles the panel between min and opening size', (
    WidgetTester tester,
  ) async {
    await pumpHome(
      tester,
      pickup: pickupPlace,
      destination: destinationPlace,
      surface: resizeSurface,
    );
    await tester.pumpAndSettle();

    Semantics handle() => tester
        .widgetList<Semantics>(find.byType(Semantics))
        .firstWhere(
          (widget) => widget.properties.label == 'Drag to resize booking panel',
        );

    final sheet = sheetWidget(tester);
    expect(handle().properties.onTap, isNotNull);
    expect(handle().properties.value, 'Expanded');
    // The panel rests at the content fit, not at the remembered opening size.
    expect(sheetSize(tester), closeTo(restingSize(tester), 0.01));

    // Invoking the handle's accessible action collapses the panel to its
    // handle-only minimum.
    handle().properties.onTap!();
    await tester.pumpAndSettle();
    expect(handle().properties.value, 'Collapsed');
    expect(sheetSize(tester), closeTo(sheet.minChildSize, 0.01));

    // Invoking it again expands back to the remembered opening size.
    handle().properties.onTap!();
    await tester.pumpAndSettle();
    expect(handle().properties.value, 'Expanded');
    expect(sheet.initialChildSize, closeTo(0.25, 0.001));
    expect(sheetSize(tester), closeTo(0.25, 0.01));
  });
}