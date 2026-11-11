import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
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
import 'package:driver_app/features/home/presentation/background_tracking_notice.dart';
import 'package:driver_app/features/home/presentation/home_screen.dart';
import 'package:driver_app/features/home/providers/availability_notifier.dart';
import 'package:driver_app/features/navigation/driver_shell.dart';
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

  setUp(() {
    mockApiClient = MockApiClient();
    mockDio = MockDio();
    when(() => mockApiClient.dio).thenReturn(mockDio);
    // The launch restore is opt-in per test; by default there is no ride.
    when(() => mockDio.get(ApiEndpoints.driverRidesCurrent)).thenAnswer(
      (_) async => Response(
        requestOptions: RequestOptions(path: ApiEndpoints.driverRidesCurrent),
        statusCode: 200,
        data: {'ride': null},
      ),
    );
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

  Future<void> pumpHome(WidgetTester tester) async {
    final router = GoRouter(
      initialLocation: '/home',
      routes: [
        // Home runs inside its real shell since bug #10: the screen is
        // body-only and the shell owns the Scaffold/AppBar/drawer.
        GoRoute(
          path: '/home',
          builder: (_, _) =>
              const DriverShell(location: '/home', child: HomeScreen()),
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

  testWidgets('stays home when no ride is held', (tester) async {
    await pumpHome(tester);

    expect(find.text('Offline'), findsOneWidget);
    expect(find.byType(AppBadge), findsOneWidget);
    expect(find.byKey(const Key('home-active-trip')), findsNothing);
    expect(find.text('Trip'), findsNothing);
  });

  testWidgets('pushes the trip screen once a ride is held', (tester) async {
    await pumpHome(tester);
    expect(find.text('Offline'), findsOneWidget);

    holdRide();
    await tester.pumpAndSettle();

    expect(find.byType(TripScreen), findsOneWidget);
    expect(find.text('Drive to the pickup'), findsOneWidget);
  });

  testWidgets('the Home-mount fallback restores a ride the bootstrap did not',
      (tester) async {
    // This mount happens without `SessionBootstrap.run()` (as in a standalone
    // widget test), so `restoreAttempted` is false and Home's own
    // `_restoreActiveTrip` fetches. In production the bootstrap owns the launch
    // restore and the login restore — see
    // `test/core/router/app_router_test.dart` for both production entry paths.
    when(() => mockDio.get(ApiEndpoints.driverRidesCurrent)).thenAnswer(
      (_) async => Response(
        requestOptions: RequestOptions(path: ApiEndpoints.driverRidesCurrent),
        statusCode: 200,
        data: {
          'ride': {
            'id': 'r9',
            'rider_id': 'u1',
            'status': 'in_progress',
            'pickup_lat': 9.93,
            'pickup_lng': -84.08,
            'dropoff_lat': 9.95,
            'dropoff_lng': -84.1,
          },
        },
      ),
    );

    await pumpHome(tester);
    await tester.pumpAndSettle();

    verify(() => mockDio.get(ApiEndpoints.driverRidesCurrent)).called(1);
    expect(rideState.state.currentRide!.id, 'r9');
    expect(find.byType(TripScreen), findsOneWidget);
    expect(find.text('Driving to the dropoff'), findsOneWidget);
  });

  testWidgets('a failed restore leaves the driver on home', (tester) async {
    when(
      () => mockDio.get(ApiEndpoints.driverRidesCurrent),
    ).thenThrow(DioException(requestOptions: RequestOptions(path: '/stub')));

    await pumpHome(tester);

    expect(rideState.state.currentRide, isNull);
    expect(find.byType(TripScreen), findsNothing);
    expect(find.text('Offline'), findsOneWidget);
  });

  testWidgets('the banner re-enters the trip without re-pushing in a loop', (
    tester,
  ) async {
    holdRide();
    await pumpHome(tester);
    await tester.pumpAndSettle();
    expect(find.byType(TripScreen), findsOneWidget);

    // Backing out mid-trip (the PopScope lets non-terminal trips pop) must
    // leave a way back in, and must not bounce the driver into /trip again.
    final navigator = tester.state<NavigatorState>(
      find.byType(Navigator).first,
    );
    navigator.pop();
    await tester.pumpAndSettle();

    expect(find.byType(HomeScreen), findsOneWidget);
    expect(find.byKey(const Key('home-active-trip')), findsOneWidget);
    expect(find.text('Active trip (accepted)'), findsOneWidget);
    await tester.pumpAndSettle();
    expect(find.byType(TripScreen), findsNothing);

    await tester.tap(find.byKey(const Key('home-active-trip')));
    await tester.pumpAndSettle();

    expect(find.byType(TripScreen), findsOneWidget);
  });

  testWidgets('the denial banner renders when permission is permanently denied', (
    tester,
  ) async {
    // Override the provider to simulate a permanent denial.
    final deniedContainer = ProviderContainer(
      overrides: [
        apiClientProvider.overrideWithValue(mockApiClient),
        rideStateProvider.overrideWith((ref) => rideState),
        driverProfileProvider.overrideWith((ref) => profile),
        appPermissionProvider.overrideWith(
          (ref) =>
              const AppPermissionState(granted: false, deniedPermanently: true),
        ),
        mapTileLayerProvider.overrideWith((ref, config) => null),
        locationServiceProvider.overrideWith(
          (ref) => FakeLocationService(
            apiClient: mockApiClient,
            availabilityNotifier: ref.read(availabilityProvider.notifier),
          ),
        ),
      ],
    );
    addTearDown(deniedContainer.dispose);

    final router = GoRouter(
      initialLocation: '/home',
      routes: [
        GoRoute(
          path: '/home',
          builder: (_, _) =>
              const DriverShell(location: '/home', child: HomeScreen()),
        ),
        GoRoute(path: '/trip', builder: (_, _) => const TripScreen()),
      ],
    );
    addTearDown(router.dispose);

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: deniedContainer,
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pump();
    await tester.pump();

    expect(
      find.text(
        'Location access denied. Turn it on in settings to receive ride offers.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('going online shows the background-tracking notice once',
      (tester) async {
    var opened = 0;
    when(
      () => mockDio.put(
        ApiEndpoints.driverMeStatus,
        data: any(named: 'data'),
      ),
    ).thenAnswer(
      (_) async => Response(
        requestOptions: RequestOptions(path: ApiEndpoints.driverMeStatus),
        statusCode: 200,
        data: {
          'driver': {
            'user_id': 'd1',
            'first_name': 'Ada',
            'last_name': 'Lovelace',
            'status': 'online',
          },
        },
      ),
    );

    final noticeContainer = ProviderContainer(
      overrides: [
        apiClientProvider.overrideWithValue(mockApiClient),
        rideStateProvider.overrideWith((ref) => rideState),
        driverProfileProvider.overrideWith((ref) => profile),
        appPermissionProvider.overrideWith(
          (ref) => const AppPermissionState(granted: true),
        ),
        mapTileLayerProvider.overrideWith((ref, config) => null),
        openAppSettingsProvider.overrideWithValue(() async {
          opened++;
          return true;
        }),
        locationServiceProvider.overrideWith(
          (ref) => FakeLocationService(
            apiClient: mockApiClient,
            availabilityNotifier: ref.read(availabilityProvider.notifier),
          ),
        ),
      ],
    );
    addTearDown(noticeContainer.dispose);

    final router = GoRouter(
      initialLocation: '/home',
      routes: [
        GoRoute(
          path: '/home',
          builder: (_, _) =>
              const DriverShell(location: '/home', child: HomeScreen()),
        ),
        GoRoute(path: '/trip', builder: (_, _) => const TripScreen()),
      ],
    );
    addTearDown(router.dispose);

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: noticeContainer,
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pump();
    await tester.pump();

    expect(
      find.byKey(const Key('background-tracking-notice')),
      findsNothing,
      reason: 'the notice is only shown once the driver goes online',
    );

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('background-tracking-notice')), findsOneWidget);
    await tester.tap(
      find.byKey(const Key('background-tracking-open-settings')),
    );
    await tester.pumpAndSettle();
    expect(opened, 1, reason: 'the settings deep-link must fire');
    expect(
      noticeContainer.read(backgroundTrackingNoticeShownProvider),
      isTrue,
      reason: 'the notice must not be shown again this session',
    );
  });

  testWidgets('the permanent-denial banner offers the settings deep-link',
      (tester) async {
    var opened = 0;
    final deniedContainer = ProviderContainer(
      overrides: [
        apiClientProvider.overrideWithValue(mockApiClient),
        rideStateProvider.overrideWith((ref) => rideState),
        driverProfileProvider.overrideWith((ref) => profile),
        appPermissionProvider.overrideWith(
          (ref) =>
              const AppPermissionState(granted: false, deniedPermanently: true),
        ),
        mapTileLayerProvider.overrideWith((ref, config) => null),
        openAppSettingsProvider.overrideWithValue(() async {
          opened++;
          return true;
        }),
        locationServiceProvider.overrideWith(
          (ref) => FakeLocationService(
            apiClient: mockApiClient,
            availabilityNotifier: ref.read(availabilityProvider.notifier),
          ),
        ),
      ],
    );
    addTearDown(deniedContainer.dispose);

    final router = GoRouter(
      initialLocation: '/home',
      routes: [
        GoRoute(
          path: '/home',
          builder: (_, _) =>
              const DriverShell(location: '/home', child: HomeScreen()),
        ),
        GoRoute(path: '/trip', builder: (_, _) => const TripScreen()),
      ],
    );
    addTearDown(router.dispose);

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: deniedContainer,
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pump();
    await tester.pump();

    await tester.tap(find.byKey(const Key('denied-open-settings')));
    await tester.pumpAndSettle();
    expect(opened, 1);
  });
}
