import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

/// Hands a destination to the platform's navigation app.
///
/// The app draws the route polyline but has no turn-by-turn guidance, and
/// building it is out of scope. Opening the driver's own maps app is what
/// drivers actually use for guidance, keeps the phone's existing habits (voice,
/// traffic, offline maps), and costs nothing to maintain.
///
/// Injectable so a widget test can assert the handoff — and the failure toast —
/// without touching a platform channel.
typedef NavigationLauncher = Future<bool> Function(Uri uri);

final navigationLauncherProvider = Provider<NavigationLauncher>(
  (ref) => (uri) => launchUrl(uri, mode: LaunchMode.externalApplication),
);

/// The deep link that starts driving navigation to [lat]/[lng].
///
/// Android gets the `google.navigation:` intent, which any installed navigation
/// app can claim and which opens straight into guidance; every other platform
/// gets the Maps URL, which the OS routes to its own maps app.
Uri navigationUri(double lat, double lng, {required bool isAndroid}) {
  final coordinates = '${lat.toStringAsFixed(6)},${lng.toStringAsFixed(6)}';
  if (isAndroid) {
    return Uri.parse('google.navigation:q=$coordinates&mode=d');
  }
  return Uri.parse(
    'https://www.google.com/maps/dir/?api=1'
    '&destination=$coordinates&travelmode=driving',
  );
}

/// Whether this build should offer the external handoff, per platform.
bool get navigatesViaAndroidIntent =>
    defaultTargetPlatform == TargetPlatform.android;
