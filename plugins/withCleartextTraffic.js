// Local Expo config plugin: the Maestro emulator flows talk to cmd/e2eserver over
// plain HTTP on 10.0.2.2:8099. Debug builds get this from Expo's debug manifest;
// release builds need it in the main manifest so the APK is self-contained and
// Maestro's `clearState: true` cannot lose a dev-server URL.
const { withAndroidManifest } = require('@expo/config-plugins');

function withCleartextTraffic(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;
    if (!Array.isArray(manifest.application)) {
      manifest.application = manifest.application ? [manifest.application] : [{}];
    }
    for (const application of manifest.application) {
      application.$ = application.$ || {};
      application.$['android:usesCleartextTraffic'] = 'true';
    }
    return modConfig;
  });
}

module.exports = withCleartextTraffic;
