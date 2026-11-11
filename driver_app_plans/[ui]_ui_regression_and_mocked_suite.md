---
tag: ui
depends_on: []
status: open
---

# UI regression + mocked UI suite — driver app

## Goal

Close the driver app's UI coverage gap. There is currently **no driver UI
regression suite**: `e2e/specs/ride-offer.spec.ts` is a single integration story
(rider requests a ride → driver offers → real API), and `driver_app/test/` proves
widget trees but not browser rendering. This plan adds (a) a **mocked UI suite**
that renders every authenticated driver screen in a real browser with no API, and
(b) the **automatic agentic sweep** layered onto the live regression. Together
they cover the UI without paying for a live API on every visual check.

The harness is shared with the rider app — this plan covers the **driver**
stories, fixtures and live-screen registration; it does **not** duplicate
`ui-check.mjs`. The rider counterpart is
`rider_app_plans/[ui]_ui_regression_and_mocked_suite.md`; its verified mechanics
are the reference this plan mirrors with driver endpoints and screens.

This single plan owns both earlier requests — "mocked suite" and "agentic check"
— so there is one owner, one verification command, and no duplicate coverage.

## What exists today (2026-11-08)

| Piece | State | Note |
| --- | --- | --- |
| `e2e/specs/ride-offer.spec.ts` | live, tracked | Integration story only; has a rider-only `test.afterAll` sweep hook |
| `e2e/specs/ui-regression.spec.ts` | **untracked** | One test per app; runs the live sweep for rider **and** driver |
| `e2e/scripts/ui-check.mjs` | **untracked** | 597-line story runner: real Flutter web (Edge) → text digest + one screenshot |
| `e2e/scripts/ui-regression.mjs` | **untracked** | Sweep: runs an app's live stories, reduces each digest to one line |
| `e2e/ui-regression.ts` | **untracked** | Playwright-facing wrapper: `runUiSweep()` / `formatSweep()` |
| `e2e/ui-stories/*.json` | **untracked** | **25 stories** (17 rider, 8 driver) on disk |
| `e2e/ui-stories/fixtures/` | **untracked** | `_default.json` + 4 per-story rider fixtures; **no driver fixtures** |
| `driver_app/test/` | green | Per-screen widget tests (auth, home, profile, payout, trip, offer, history, vehicle, safety, settings) — no API |

`git status --porcelain e2e/` returns ` M e2e/specs/ride-offer.spec.ts` plus
`?? e2e/scripts/ui-check.mjs`, `?? e2e/scripts/ui-regression.mjs`,
`?? e2e/specs/ui-regression.spec.ts`, `?? e2e/ui-regression.ts` and
`?? e2e/ui-stories/` — the whole harness is untracked, so **committing it is a
step** (Implementation step 5), not a given.

The missing layer is the **authenticated driver** screens in a real browser
without the API. `ui-check` registers against a live API by default; `--mock`
removes that. The driver's eight stories are all live/register-based and there
are **no driver `-mock` variants yet**.

## Verified tooling state (2026-11-08, read from disk)

### `e2e/scripts/ui-check.mjs` (597 lines)

**Flags actually present** (`parseArgs`, `:85-106`): `--story`, `--build`,
`--mock`, `--live`, `--base-url`, `--headed`, `--json`, `--no-shot`, `--out`,
`--baseline`, `--fail-on-issues`, `--list`, `--timeout`. There is **no `--shot`
flag** — the default is a screenshot and `--no-shot` suppresses it (`--out`
names the path).

**`--live` vs `--mock`.** `--live` runs against an app someone else already
built and served (the e2e suite's `http-server` on :8091 driver / :8092 rider,
or a developer's own build): it **skips the build** (`:349`) and **skips the
mock routes** entirely (`:402`). Base URL resolution order (`:386-391`):
`--base-url` → story `url` → `UI_BASE_URL` → per-app default
(`defaultBaseFor`, `:379-382`: driver `http://127.0.0.1:8091`, rider
`http://127.0.0.1:8092`). `--mock` serves the local `build/web` on a free port
and seeds + stubs (below).

**`--mock` mechanics** (`:402-450`):
- **Auth seed.** `context.addInitScript` writes `localStorage.access_token` =
  `mock-access-token` and `localStorage.refresh_token` = `mock-refresh-token`
  before the app boots (`:405-413`); `AuthStorage` reads that web key, so
  `AppAuthController` opens authenticated and the cold-start `/me` probe runs
  against the fixtures. This is why the mocked suite needs no registration.
- **HTTP fixtures.** `page.route('**/api/v1/**', ...)` (`:419-429`) serves
  `e2e/ui-stories/fixtures/<story>.json` merged over `_default.json`. Lookup key
  is `` `${method} ${url.pathname}` `` — **pathname only, query string dropped**
  — and an unmatched call answers `{}` 200, so a screen never hangs on a missing
  endpoint.
- **Map-tile stub in BOTH modes** (`:436-442`): `**://tile.openstreetmap.org/**`
  → a base64 1×1 PNG, so a tile-CDN outage cannot read as our regression.
- **WebSocket stub only in `--mock`** (`:446-450`):
  `page.routeWebSocket('**/ws**', (ws) => { ws.onMessage(() => {}); })`. It
  **listens only** — it never sends — so the mocked suite cannot inject a
  `ride.offer` (see the blocked offer-sheet story below). A live run exercises
  the real socket.

**Step types** (`switch (step.type)`, `:464-509`): `tap`, `fill`, `wait`,
`waitFor`, `expect`, `shot`, `click`, `goto`, `reload`, `press`. Unknown types
throw. `tapText` targets semantics **leaf** nodes and clicks their bounding box;
`click {x,y}` exists as a coordinate fallback but coordinate clicks did not
reliably reach the Flutter gesture layer on the rider side — **prefer semantic
taps**.

**Story inheritance** (`loadStory`, `:321-333`): a story with an `extends` field
loads its base and concatenates `steps` and `expect`. The three driver stories
on disk (`driver-home`, `driver-profile`, `driver-earnings`) extend
`driver-authenticated`; cycles are detected.

**Digest fields** (`collectDigest`, `:226-300` + `:516-522`): `story`, `url`,
`title`, `viewport`, `nodes`, `errors`, `issues`, `texts`, `buttons`, `inputs`,
`scroll`; plus `shot` (when a screenshot was taken), `baseline` (with
`--baseline`) and `failure` (on a caught step/expect error). `--fail-on-issues`
exits 1 when `errors` or `issues` (zero-size or off-screen nodes) is non-empty;
a thrown step always exits 1 (`:596-597`).

**Fill race (shared helper fix).** `fillField` (`:206-224`) waits **120 ms**
after `fill` before reading the value back, and retries up to 3×. Playwright's
`fill` sets the DOM input while Flutter's `EditableText` can rebuild the mirror
a frame later and discard the value; an immediate read sees the value the app is
about to discard. Without the wait, registration forms intermittently submit
with an empty Phone or Password and the digest reports "Phone number is
required" while the form looks fine. **Any driver story that fills a form
inherits this from the helper — it is fixed once in `ui-check.mjs`, not per
story.**

### `e2e/scripts/ui-regression.mjs` (188 lines) — the sweep

Runs one app's **live** stories and reduces each digest to one line. Flags
(`:51-81`): `--app` (`rider`/`driver`), `--base-url`, `--stories a,b`,
`--fail-on-change`, `--update-baseline`, `--json`, `--no-shot`, `--timeout`.
Baselines live in `.tmp/ui/baselines/<story>.json`. Exit 1 on a failed story or,
with `--fail-on-change`, on digest drift.

The registered live stories (`LIVE_STORIES`, `:41-44`): rider `rider-home`,
`rider-history`, `rider-profile`; **driver `driver-home`, `driver-profile`,
`driver-earnings`**. Location search, driver matching, the active ride, the
driver offer sheet and the driver trip need a real booking (or a real places
provider) and stay with the ride-offer spec; the mocked suite covers their
layout without an API.

### `e2e/ui-regression.ts` (106 lines)

Playwright-facing wrapper exporting `runUiSweep(options)` and
`formatSweep(summary)`; `runUiSweep` returns the parsed summary even on a
non-zero exit, so a failed sweep is evidence rather than just an exit code.
`UiSweepOptions.app` is typed `'rider' | 'driver'`.

### Specs

- `e2e/specs/ui-regression.spec.ts` — **one test per app**; each attaches the
  summary JSON and asserts no failed story / errors / issues. **The driver
  sweep is already exercised here**, so the driver has a home in the live
  regression.
- `e2e/specs/ride-offer.spec.ts` — the rider-requests → driver-offers flow. Its
  `test.afterAll` (`:247-257`) runs the **rider** sweep automatically after the
  live flow and fails the run on any failing screen. **The driver equivalent is
  NOT hooked here** (see section 3): the driver flow already runs in the
  dedicated spec, but the ride-offer flow only sweeps the rider.

## Coverage matrix

| Layer | Needs API | Proves | Typical cost |
| --- | --- | --- | --- |
| Widget tests (`make flutter-test`) | no | widget tree, layout, interaction | ~1k tokens/run |
| Mocked UI suite (`ui-check --mock`) | **no** | real browser render, theme, overflow, hit targets | ~1.5k tokens/story (1 image) |
| Live UI regression (`ui-regression.mjs` / `ui-regression.spec.ts`) | yes | real browser + real API wiring, all screens in one bounded read | ~9 lines for 3 stories |
| Live e2e (`cd e2e && npm test`) | yes | integration behaviour end-to-end | ~2k tokens/story |

The mocked layer is the regression net. The live sweep is the integration
proof. Widget tests stay the cheapest check for auth screens and form logic.

## 1. Mocked UI suite (browser, no API)

`--mock` is already implemented in `e2e/scripts/ui-check.mjs` (verified above);
the driver work is **stories + fixtures**, not harness code — with one exception
(the offer sheet, below). The mechanics to rely on:

- **Auth seed.** `localStorage.access_token` opens the authenticated shell. The
  driver's cold-start probe is `GET /api/v1/driver/me`
  (`auth_provider.dart:42-46,92-97` ← `AppAuthController.checkAuth`): the response
  `driver` object seeds `driverProfileProvider`. A `{}` body still authenticates
  (`fetchMe` hardcodes `role: 'driver'`), but real field values are needed to
  assert the profile/name.
- **HTTP fixtures.** `page.route('**/api/v1/**', ...)` serves
  `fixtures/<story>.json` over `_default.json`, keyed `"METHOD /pathname"`.
  Fixtures must be copied from real responses — never hand-invented keys.
- **WebSocket stub.** `routeWebSocket` only has to keep the retry loop quiet; it
  does **not** inject messages. The three flow screens are therefore driven by
  fixtures (`/driver/rides/current`), except the offer sheet (blocked below).
- **No static-server change.** The build is served on a free port; `--mock` just
  skips the API dependency.

**Gotcha (shared).** `--mock` seeds auth, so **login / register /
forgot-password stories cannot run in mock mode** — the app boots straight to
the authenticated shell. On the driver that means `driver-login`,
`driver-register`, `driver-forgot-password` and the register-based
`driver-authenticated` base are **live-only**. The driver mock stories must be
**standalone** (`path: "/"`, seeded token) and must **not** extend
`driver-authenticated`.

### Mocked driver stories (8 created and passing as of 2026-03-02)

Verified green with `--fail-on-issues` (8/8, suite exit 0): `driver-home-mock`,
`driver-home-online-mock`, `driver-trip-mock`, `driver-profile-mock`,
`driver-earnings-mock`, `driver-settings-mock`, `driver-vehicle-mock`,
`driver-safety-mock`.

The five added 2026-03-02 (`driver-home-online`, `driver-trip`, `driver-settings`,
`driver-vehicle`, `driver-safety`) each have a story JSON plus a fixture where the
screen needs data (`driver-home-online-mock` → online `GET /driver/me`;
`driver-trip-mock` → accepted `rides/current` + `rides/:id` + route).

**Only `driver-offer-mock` remains**, and it stays blocked on WS injection (below).
The table documents each story's endpoints and fixture.

### Mocked driver stories (endpoint/fixture reference)

| Story | Screen | Endpoints the screen actually calls | Fixture |
| --- | --- | --- | --- |
| `driver-home-mock` | `/home` offline | `GET /driver/me` (bootstrap), `GET /driver/rides/current` (restore; `null`), `PUT /geo/driver/location` (location push), WS stub | `GET /driver/me` (offline) |
| `driver-home-online-mock` | `/home` online, waiting | same as above; profile `status: online` | `GET /driver/me` (online) |
| `driver-trip-mock` | `/trip` restored from an accepted ride | `GET /driver/rides/current` (non-null → bootstrap routes to `/trip`), `GET /driver/rides/:id` (stops), `GET /navigation/route` | `GET /driver/rides/current` + `GET /driver/rides/:id` + `GET /navigation/route` |
| `driver-profile-mock` | `/profile` via sidebar | none on mount beyond the bootstrap `GET /driver/me` (`PUT /driver/me` only on save) | `GET /driver/me` |
| `driver-earnings-mock` | `/rides-history` ("Ride history & earnings") via sidebar | `GET /driver/me/earnings`, `GET /driver/rides/history`, `GET /driver/ratings` | **yes** (3 keys) |
| `driver-settings-mock` | `/settings` via sidebar | none on mount (static rows) | `GET /driver/me` only |
| `driver-vehicle-mock` | `/vehicle` via sidebar | none — `vehicleFeatureEnabled=false` renders the static "Coming soon" (`vehicle_screen.dart:29-80`) | `GET /driver/me` only |
| `driver-safety-mock` | `/safety` from Settings → "Safety & support" | none on mount (SOS/feedback fire only on tap) | `GET /driver/me` only |
| `driver-offer-mock` | offer sheet | **WS `ride.offer`** + `GET /driver/rides/:id` + `GET /navigation/route` | **BLOCKED** — see below |

**`driver-earnings-mock` and `driver-rides-history-mock` are the same screen.**
Both are `/rides-history`; the earlier draft listed them separately. Use **one**
story that asserts the earnings card copy (`Available to withdraw` /
`Fares this month`) and, when a history fixture supplies rows, a ride tile
(`pickup → dropoff`). Do not mint a second story for the same route.

**Offer sheet is blocked on the harness.** The offer sheet opens only when
`rideStateProvider.offeredRideId != null`, which is set **exclusively** by the
WS `ride.offer` event (`ride_state_notifier.dart:114-127`); a `pending`
`GET /driver/rides/current` does **not** set it (adoptRide only sets
`currentRide`). The `--mock` WS stub never sends, so the offer sheet cannot be
rendered in mock mode until `ui-check.mjs` gains a story-driven WS injection
(e.g. a `wsInject` field that calls `ws.send(...)` from the story). Record it as
a harness gap; do not fake it with a coordinate click.

**Fixture keys** (prefix `/api/v1`, from `driver_app/lib/core/api/endpoints.dart`):

| Key | Shape |
| --- | --- |
| `GET /api/v1/driver/me` | `{"driver": {user_id, first_name, last_name, photo_url, status, onboarding_status, rating_summary}}` (`driver_profile.dart:25-35`) |
| `GET /api/v1/driver/rides/current` | `{"ride": null, "stops": []}` for home; a full `ride` object for `/trip` |
| `GET /api/v1/driver/rides/:id` | `{"ride": {...}, "stops": []}` |
| `GET /api/v1/driver/rides/history` | `{"rides": [...], "page": 1, "per_page": 20, "total": N, "total_pages": 1}` (`rides_repository.dart:225-242`) |
| `GET /api/v1/driver/me/earnings` | `{"earnings": {available_cents, pending_cents, withdrawn_cents, lifetime_cents, currency, month_total_cents, month_trips, completed_trips, months: []}}` (`driver_earnings.dart:68-89`) |
| `GET /api/v1/driver/ratings` | `{"ratings": [], "total": 0, "page": 1, "per_page": 20, "total_pages": 0}` |
| `GET /api/v1/navigation/route` | `{"polyline": [{lat,lng}...], "total_distance_m": ..., "total_duration_s": ...}` |
| `PUT /api/v1/geo/driver/location` | unmatched → `{}` 200 (the catch-all), so no fixture is required |

The existing `e2e/ui-stories/fixtures/_default.json` holds **rider keys only**.
Adding the driver bootstrap keys (`GET /api/v1/driver/me`,
`GET /api/v1/driver/rides/current`) to `_default.json` is additive and safe (the
rider stories ignore unknown keys); per-story fixtures then override where a
screen needs real data.

**Reaching authenticated screens is by tapping `Menu` first**, exactly like the
rider's `rider-history-mock` / `rider-profile-mock`: `tap {text:"Menu"}`, then
the section row. A direct `goto` to `/profile` is not reliable — while the
session bootstrap is unresolved every non-splash location is redirected to
`/splash` (`post_auth_route.dart:28-31`), so a deep link settles on `/home`.
`/trip` is reached by its fixture (an accepted `GET /driver/rides/current` make
the bootstrap route there, `app_bootstrap.dart:104-124` + `post_auth_route.dart:35-36`),
not by a deep link.

### Sidebar toggle accessibility (already correct on the driver)

`AppSidebarToggleButton` renders a bare `Icon`; the `tooltip: 'Menu'` argument
is what puts a label into the semantics tree, so `tap {text:"Menu"}` finds it.
`driver_app/lib/features/navigation/driver_shell.dart` now passes
`tooltip: 'Menu'` in **both** places — the home `leading` and the non-home
`actions` (verified in-file). Driver sidebar stories must tap **"Menu"** first,
exactly like the rider's. Without the tooltip only a coordinate `click {x,y}`
reaches it, and coordinate clicks did not reliably hit the Flutter gesture
layer.

### Settled empty-state bug pattern (checked on the driver)

The rider's `location_search_screen.dart` rendered "Start typing to search"
**only in the `loading` branch**, so once the provider settled to `data: []` the
screen showed nothing but "Back". Checked the driver screens for the same shape
— an empty-state placeholder that lives only in `loading`, invisible in a
screenshot and in the semantics tree:

- **No driver screen reproduces it.** `/rides-history` owns its empty state via
  `AppEmptyState` (`'No trips yet'`) in the settled branch
  (`rides_history_screen.dart:120-131`), not a loading-only placeholder.
- `/profile` shows a `CircularProgressIndicator` while `driver == null`
  (`profile_screen.dart:56-58`) — a spinner, not a settled blank; in mock mode
  the bootstrap fixture seeds the profile so it resolves.
- `/home`, `/settings`, `/vehicle` ("Coming soon"), `/safety` are static or
  seed-driven and have no such branch.

Record the audit; no driver fix is required unless a future story shows a blank
settled screen.

## 2. UI regression suite

The regression is the mocked layer, run as a gate:

```bash
node e2e/scripts/ui-check.mjs --story <story> --mock --fail-on-issues --json
```

`--fail-on-issues` exits 1 on `errors`, zero-size nodes or off-screen nodes. The
`expect` array in each story asserts the user-visible text. This catches layout
regressions the widget tests structurally cannot (canvas rendering, fonts,
overflow, hit targets).

## 3. Agentic sweep on the live regression — partly landed

The live sweep exists (`ui-regression.mjs` + `ui-regression.ts` +
`ui-regression.spec.ts`) and already runs **one test per app**, so the driver
screens are swept against the live API on every `npm test`. What is **not** yet
done is the driver hook on the **ride-offer flow**:

- `ride-offer.spec.ts`'s `test.afterAll` runs the **rider** sweep only
  (`runUiSweep({ app: 'rider', ... })`). The driver screens are swept by the
  dedicated `ui-regression.spec.ts` test, not by the ride-offer flow.
- **Where the driver sweep should live:** keep `ui-regression.spec.ts` as the
  driver's home (it already is). Optionally add a symmetric driver
  `test.afterAll` to `ride-offer.spec.ts` **only** if we want the driver screens
  swept on every ride-offer run too; if we do, it must attach the summary and
  assert zero failed stories, mirroring the rider hook, and must not mutate e2e
  state (`cmd/e2eserver` is in-memory, `workers: 1`).
- The **agentic check** reads the digest only; it opens a screenshot only when
  the digest reports `changed`, `issues` or `errors` (or a `failure`).
  `--fail-on-issues` makes the digest a pass/fail gate, so a clean structural run
  costs text tokens only.

## Token efficiency

1. **Digest first, image second.** Run with `--json` and read the digest; open a
   PNG **only** when the digest reports `changed`, `issues`, or `errors` (or a
   `failure`). A clean digest is the whole evidence for a clean screen.
2. **One screenshot per story, and only when it earns it.** The default is
   exactly one PNG; `--no-shot` for a structural-only check. During iteration
   run `--no-shot`; take a shot only for a screen the digest flagged.
3. **`--json` for machine consumption.** Parse `nodes`/`issues`/`errors`/`texts`
   instead of eyeballing the text digest when the output feeds a gate.
4. **Baseline for repeats.** `--baseline <png>` prints `unchanged` and costs no
   image tokens when nothing moved; the sweep's `--fail-on-change` /
   `--update-baseline` use `.tmp/ui/baselines/<story>.json` digests.
5. **Skip the browser for auth screens.** `driver_app/test/` already covers
   login/register/forgot-password widget trees; use `make flutter-test` (~1k
   tokens, no API) instead of a browser story. This also matches the `--mock`
   limitation that auth stories are live-only.
6. **One story per invocation while iterating.** A failed run still costs one
   digest; batching nine stories makes a single failure cost nine.
7. **Run `--list` once, then only the changed stories.** Never run the full live
   e2e suite (`cd e2e && npm test`) for a visual check.
8. **The sweep is the many-screen unit.** One `ui-regression.mjs --app driver`
   read is three lines; do not substitute three `ui-check` invocations.
9. **Register once, not per story.** The sweep caches one token per app per run
   and passes `--token` to every story; the base story's registration steps are
   skipped. This removes both the 429 throttle and the repeated API cost. For the
   driver the token is re-issued after promotion, because the pre-promotion token
   still carries the `rider` role.

## Verified state (2026-03-02, executed)

- **Driver mock suite: 8/8 pass** with `--fail-on-issues`, suite exit 0
  (`driver-home-mock`, `driver-home-online-mock`, `driver-trip-mock`,
  `driver-profile-mock`, `driver-earnings-mock`, `driver-settings-mock`,
  `driver-vehicle-mock`, `driver-safety-mock`). The trip story is a real restored
  trip — title "Trip", "Drive to the pickup", "Next".
- **Driver live sweep: 3/3 pass** against the real API on `:8091`
  (`driver-home`, `driver-profile`, `driver-earnings`), zero errors, zero issues,
  now with **one registration per run** (token reuse).
- **Driver auth stories pass**: `driver-login`, `driver-register`,
  `driver-authenticated` — all three run end to end against the live API,
  including the register → onboarding → home registration path.
- **Baselines exist**: `.tmp/ui/baselines/` holds 6 digests
  (`driver-home`, `driver-profile`, `driver-earnings`, `rider-home`,
  `rider-history`, `rider-profile`), so `--fail-on-change` is a live gate.

## Learned: merged AppBar titles are invisible to a leaf-only digest

Confirmed on the driver's `register` and `onboarding` screens. An `AppBar` with a
`leading` widget merges its title into the header semantics node whose only leaf
child is the leading button:

```text
{ leaf: false, text: "BackDrive With Us" }   <- header owns "Drive With Us"
{ leaf: true,  text: "Back" }                <- leading button only
```

The leaf-only digest therefore misses "Drive With Us" and "Become a Driver",
while `login` (no leading) keeps "Driver Log In". `ui-check.mjs` now computes
each node's **own text** (`textContent` minus nested semantics children) for
`waitForText` and the `texts` digest, so titles on leading-widget screens are
visible. Assert the real title in stories rather than substituting a button
label.

## Honest gaps (2026-03-02)

What is **not** claimed, because it was not observed:

- **~~The live sweep is rate-limited~~ — resolved 2026-03-02.** The sweep now
  registers **once per app per run** and seeds that token into every story
  (`--token`, which also skips the base story's registration steps). For the
  driver the token is re-issued after promotion, because the pre-promotion token
  still carries the `rider` role and 403s on `/driver/me`. The bounded throttle
  retry remains as a safety net for a genuinely cold account.
- **The driver live sweep is not hooked to the ride-offer flow.** It is
  registered (`LIVE_STORIES.driver`) and runs in `ui-regression.spec.ts`, but
  `ride-offer.spec.ts` only sweeps the rider (section 3).
- **~~`--fail-on-change` baselines were never created~~ — resolved 2026-03-02.**
  `.tmp/ui/baselines/` now holds 6 digests (created with `--update-baseline`), so
  `--fail-on-change` is an actual gate, not just a script capability.
- **~~`rider-register` live story still fails~~ — resolved 2026-03-02.** The
  validation text does reach the digest once the fill's settle delay and the
  own-text rule are in place; `rider-register` and `driver-register` now pass.
- **The offer sheet cannot be mocked** with the current WS stub (no injection).
- **~~`driver-earnings` (live) copy is suspect~~ — resolved 2026-03-02.** The
  sidebar row is **"Ride history & earnings"** and the AppBar title is **"Ride
  History"**; there is no "Earnings" node on `/rides-history`. The story now taps
  **"Ride history & earnings"** and asserts **"Withdraw"**, a real on-screen
  string — the sweep digest confirms "Ride History", "Withdraw", "No trips yet".
- **The harness is untracked**, so none of it is a landed artifact until
  committed.

Verified by observation in this pass: 8 driver mock stories on disk
(`driver-home`, `driver-home-online`, `driver-trip`, `driver-profile`,
`driver-earnings`, `driver-settings`, `driver-vehicle`, `driver-safety`), all
green; 3 driver live stories; 6 baselines. `driver-offer-mock` is the only
remaining mock story and stays blocked on WS injection.

## Implementation steps

Done 2026-03-02: driver bootstrap fixture keys; **8** driver mock stories created
and green (`driver-home`, `driver-home-online`, `driver-trip`, `driver-profile`,
`driver-earnings`, `driver-settings`, `driver-vehicle`, `driver-safety`); driver
live sweep 3/3 green; driver auth stories green; **token reuse landed** (one
registration per app per run, driver token re-issued after promotion); **6
baselines created** so `--fail-on-change` is live; sweep gained a throttle retry;
`ui:check`/`ui:regression` npm scripts added; STATUS.md updated; the digest's
merged-title fix landed.

Still open:

1. Add the `driver-offer-mock` story **only after** `ui-check.mjs` gains
   story-driven WS injection; otherwise leave it blocked and documented.
2. Decide the driver sweep home (section 3): keep `ui-regression.spec.ts` as-is,
   or add a symmetric driver `test.afterAll` to `ride-offer.spec.ts`. With token
   reuse the registration cost is gone, so the throttle argument against it no
   longer applies — the only cost left is ~3 stories × ~2k tokens per run.
3. Commit the harness — `e2e/scripts/ui-check.mjs`,
   `e2e/scripts/ui-regression.mjs`, `e2e/ui-regression.ts`,
   `e2e/specs/ui-regression.spec.ts` and `e2e/ui-stories/` are untracked.

## Acceptance

- [x] `--mock` renders the authenticated driver screens with **no API** — 8/8
      green (`--fail-on-issues`, suite exit 0); only the offer sheet is excluded.
- [x] `--fail-on-issues` is a clean pass/fail on every mocked driver story.
- [x] `--baseline` / `--fail-on-change` has baselines on disk (6 digests in
      `.tmp/ui/baselines/`); repeat runs compare against them.
- [ ] The driver live sweep runs (dedicated spec and/or ride-offer `afterAll`)
      and attaches the digest — the dedicated spec runs it; the ride-offer hook
      is still rider-only.
- [x] Token reuse: one registration per app per run, seeded into every story.
- [ ] Token cost per story: digest ≤ 1k, screenshot ≤ 1.5k.
- [ ] `make flutter-analyze` and `make flutter-test` stay green.
- [ ] No invented fixture keys — each fixture matches the real API shape.
- [ ] The harness is committed (currently untracked).

## Files

- `e2e/ui-stories/driver-*-mock.json` — 8 mocked driver stories (created).
- `e2e/ui-stories/fixtures/_default.json` — driver bootstrap keys (added).
- `e2e/ui-stories/fixtures/driver-*-mock.json` — per-screen fixtures (created:
  `driver-home-online-mock`, `driver-trip-mock`).
- `e2e/scripts/ui-check.mjs` — shared harness (untracked; WS injection needed
  for the offer sheet).
- `e2e/scripts/ui-regression.mjs` / `e2e/ui-regression.ts` /
  `e2e/specs/ui-regression.spec.ts` — the sweep (untracked).
- `e2e/specs/ride-offer.spec.ts` — optional driver `afterAll` hook.
- `driver_app_plans/STATUS.md` — Landed / Known bugs / Open plans.

## Verification

```bash
node e2e/scripts/ui-check.mjs --list
node e2e/scripts/ui-check.mjs --story driver-home-mock --mock --fail-on-issues --json
node e2e/scripts/ui-check.mjs --story driver-earnings-mock --mock --fail-on-issues
node e2e/scripts/ui-check.mjs --story driver-home-mock --mock --baseline .tmp/ui/driver-home.png
node e2e/scripts/ui-regression.mjs --app driver --base-url http://127.0.0.1:8091
node e2e/scripts/ui-regression.mjs --app driver --fail-on-change
cd e2e && npm test
```

(`cd e2e && npm run ui:check ...` is not valid until step 6 adds the script.)

## Notes

- The rider app has its own plan
  (`rider_app_plans/[ui]_ui_regression_and_mocked_suite.md`); it shares the
  `e2e/` harness and does not duplicate `ui-check.mjs`.
- `--mock` fixtures are a **visual** contract only. They do not prove the API
  integration; the live e2e suite / live sweep remains the integration proof.
- **Verified rider results (for scale, not a driver claim):** all 9 rider mock
  stories passed under `--mock --fail-on-issues --no-shot`;
  `rider-location-search-mock` asserts the placeholder then types "Mock" and
  asserts "Mock Plaza"; `rider-driver-matching-mock` asserts "Finding your
  driver..." and "Cancel request"; the live rider sweep passed for
  home/history/profile against the API on :8080 served at :8092.
- **Verified driver results:** all 8 driver mock stories passed under
  `--mock --fail-on-issues --no-shot` (suite exit 0); the live driver sweep
  passed 3/3 with one registration; the three driver auth stories passed live.

## Audit clarifications (driver-planner, 2026-11-08)

Verified against `driver_app/` + `shared/` code. These correct the first draft
of this plan and the three driver stories on disk; the endpoint/fixture tables
in section 1 are rewritten from these facts.

- **The sidebar row is `"Ride history & earnings"`, the AppBar is
  `"Ride History"`** — `driver_nav_items.dart` overrides
  `AppNavDestination.rideHistory`'s canonical `"Ride history"`, and
  `driver_shell.dart`'s `sectionTitles['/rides-history']` is `"Ride History"`.
  The live `driver-earnings` story's `expect ["Earnings"]` matches neither; it
  must assert the earnings card copy instead (`driver_app_plans` known bug to
  record if confirmed).
- **`/rides-history` is one screen for both "earnings" and "rides history"** (a
  single `RidesHistoryScreen`) and calls three endpoints on mount:
  `GET /driver/me/earnings`, `GET /driver/rides/history`, `GET /driver/ratings`
  (`rides_history_screen.dart:56-67`). The earlier plan's separate
  `driver-earnings-mock` and `driver-rides-history-mock` are the same route.
- **Availability is `PUT /driver/me/status`**, and the flip is written back into
  the shared `driverProfileProvider` cache (`availability_notifier.dart:74-113`)
  — the mocked `/home` gets its `Online`/`Offline` label from
  `GET /driver/me`'s `status`, not from a separate status endpoint.
- **The offer sheet is WS-driven, not fixture-driven.** `offeredRideId` is set
  only by the WS `ride.offer` event (`ride_state_notifier.dart:114-127`); a
  pending `current` ride does not open it. The `--mock` WS stub does not send,
  so the offer mock story is blocked on harness injection.
- **`/trip` is reached from `GET /driver/rides/current`** — the session
  bootstrap adopts a non-null ride and the router's one-shot restore routes to
  `/trip` (`app_bootstrap.dart:104-124`, `post_auth_route.dart:35-36`); a
  `null` ride keeps the driver on `/home`.
- **Auth key is `access_token`** (`shared/lib/src/auth/auth_storage.dart`, web
  backend → `window.localStorage`); the driver cold-start probe is
  `GET /api/v1/driver/me` (`auth_provider.dart:42-46,92-97`). A `{}` body still
  authenticates as a `driver` (`fetchMe` hardcodes the role), but a real body is
  needed to assert the profile.
- **`/vehicle` reads nothing while `vehicleFeatureEnabled` is `false`** — it
  renders the static `_ComingSoon` "Coming soon" (`vehicle_screen.dart:29-80`,
  `config.dart:14`); no `GET /driver/me/vehicle` fixture is needed.
- **Deep-linking a non-`/home` shell route is not reliable** — while the
  bootstrap is unresolved every non-splash location redirects to `/splash`
  (`post_auth_route.dart:28-31`), so a direct `goto` to `/profile` settles on
  `/home`. Reach screens through the sidebar (`tap "Menu"` → section).
