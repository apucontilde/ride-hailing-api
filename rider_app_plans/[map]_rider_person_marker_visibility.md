---
tag: map
depends_on: ["landed rider login map + shared marker contract (STATUS.md)"]
status: open
---

# Rider app: person marker visibility — remaining verification (partial)

> **Partial (2026-12-29).** Implementation landed and condensed in
> `rider_app_plans/STATUS.md` → Landed `[map]`: shared `@poc/mapkit` center/framing helpers include
> the `rider` point; rider web/native `MapView` include `rider` in center/framing/camera deps and
> render the accent-green icon-only person marker (`aria-label="You"`) with
> `rider-login-marker`/`rider-home-marker` selectors (native sibling accessibility anchor retained);
> login + Home scope only (matching/active-trip maps untouched); Home preserves
> pickup/dropoff/stops/driver/locator; story fixtures, contract/flows, unit/a11y tests and
> Playwright marker-centering coverage landed; targeted map/person tests 53/53 green.

## Remaining work

- Native Android manual login-map check on the Windows emulator host (`npm run test:android` /
  manual check) because story baselines do not exercise the MapLibre camera: confirm the person
  marker is visible at the default city and after a real location permission/fix, including the
  `rider-login-marker` accessibility anchor (`skills/rider-map/SKILL.md` Android testID caveat).
- Final adversarial landing review; then delete this plan file and remove its Open-plans row.

## Verification

- `npm run test:unit`, `npm run lint`, `npm run design:parity`, `npm run verify`; Android Maestro
  and manual login-map check on the native Windows emulator host.
