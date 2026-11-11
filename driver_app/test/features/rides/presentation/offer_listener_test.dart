import 'package:dio/dio.dart';
import 'package:geolocator/geolocator.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:mocktail/mocktail.dart';
import 'package:ride_hailing_shared/ride_hailing_shared.dart';

import 'package:driver_app/core/api/endpoints.dart';
import 'package:driver_app/core/auth/auth_provider.dart';
import 'package:driver_app/core/location/location_service.dart';
import 'package:driver_app/core/network/websocket_service.dart';
import 'package:driver_app/core/network/ws_event.dart';
import 'package:driver_app/core/ride/ride_state_notifier.dart';
import 'package:driver_app/features/driver/model/driver_profile.dart';
import 'package:driver_app/features/home/presentation/home_screen.dart';
import 'package:driver_app/features/home/providers/availability_notifier.dart';
import 'package:driver_app/features/navigation/driver_shell.dart';
import 'package:driver_app/features/profile/presentation/profile_screen.dart';
import 'package:driver_app/features/rides/presentation/offer_sheet.dart';
import 'package:driver_app/features/trip/presentation/trip_screen.dart';

class MockApiClient extends Mock implements ApiClient {}

class MockDio extends Mock implements Dio {}

class MockDriverWebSocketService extends Mock
    implements DriverWebSocketService {}

/// No geolocator platform channel under flutter_test: the stream stays empty
/// and the permission request is already granted.
class FakeLocationService extends LocationService {
  FakeLocationService({
    required super.apiClient,
    required super.availabilityNotifier,
  }) : super(positionStreamProvider: () => const Stream<Position>.empty());

  @override
  Future<bool> requestPermission() async => true;
}

/// Where the offer sheet and the `/trip` entry are presented from.
///
/// They used to be owned by `HomeScreen`, which a `ShellRoute` unmounts as soon
/// as the driver opens another section — so an offer delivered to a driver
/// reading their history expired unseen. These cases pin the shell-resident
/// [`OfferListener`]: presentation is a property of the chrome every section
/// shares, not of one screen.
void main() {
  late MockApiClient mockApiClient;
  late MockDio mockDio;
  late RideStateNotifier rideState;
  late ProviderContainer container;

  const profile = DriverProfile(
    userId: 'd1',
    firstName: 'Ada',
    lastName: 'Lovelace',
    status: 'offline',
  );

  Response jsonResponse(Map<String, dynamic> data) => Response(
        requestOptions: RequestOptions(path: '/stub'),
        statusCode: 200,
        data: data,
      );

  /// `GET /driver/rides/:id` — the sheet's own detail fetch.
  void stubRideDetails(String rideId) {
    when(() => mockDio.get(ApiEndpoints.driverRideById(rideId))).thenAnswer(
      (_) async => jsonResponse({
        'ride': {
          'id': rideId,
          'rider_id': 'u1',
          'status': 'pending',
          'pickup_lat': 9.93,
          'pickup_lng': -84.08,
          'pickup_address': 'Central Park',
          'dropoff_lat': 9.95,
          'dropoff_lng': -84.1,
          'dropoff_address': 'Airport',
          'total_fare': 12.5,
          'fare_currency': 'USD',
        },
        'stops': [],
      }),
    );
  }

  void stubCommonDio() {
    // The launch restore is opt-in per test; by default there is no ride.
    when(() => mockDio.get(ApiEndpoints.driverRidesCurrent)).thenAnswer(
      (_) async => jsonResponse({'ride': null}),
    );
    // The held ride's own detail read (the trip layer loads the `stops`
    // sibling once per ride), so a pushed `/trip` settles deterministically.
    when(() => mockDio.get(ApiEndpoints.driverRideById('r1'))).thenAnswer(
      (_) async => jsonResponse({
        'ride': {
          'id': 'r1',
          'rider_id': 'u1',
          'status': 'accepted',
          'pickup_lat': 9.93,
          'pickup_lng': -84.08,
          'dropoff_lat': 9.95,
          'dropoff_lng': -84.1,
        },
        'stops': const [],
      }),
    );
    // The trip screen's route fetch and its itinerary, so a pushed `/trip`
    // settles without a missing stub. The matcher mirrors the production call:
    // `routeEstimate` passes query parameters and no cancel token.
    when(() => mockDio.get(
          ApiEndpoints.navigationRoute,
          queryParameters: any(named: 'queryParameters'),
        )).thenAnswer(
      (_) async => jsonResponse({
        'polyline': [
          {'lat': 9.93, 'lng': -84.08},
          {'lat': 9.95, 'lng': -84.1},
        ],
        'total_distance_m': 2100,
        'total_duration_s': 190,
        'is_estimate': true,
      }),
    );
    when(() => mockDio.get(
          ApiEndpoints.driverRatings,
          queryParameters: any(named: 'queryParameters'),
          cancelToken: any(named: 'cancelToken'),
        )).thenAnswer(
      (_) async => jsonResponse({
        'ratings': const [],
        'total': 0,
        'page': 1,
        'per_page': 50,
        'total_pages': 0,
      }),
    );
  }

  setUp(() {
    mockApiClient = MockApiClient();
    mockDio = MockDio();
    when(() => mockApiClient.dio).thenReturn(mockDio);
    stubCommonDio();
    final mockWs = MockDriverWebSocketService();
    when(() => mockWs.events).thenAnswer((_) => const Stream<WsEvent>.empty());
    rideState = RideStateNotifier(mockWs, apiClient: MockApiClient());

    container = ProviderContainer(
      overrides: [
        apiClientProvider.overrideWithValue(mockApiClient),
        rideStateProvider.overrideWith((ref) => rideState),
        driverProfileProvider.overrideWith((ref) => profile),
        appPermissionProvider.overrideWith(
          (ref) => const AppPermissionState(granted: true),
        ),
        mapTileLayerProvider.overrideWith((ref, config) => null),
        lastPositionProvider
            .overrideWith((ref) => const GeoPoint(9.93, -84.08)),
        locationServiceProvider.overrideWith(
          (ref) => FakeLocationService(
            apiClient: mockApiClient,
            availabilityNotifier: ref.read(availabilityProvider.notifier),
          ),
        ),
      ],
    );
    addTearDown(container.dispose);
  });

  void sendOffer(String rideId) {
    rideState.onWsEvent(
      WsEvent(type: WsEventType.offer, data: {'ride_id': rideId}),
    );
  }

  void holdRide({String status = 'accepted', String rideId = 'r1'}) {
    rideState.onWsEvent(
      WsEvent(
        type: WsEventType.updated,
        data: {
          'ride_id': rideId,
          'status': status,
          'pickup': {'lat': 9.93, 'lng': -84.08, 'address': 'Central Park'},
          'dropoff': {'lat': 9.95, 'lng': -84.1, 'address': 'Airport'},
        },
      ),
    );
  }

  /// Pumps the real shell for [section] — `/home` or `/profile` — so the
  /// listener is exercised exactly where production mounts it.
  Future<void> pumpSection(
    WidgetTester tester, {
    String section = '/home',
  }) async {
    final router = GoRouter(
      initialLocation: section,
      routes: [
        GoRoute(
          path: '/home',
          builder: (_, _) =>
              const DriverShell(location: '/home', child: HomeScreen()),
        ),
        GoRoute(
          path: '/profile',
          builder: (_, _) =>
              const DriverShell(location: '/profile', child: ProfileScreen()),
        ),
        GoRoute(path: '/trip', builder: (_, _) => const TripScreen()),
      ],
    );
    addTearDown(router.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pump();
    await tester.pump();
  }

  testWidgets(
    'an offer opens the sheet even when the profile cache says offline',
    (tester) async {
      // Regression: the sheet used to be gated on `driverProfileProvider`'s
      // `isOnline`, and the status toggle never wrote the new status back into
      // that cache — so a driver who had just gone online (correctly showing
      // "You're online" and a checked switch) silently dropped every offer the
      // websocket delivered, and it then expired after 30 s. The gate must read
      // the offer, not a cache that can be stale or not yet loaded.
      //
      // `profile` above is `status: 'offline'`, i.e. exactly that stale state.
      expect(container.read(driverProfileProvider)?.isOnline, isFalse);

      await pumpSection(tester);
      expect(find.byType(OfferSheet), findsNothing);

      stubRideDetails('r7');
      sendOffer('r7');
      await tester.pumpAndSettle();

      expect(find.byType(OfferSheet), findsOneWidget);
      expect(find.text('New Ride Offer'), findsOneWidget);

      // Withdraw the offer: `_onOffer` arms a 30 s expiry timer and flutter_test
      // fails the test if one is still pending when the tree is torn down.
      rideState.declineOffer();
      await tester.pumpAndSettle();
    },
  );

  testWidgets('an offer arriving on another section still presents the sheet', (
    tester,
  ) async {
    await pumpSection(tester, section: '/profile');
    // Sanity: the driver really is off Home.
    expect(find.byType(HomeScreen), findsNothing);
    expect(find.byType(ProfileScreen), findsOneWidget);

    stubRideDetails('r7');
    sendOffer('r7');
    await tester.pumpAndSettle();

    expect(find.byType(OfferSheet), findsOneWidget);

    // See above: cancel the outstanding 30 s expiry timer before teardown.
    rideState.declineOffer();
    await tester.pumpAndSettle();
  });

  testWidgets('holding a ride pushes /trip from another section', (
    tester,
  ) async {
    await pumpSection(tester, section: '/profile');

    holdRide();
    await tester.pumpAndSettle();

    expect(find.byType(TripScreen), findsOneWidget);
  });

  testWidgets('a later offer still opens after the first is withdrawn', (
    tester,
  ) async {
    await pumpSection(tester);

    stubRideDetails('r7');
    sendOffer('r7');
    await tester.pumpAndSettle();
    expect(find.byType(OfferSheet), findsOneWidget);

    // Dismiss the sheet, then let the offer go (declined, or the 30 s timer).
    Navigator.of(tester.element(find.byType(OfferSheet))).pop();
    await tester.pumpAndSettle();
    rideState.declineOffer();
    await tester.pumpAndSettle();
    expect(find.byType(OfferSheet), findsNothing);

    // The old latch was a bare bool cleared only in the sheet's `.then()`; a
    // driver who never saw the first offer would be shielded from the second
    // one forever. Keying it to the ride id releases it when the offer goes.
    stubRideDetails('r8');
    sendOffer('r8');
    await tester.pumpAndSettle();

    expect(find.byType(OfferSheet), findsOneWidget);

    // See above: cancel the outstanding 30 s expiry timer before teardown.
    rideState.declineOffer();
    await tester.pumpAndSettle();
  });

  testWidgets('a live offer is not dismissed by the barrier or back', (
    tester,
  ) async {
    await pumpSection(tester);

    stubRideDetails('r7');
    sendOffer('r7');
    await tester.pumpAndSettle();
    expect(find.byType(OfferSheet), findsOneWidget);

    // Barrier tap (top-left, outside the sheet) must not dismiss it.
    await tester.tapAt(const Offset(20, 20));
    await tester.pumpAndSettle();
    expect(find.byType(OfferSheet), findsOneWidget);

    // The system back gesture must not dismiss it either.
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byType(OfferSheet), findsOneWidget);

    // The explicit Decline is the only exit.
    await tester.tap(find.text('Decline'));
    await tester.pumpAndSettle();
    expect(find.byType(OfferSheet), findsNothing);
  });

  testWidgets('an offer is not presented while a ride is already held', (
    tester,
  ) async {
    await pumpSection(tester);
    holdRide();
    await tester.pumpAndSettle();
    expect(find.byType(TripScreen), findsOneWidget);

    // Dispatch does not exclude a driver who already holds a ride, so the
    // offer can arrive mid-trip. Presenting it would stack a sheet over
    // `/trip` and offer a second booking, so it stays parked (and expires on
    // the server's own 30 s window) until the ride is cleared.
    stubRideDetails('r7');
    sendOffer('r7');
    await tester.pumpAndSettle();

    expect(find.byType(OfferSheet), findsNothing);
    expect(rideState.state.offeredRideId, 'r7');

    rideState.declineOffer();
    await tester.pumpAndSettle();
  });
}
