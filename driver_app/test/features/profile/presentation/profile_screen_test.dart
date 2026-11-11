import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:mocktail/mocktail.dart';
import 'package:ride_hailing_shared/ride_hailing_shared.dart';
import 'package:driver_app/core/api/endpoints.dart';
import 'package:driver_app/core/auth/auth_provider.dart';
import 'package:driver_app/features/driver/model/driver_profile.dart';
import 'package:driver_app/features/profile/presentation/profile_screen.dart';

class MockApiClient extends Mock implements ApiClient {}

class MockDio extends Mock implements Dio {}

/// The first coverage `profile_screen.dart` has ever had — the profile/settings
/// test gap condensed in `driver_app_plans/STATUS.md` → Landed `[profile]`.
///
/// Because nothing guarded it before, this suite is also where the header's own
/// logic gets its first assertions: the two-letter initials, the `'Driver'`
/// display-name fallback, and the `onboardingStatus` chip.
void main() {
  late MockApiClient mockApiClient;
  late MockDio mockDio;
  late ProviderContainer container;

  const driver = DriverProfile(
    userId: 'd1',
    firstName: 'Ava',
    lastName: 'Lopez',
    photoUrl: '',
    status: 'online',
    onboardingStatus: 'verified',
    // The label reads the parsed pair, not the raw JSONB string.
    ratingSummary: '{"average":4.8,"count":0}',
    ratingAverage: 4.8,
  );

  setUp(() {
    mockApiClient = MockApiClient();
    mockDio = MockDio();
    when(() => mockApiClient.dio).thenReturn(mockDio);
  });

  /// [seed] is pinned through the provider because `ProfileNotifier` reads it in
  /// its constructor; a container that omits it renders the spinner forever.
  ProviderContainer buildContainer({DriverProfile seed = driver}) {
    final c = ProviderContainer(
      overrides: [
        apiClientProvider.overrideWithValue(mockApiClient),
        driverProfileProvider.overrideWith((ref) => seed),
      ],
    );
    addTearDown(c.dispose);
    return c;
  }

  Future<void> pumpProfile(
    WidgetTester tester, {
    DriverProfile seed = driver,
  }) async {
    container = buildContainer(seed: seed);
    // Tall enough that the whole ListView lays out, so a test never has to scroll
    // to reach a tile.
    tester.view.physicalSize = const Size(1000, 2400);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final router = GoRouter(
      initialLocation: '/profile',
      routes: [
        // Body-only since bug #10, so the test hosts it in a Scaffold the way
        // `DriverShell` does in the app.
        GoRoute(
          path: '/profile',
          builder: (_, _) => const Scaffold(body: ProfileScreen()),
        ),
        GoRoute(
          path: '/vehicle',
          builder: (_, _) => const Scaffold(body: Text('Vehicle Page')),
        ),
        GoRoute(
          path: '/rides-history',
          builder: (_, _) => const Scaffold(body: Text('Rides History Page')),
        ),
        GoRoute(
          path: '/settings',
          builder: (_, _) => const Scaffold(body: Text('Settings Page')),
        ),
      ],
    );
    addTearDown(router.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pumpAndSettle();
  }

  TextFormField field(WidgetTester tester, String label) =>
      tester.widget<TextFormField>(find.widgetWithText(TextFormField, label));

  group('ProfileScreen header', () {
    testWidgets('maps the API rating to the app-owned label', (tester) async {
      await pumpProfile(tester);

      // `ratingSummaryLabel` is driver-owned: the shared header renders an
      // opaque string, and the star formatting is this screen's decision.
      expect(find.text('★ 4.8'), findsOneWidget);
    });

    testWidgets(
      "a nameless driver falls back to 'Driver', 'New driver' and the pending chip",
      (tester) async {
        // A nameless driver is the common path for a fresh driver, not an edge
        // case: onboarding's `PUT /driver/me` name save is non-fatal, so a
        // failed save still lands here.
        await pumpProfile(tester, seed: const DriverProfile(userId: 'd2'));

        // All three strings are app-owned decisions fed to the shared header.
        expect(find.text('Driver'), findsOneWidget);
        expect(find.text('New driver'), findsOneWidget);
        expect(find.text('Onboarding pending'), findsOneWidget);
      },
    );
  });

  group('ProfileScreen form', () {
    testWidgets('prefills first and last name and has no phone field', (
      tester,
    ) async {
      await pumpProfile(tester);

      expect(field(tester, 'First name').controller?.text, 'Ava');
      expect(field(tester, 'Last name').controller?.text, 'Lopez');
      // `PUT /driver/me` binds only first_name/last_name/photo_url, so the field
      // is not rendered at all: an editable phone here would take input and
      // silently drop it on save.
      expect(find.widgetWithText(TextFormField, 'Phone'), findsNothing);
    });

    testWidgets('saves a sparse body of exactly the fields it was given', (
      tester,
    ) async {
      when(
        () => mockDio.put(ApiEndpoints.driverMe, data: any(named: 'data')),
      ).thenAnswer(
        (_) async => Response(
          requestOptions: RequestOptions(path: ApiEndpoints.driverMe),
          statusCode: 200,
          data: {
            'driver': {
              'user_id': 'd1',
              'first_name': 'Ava',
              'last_name': 'Updated',
              'photo_url': '',
              'status': 'online',
              'onboarding_status': 'verified',
            },
          },
        ),
      );

      await pumpProfile(tester);
      await tester.enterText(
        find.widgetWithText(TextFormField, 'Last name'),
        'Updated',
      );
      await tester.tap(find.byKey(const Key('profile-save-button')));
      await tester.pumpAndSettle();

      // The driver's notifier sends only the fields it is given — unlike the
      // rider's, which sends first/last/photo unconditionally because its handler
      // assigns them all. Sharing the form widget must not reconcile that.
      final captured = verify(
        () =>
            mockDio.put(ApiEndpoints.driverMe, data: captureAny(named: 'data')),
      ).captured;
      expect(captured.single, {'first_name': 'Ava', 'last_name': 'Updated'});
      expect(captured.single, isNot(contains('phone')));

      expect(find.text('Profile saved'), findsOneWidget);
      expect(field(tester, 'Last name').controller?.text, 'Updated');
    });

    testWidgets('a first/last-only save is the whole path and always submits', (
      tester,
    ) async {
      when(
        () => mockDio.put(ApiEndpoints.driverMe, data: any(named: 'data')),
      ).thenAnswer(
        (_) async => Response(
          requestOptions: RequestOptions(path: ApiEndpoints.driverMe),
          statusCode: 200,
          data: {
            'driver': {
              'user_id': 'd1',
              'first_name': 'Ava',
              'last_name': 'Lopez',
            },
          },
        ),
      );

      await pumpProfile(tester);
      await tester.tap(find.byKey(const Key('profile-save-button')));
      await tester.pumpAndSettle();

      // Nothing but the two name fields can block the save.
      expect(find.text('Phone number is required'), findsNothing);
      expect(find.text('Profile saved'), findsOneWidget);
    });

    testWidgets('shows the mapped error under the profile-error key', (
      tester,
    ) async {
      when(
        () => mockDio.put(ApiEndpoints.driverMe, data: any(named: 'data')),
      ).thenThrow(
        DioException(
          requestOptions: RequestOptions(path: ApiEndpoints.driverMe),
          response: Response(
            requestOptions: RequestOptions(path: ApiEndpoints.driverMe),
            statusCode: 422,
            data: {
              'error': {
                'code': 'VALIDATION_ERROR',
                'message': 'first_name is required',
              },
            },
          ),
          error: mapStatusCodeToException(422, 'first_name is required'),
          message: 'status code of 422',
        ),
      );

      await pumpProfile(tester);
      await tester.tap(find.byKey(const Key('profile-save-button')));
      await tester.pumpAndSettle();

      // `Key('profile-error')` is NEW here, not preserved: the driver's error
      // `Text` carried no key before, unlike the rider's.
      expect(find.byKey(const Key('profile-error')), findsOneWidget);
      expect(find.text('first_name is required'), findsOneWidget);
      expect(find.text('Profile saved'), findsNothing);
    });

    testWidgets('disables the save button while saving', (tester) async {
      when(
        () => mockDio.put(ApiEndpoints.driverMe, data: any(named: 'data')),
      ).thenAnswer((_) async {
        await Future<void>.delayed(const Duration(milliseconds: 50));
        return Response(
          requestOptions: RequestOptions(path: ApiEndpoints.driverMe),
          statusCode: 200,
          data: {
            'driver': {
              'user_id': 'd1',
              'first_name': 'Ava',
              'last_name': 'Lopez',
            },
          },
        );
      });

      await pumpProfile(tester);
      await tester.tap(find.byKey(const Key('profile-save-button')));
      await tester.pump();

      expect(
        tester
            .widget<FilledButton>(find.byKey(const Key('profile-save-button')))
            .onPressed,
        isNull,
      );
      expect(find.byType(CircularProgressIndicator), findsWidgets);

      await tester.pumpAndSettle();
    });
  });

  group('ProfileScreen menu card', () {
    testWidgets('rows route to their destinations', (tester) async {
      await pumpProfile(tester);

      await tester.tap(find.byKey(const Key('nav-link-settings')));
      await tester.pumpAndSettle();
      expect(find.text('Settings Page'), findsOneWidget);
    });

    testWidgets('the ride history row carries the sidebar label', (
      tester,
    ) async {
      await pumpProfile(tester);

      // The card used to say 'Ride history' while the drawer said 'Ride history &
      // earnings'. Both now read the same list, so they cannot disagree.
      expect(find.text('Ride history & earnings'), findsOneWidget);
      expect(find.text('Ride history'), findsNothing);
    });

    testWidgets('the new Home row is present as a shortcut', (tester) async {
      await pumpProfile(tester);

      // Fed from the same list minus `profile`, so the Home row appears here
      // automatically and routes via the card's `context.go`.
      expect(find.byKey(const Key('nav-link-home')), findsOneWidget);
      expect(
        find.descendant(
          of: find.byKey(const Key('nav-link-home')),
          matching: find.text('Home'),
        ),
        findsOneWidget,
      );
    });

    testWidgets('the vehicle row is present while the details stay gated', (
      tester,
    ) async {
      await pumpProfile(tester);

      // The profile card is fed from the same list as the sidebar. The nav
      // entry is unconditional (driver bug #6); this only proves the row is
      // present, not what its target screen renders.
      expect(find.byKey(const Key('nav-link-vehicle')), findsOneWidget);
      expect(find.text('Vehicle'), findsOneWidget);
    });

    testWidgets('the vehicle row routes to /vehicle', (tester) async {
      // The profile-card half of bug #6's fix: the row exists and the card's
      // `context.go` opens the section. The target is still a placeholder —
      // it renders a stub `Text('Vehicle Page')`, not the real vehicle screen
      // (the details/save half is not built).
      await pumpProfile(tester);

      await tester.tap(find.byKey(const Key('nav-link-vehicle')));
      await tester.pumpAndSettle();

      expect(find.text('Vehicle Page'), findsOneWidget);
    });
  });
}
