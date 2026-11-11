import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:driver_app/features/trip/navigation_launcher.dart';

/// The external handoff is this app's only guidance path (there is no
/// turn-by-turn in the client), so the deep link it builds is a contract:
/// Android gets the navigation intent, everything else a Maps URL the OS can
/// route to its own maps app.
void main() {
  group('navigationUri', () {
    test('Android builds the google.navigation intent with driving mode', () {
      final uri = navigationUri(9.93, -84.08, isAndroid: true);

      expect(uri.toString(), startsWith('google.navigation:q='));
      expect(uri.toString(), contains('9.930000,-84.080000'));
      expect(uri.toString(), contains('mode=d'));
    });

    test('other platforms build a driving directions URL', () {
      final uri = navigationUri(9.93, -84.08, isAndroid: false);

      expect(uri.scheme, 'https');
      expect(uri.host, 'www.google.com');
      expect(uri.path, '/maps/dir/');
      expect(uri.queryParameters['destination'], '9.930000,-84.080000');
      expect(uri.queryParameters['travelmode'], 'driving');
      expect(uri.queryParameters['api'], '1');
    });

    test('negative coordinates survive the round trip', () {
      // Costa Rica is -84 lng: a formatter that dropped the minus would send
      // the driver to the wrong hemisphere.
      final uri = navigationUri(-9.5, -84.0833, isAndroid: true);

      expect(uri.toString(), contains('-9.500000,-84.083300'));
    });
  });

  group('navigatesViaAndroidIntent', () {
    test('follows the target platform', () {
      debugDefaultTargetPlatformOverride = TargetPlatform.android;
      addTearDown(() => debugDefaultTargetPlatformOverride = null);
      expect(navigatesViaAndroidIntent, isTrue);

      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      expect(navigatesViaAndroidIntent, isFalse);
    });
  });
}
