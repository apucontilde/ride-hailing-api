/**
 * UI regression — the *screens* of both apps, against the real API.
 *
 * The ride-offer spec proves a behaviour end to end. This one proves the other
 * half: every screen the apps ship still renders, with no console error and no
 * zero-size/off-screen semantics node. It runs the same stories as
 * `scripts/ui-regression.mjs`, one test per app, so a red run names the app and
 * the failing story instead of "UI regression failed".
 *
 * Cost model: each story prints one digest line. A screenshot is produced only
 * when the story fails — the suite's own report is the artifact, not nine PNGs
 * in a temp directory. That is why the assertion reads the digest and not the
 * image.
 *
 * Prerequisites: `npm run build:apps` (the apps must point at the e2e API on
 * :8099), which the Playwright `webServer` block then serves on :8091/:8092.
 */

import { expect, test } from '@playwright/test';
import { DRIVER_URL, RIDER_URL } from '../helpers';
import { formatSweep, runUiSweep } from '../ui-regression';

test.describe('UI regression — live app', () => {
  test('rider app screens render cleanly', async ({}, testInfo) => {
    const summary = runUiSweep({ app: 'rider', baseUrl: RIDER_URL });
    await testInfo.attach('ui-regression-rider.json', {
      body: JSON.stringify(summary, null, 2),
      contentType: 'application/json',
    });

    const failed = summary.stories.filter((s) => !s.ok || s.errors > 0 || s.issues > 0);
    expect(failed, formatSweep(summary)).toHaveLength(0);
  });

  test('driver app screens render cleanly', async ({}, testInfo) => {
    const summary = runUiSweep({ app: 'driver', baseUrl: DRIVER_URL });
    await testInfo.attach('ui-regression-driver.json', {
      body: JSON.stringify(summary, null, 2),
      contentType: 'application/json',
    });

    const failed = summary.stories.filter((s) => !s.ok || s.errors > 0 || s.issues > 0);
    expect(failed, formatSweep(summary)).toHaveLength(0);
  });
});
