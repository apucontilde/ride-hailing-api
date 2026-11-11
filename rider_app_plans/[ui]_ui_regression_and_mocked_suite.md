---
tag: ui
depends_on: []
status: open
---

# UI regression + mocked UI suite — rider app

## Goal

Close the rider app's UI coverage gap. `e2e/` historically held a single
integration story (rider requests → driver offers → real API), and
`rider_app/test/` proves widget trees but not browser rendering. This plan adds
(a) a **mocked UI suite** that renders every rider screen in a real browser with
no API, and (b) an **automatic agentic check** layered onto the existing live
regression. Together they cover the UI without paying for a live API on every
visual check.

Status of that (2026-11-09): **(a) is written and COMMITTED** — `e2e/scripts/ui-check.mjs`,
`e2e/ui-stories/` (33 stories) and the specs are tracked, so Implementation step 1 is
**done**. **(b) landed as `e2e/scripts/ui-regression.mjs` + `e2e/specs/ui-regression.spec.ts`**
(the live sweep with `--fail-on-change` baselines under `.tmp/ui/baselines/`). See "What
exists today" and "Honest gaps" below; the rider half now needs a refresh driven by the
2026-11-09 Home island wave (see that section).

This single plan owns both earlier requests — "mocked suite" and "agentic check"
— so there is one owner, one verification command, and no duplicate coverage.

## What exists today (2026-11-09)

| Piece | State | Note |
| --- | --- | --- |
| `e2e/specs/ride-offer.spec.ts` | live, tracked | Integration story + the agentic `test.afterAll` hook |
| `e2e/specs/ui-regression.spec.ts` + `e2e/ui-regression.ts` | tracked | The live sweep as a Playwright test (one per app) |
| `e2e/scripts/ui-check.mjs` | **tracked** | The story runner: real Flutter web (Edge) → text digest + one screenshot |
| `e2e/scripts/ui-regression.mjs` | **tracked** | The sweep: each LIVE story → one line; `--fail-on-change` / `--update-baseline` against `.tmp/ui/baselines/<story>.json` |
| `e2e/ui-stories/*.json` | **tracked** | **33 stories** (17 rider, 16 driver) |
| `e2e/ui-stories/fixtures/` | **tracked** | `_default.json` + 6 per-story fixtures |
| `rider_app/test/` | green | Per-screen widget tests (auth, home, active ride, profile, history) — no API |

`git status --porcelain e2e/` is clean: the harness is committed, so the earlier
"commit the harness" step is closed. Baselines are local-only digests under
`.tmp/ui/baselines/` (not tracked; a fresh clone starts with `changed` on every screen
until `--update-baseline` is run once).

The missing layer is the **authenticated** screens in a real browser without the
API. `ui-check` registers against a live API by default; `--mock` removes that.

## 2026-11-09 — rider Home island + live price drawer (the refresh this plan owns)

The rider fare wave (`[fare]_live_estimates_and_itinerary_islands.md`, landed 2026-11-09;
STATUS.md → Landed `[fare]`/`[home]`) restructured Home:

- pickup / ordered stops / destination moved out of the booking sheet into a **top-of-map island**
  (`home-island`; destination ✕ = `destination-clear-button`); `StopList` + `Add stop` unchanged;
- the drawer is now the **live price list** (`estimate-card-<vehicleType>`,
  `Confirm <displayName>` = `confirm-ride-button`), auto-fetching on every itinerary change, with an
  **empty stub** (handle + nearby-drivers chip) before a destination exists;
- the `Request Trip` button and the modal `RideEstimateSheet` are **deleted**.

Consequences for this harness (rider-side only; the driver stories are untouched) — **all executed
2026-11-09**:

1. **`rider-home` live baseline refreshed.** `node e2e/scripts/ui-regression.mjs --app rider
   --stories rider-home --base-url http://127.0.0.1:8092 --api-base http://127.0.0.1:8080
   --update-baseline` → `ok: true`, 0 errors, 0 issues, baseline written; the digest is now the island
   layout (`Pickup location\nCurrent location`, `Where to?`, handle `Collapsed`) with no
   `Request Trip`. A repeat **full** rider sweep (`--fail-on-change`) is `ok: true` with
   `changed: false` on all three live stories (home/history/profile).
2. **The nine mocked rider stories were re-run with `--fail-on-issues`: all green**, 0 errors and 0
   issues each (home, history, profile, settings, safety, payment, location-search, driver-matching,
   active-ride). The island broke neither the sidebar-navigated screens nor the search entry point.
3. **The new booking surface is covered** by `rider-home-mock`, which now drives
   `Where to?` → search → `Mock Plaza` → the live price list. New per-story fixture
   `e2e/ui-stories/fixtures/rider-home-mock.json` (`GET /api/v1/places/autocomplete`,
   `POST /api/v1/estimates/price` with all three classes, `GET /api/v1/navigation/route`), every key
   per `RIDER_API_GUIDE.md`. The digest proves: island rows + `Add stop` + `Clear destination`, the
   road-routed `1.8 km  •  ~2 min` row, `Choose a ride`, `Sedan` selected with its receipt breakdown,
   `SUV`/`Luxury` with their totals, and `Confirm Sedan`.
4. **The live integration spec drove the deleted buttons.** `e2e/specs/ride-offer.spec.ts`
   (`requestRide`) tapped `Request Trip` → `Choose a ride` → `Confirm Ride`; none of those exist now.
   Fixed to pick the destination → wait for `Confirm Sedan` → tap it. **Not run here:** that spec
   drives both apps and needs `npm run build:apps` + the e2eserver, and the driver app is concurrently
   under another workstream's edits — the live `npm test` run is the pending gate.

Everything else (auth, history, profile, payment, settings, safety, driver-matching, active-ride) is
layout-independent of this change and was proven by the re-run above.

## Verified tooling state (2026-11-08, read from disk)

### `e2e/scripts/ui-check.mjs` (569 lines)

**Flags actually present** (parsed in `parseArgs`, `:82-101`): `--story`,
`--build`, `--mock`, `--headed`, `--json`, `--no-shot`, `--out`, `--baseline`,
`--fail-on-issues`, `--list`, `--timeout`. There is **no `--shot` flag** — the
default is a screenshot and `--no-shot` suppresses it (`--out` names the path).
The digest field is `shot`.

**Step types** (`switch (step.type)`, `:436-481`): `tap`, `fill`, `wait`,
`waitFor`, `expect`, `shot`, `click`, `goto`, `reload`, `press`. Unknown types
throw.

**Story inheritance** (`loadStory`, `:312-324`): a story with an `extends` field
loads its base and concatenates `steps` and `expect`. Six stories use it —
`rider-home`, `rider-history`, `rider-profile` extend `rider-authenticated`;
`driver-home`, `driver-profile`, `driver-earnings` extend `driver-authenticated`.
Cycles are detected.

**Fixture merge** (`loadFixture`, `:326-330`): `_default.json` is spread first,
then `<story-name>.json` on top. Lookup key is `` `${method} ${url.pathname}` ``
(`:398`) — **pathname only, query string dropped**, so `/rides/current?x=1` and
`/rides/current` share a fixture. Unmatched calls answer `{}` 200 (`:399`).

**Auth seed** (`:381-389`): `context.addInitScript` writes
`localStorage.access_token` = `mock-access-token` and
`localStorage.refresh_token` = `mock-refresh-token` before the app boots.

**Map-tile stub** (`:409-415`): `page.route('**://tile.openstreetmap.org/**')`
answers a base64 1×1 PNG so the canvas has no network failure.

**WebSocket stub** (`:419-421`): `page.routeWebSocket('**/ws**', (ws) => { ws.onMessage(() => {}); })`
keeps the boot retry loop from flooding console errors.

**Digest fields** (`collectDigest`, `:217-291` + `:520-534`): `story`, `url`,
`title`, `viewport`, `nodes`, `errors`, `issues`, `texts`, `buttons`, `inputs`,
`scroll`; plus `shot` (when a screenshot was taken), `baseline` (with
`--baseline`), and `failure` (on a caught step/expect error). `--fail-on-issues`
exits 1 when `errors` or `issues` (zero-size or off-screen nodes) is non-empty;
a thrown step always exits 1 (`:568-569`).

### `e2e/ui-stories/` — the real rider set on disk (17)

Auth/base: `rider-login`, `rider-register`, `rider-forgot-password`,
`rider-splash`, `rider-authenticated`, `rider-home`, `rider-history`,
`rider-profile`.
Mock variants: `rider-home-mock`, `rider-history-mock`, `rider-profile-mock`,
`rider-settings-mock`, `rider-safety-mock`, `rider-payment-mock`,
`rider-location-search-mock`, `rider-driver-matching-mock`,
`rider-active-ride-mock`.
(Plus 8 driver stories → 25 total; `node e2e/scripts/ui-check.mjs --list` prints
all 25, one per line.)

### `e2e/ui-stories/fixtures/` — the real set on disk (5)

`_default.json`, `rider-active-ride-mock.json`, `rider-driver-matching-mock.json`,
`rider-history-mock.json`, `rider-location-search-mock.json`.
Note: `rider-home-mock`, `rider-profile-mock`, `rider-payment-mock`,
`rider-settings-mock`, `rider-safety-mock` have **no per-story fixture** — they
resolve entirely from `_default.json` (`/rider/me`, `/rides/current`,
`/geo/nearby-drivers`, `/rider/ratings`, `/rider/me/status`).

## Coverage matrix

| Layer | Needs API | Proves | Typical cost |
| --- | --- | --- | --- |
| Widget tests (`make flutter-test`) | no | widget tree, layout, interaction | ~1k tokens/run |
| Mocked UI suite (`ui-check --mock`) | **no** | real browser render, theme, overflow, hit targets | ~1.5k tokens/story (1 image) |
| Live UI regression (`ui-check` vs API) | yes | real browser + real API wiring | ~2k tokens/story |
| Live e2e (`cd e2e && npm test`) | yes | integration behaviour end-to-end | ~2k tokens/story |

The mocked layer is the regression net. The live layer stays for integration
claims. Widget tests stay the cheapest check for auth screens and form logic.

## 1. Mocked UI suite (browser, no API)

`--mock` is implemented in `e2e/scripts/ui-check.mjs` (verified above):

- **Auth seed.** Before the app boots, set `localStorage.access_token` (the web
  key read by `shared/lib/src/auth/auth_key_value_store_web.dart:20` via
  `AuthStorage`); `AppAuthController` then opens authenticated. The token can be
  a literal fake — the mocked API answers `/me` from the fixture.
- **HTTP fixtures.** `page.route('**/api/v1/**', ...)` serves
  `e2e/ui-stories/fixtures/<story>.json` (falling back to `_default.json`).
  Fixtures are copied from real responses — never hand-invented keys. The
  `driver_lat`/`driver_name` bug class is what invented fixtures reproduce.
- **WebSocket stub.** `page.routeWebSocket('**/ws**', ...)` keeps the home screen
  open without a server. A story can inject one `ride.offer` or a location
  update when it needs to show a live state.
- **No static-server change.** `ui-check` already serves `build/web` on a free
  port; `--mock` just skips the API dependency.

### Mocked rider stories (all 9 on disk)

| Story | Screen | Endpoints the screen actually calls | Per-story fixture? |
| --- | --- | --- | --- |
| `rider-home-mock` | `/home` map + "Where to?" | `/rider/me`, `/rides/current`, `/geo/nearby-drivers`, `/rider/me/status` | no — `_default.json` |
| `rider-profile-mock` | `/profile` via sidebar | `/rider/me` (session cache; `PUT /rider/me` only on save) | no — `_default.json` |
| `rider-history-mock` | `/history` via sidebar | `GET /api/v1/rides/history` | **yes** |
| `rider-payment-mock` | `/payment` via sidebar | none on mount (static) | no — `_default.json` |
| `rider-settings-mock` | `/settings` via sidebar | none on mount (static) | no — `_default.json` |
| `rider-safety-mock` | `/security` via sidebar | none on mount (static) | no — `_default.json` |
| `rider-location-search-mock` | `/location-search` from home | `GET /api/v1/places/autocomplete` | **yes** |
| `rider-driver-matching-mock` | `/driver-matching` | `GET /rides/current` (5 s poll, `pending`) | **yes** |
| `rider-active-ride-mock` | `/active-ride` | `/rides/current`, `/rides/:id`, `/navigation/route`, `/rider/ratings`, `/geo/eta` (`accepted`) | **yes** |

Fixtures live in `e2e/ui-stories/fixtures/`. Each is one small JSON file. The
mock route must answer with the same shape as the real API (`RIDER_API_GUIDE.md`).

The stories reach authenticated screens through the sidebar (tap `Menu` → tap the
section), not by deep-linking a shell route — see the audit clarifications at the
end for why a direct `goto` to `/profile` settles on `/home`.

### Location-search bug and its fix (already applied)

This is the one real bug the mocked suite caught, and it was a product bug, not a
test accommodation:

- `rider_app/lib/features/home/data/home_provider.dart:146` — `placeSearchProvider`
  returns `[]` immediately when `args.query.trim().isEmpty`. The provider therefore
  settles into `AsyncValue.data([])` as soon as the screen opens.
- `rider_app/lib/features/home/presentation/location_search_screen.dart` — before
  the fix, `'Start typing to search'` was rendered **only in the `loading` branch**
  when `_query.isEmpty` (`:90-92`). Once the provider answered `[]`, the `data`
  branch rendered an empty `ListView.separated` and the screen showed nothing but
  "Back". That is why `rider-location-search-mock` failed on
  `expect "Start typing to search"`.
- **Fix:** the `data` branch now renders
  `Center(child: Text(_query.isEmpty ? 'Start typing to search' : 'No places found'))`
  when `places.isEmpty` (`location_search_screen.dart:74-81`). The settled empty
  state was blank before — this is a genuine UI improvement.
- **Story updated to** (`e2e/ui-stories/rider-location-search-mock.json`): tap
  `Where to?` → `waitFor "Start typing to search"` → fill `Where to?` with `Mock`
  → `waitFor "Mock Plaza"` → `expect "Mock Plaza"`. Its fixture
  (`fixtures/rider-location-search-mock.json`) answers
  `GET /api/v1/places/autocomplete` with a `places: [{name: "Mock Plaza", ...}]`.

### Sidebar toggle accessibility

`AppSidebarToggleButton` (`shared/lib/src/navigation/app_sidebar_toggle_button.dart`)
wraps an `IconButton` whose `icon` is a bare `Icon`; with no `tooltip` it produces
no usable semantics label, so `tap {text:"Menu"}` cannot find it. Both call sites
now pass `tooltip: 'Menu'`:

- `rider_app/lib/features/home/presentation/home_screen.dart:502-503` (the
  floating overlay over the map).
- `rider_app/lib/features/navigation/rider_shell.dart:91` (the `AppBar` action).

The tooltip is what puts the hamburger into the semantics tree as a labelled
button: `tap {text:"Menu"}` works and screen readers get a label. The
`click {x,y}` step type exists as a coordinate fallback, but coordinate clicks did
not reliably reach the Flutter gesture layer — **prefer semantic taps**.

## 2. UI regression suite

The regression is the mocked layer, run as a gate:

```bash
node e2e/scripts/ui-check.mjs --story <story> --mock --fail-on-issues --json
```

`--fail-on-issues` exits 1 on `errors`, zero-size nodes or off-screen nodes. The
`expect` array in each story asserts the user-visible text. This catches layout
regressions the widget tests structurally cannot (canvas rendering, fonts,
overflow, hit targets).

## 3. Agentic check on the live regression — planned, not landed

**Nothing in this section exists yet** (see Honest gaps). The live regression
stays as-is for integration. The intended automatic check lets an agent verify the
UI after each live run without opening a browser twice:

- A Playwright `test.afterAll`/fixture in `e2e/` runs
  `ui-check --story <screen> --json --no-shot` after the story and attaches the
  digest to the report.
- The **agentic check** reads the digest only; it opens the screenshot only when
  the digest reports `changed`, `issues` or `errors`.
- `--fail-on-issues` makes the digest a pass/fail gate, so a clean structural run
  costs text tokens only.
- The check must not mutate e2e state (`cmd/e2eserver` is in-memory, `workers: 1`).

## Token efficiency

1. **Digest first, image second.** Run with `--json` and read the digest; open a
   PNG **only** when the digest reports `changed`, `issues`, or `errors` (or a
   `failure`). A clean digest is the whole evidence for a clean screen.
2. **One screenshot per story.** The default is exactly one PNG
   (`.tmp/ui/<story>-<run>.png`); `--no-shot` for a structural-only check.
3. **`--json` for machine consumption.** Parse `nodes`/`issues`/`errors`/`texts`
   instead of eyeballing the text digest when the output feeds a gate.
4. **Baseline hash for repeats.** `--baseline <png>` prints `unchanged` and costs
   no image tokens when nothing moved; only a moved screen reads an image (the new
   shot is saved as `<baseline>.new.png`, never overwriting the baseline).
5. **Skip the browser for auth screens.** `rider_app/test/` already covers
   login/register/forgot-password widget trees; use `make flutter-test` (~1k tokens,
   no API) instead of a browser story.
6. **One story per invocation while iterating.** A failed run still costs one
   digest; batching nine stories makes a single failure cost nine.
7. **Run `--list` once, then only the changed stories.** Never run the full live
   e2e suite (`cd e2e && npm test`) for a visual check.
8. **Register once, not per story.** The sweep caches one token per app per run
   and passes `--token` to every story; the base story's registration steps are
   skipped. This removes both the 429 throttle and the repeated API cost.

## Verified state (2026-03-02, executed)

Run with `--fail-on-issues`, all **9 rider mock stories pass**:
`rider-home-mock`, `rider-history-mock`, `rider-profile-mock`,
`rider-settings-mock`, `rider-safety-mock`, `rider-payment-mock`,
`rider-active-ride-mock`, `rider-driver-matching-mock`,
`rider-location-search-mock`.

Live sweep against the real API: **2/3** — `rider-home`, `rider-history` pass;
`rider-profile` fails because the API returns **429 "too many requests"** after
the sweep registers accounts for the earlier stories. That is a test-data
problem, not a UI bug. Mitigation: run subsets with `--stories`, or reuse a
token/account.

## Learned: merged AppBar titles are invisible to a leaf-only digest

Confirmed on the driver's `register`/`onboarding` screens and by the same
mechanism on the rider's leading-widget screens. When an `AppBar` has a
`leading` widget, Flutter web merges the title text into the *header* semantics
node whose only leaf child is the leading button:

```text
{ leaf: false, text: "BackDrive With Us" }   <- header owns "Drive With Us"
{ leaf: true,  text: "Back" }                <- leading button only
```

A digest built from `flt-semantics:not(:has(flt-semantics))` never sees the
title, so every screen with a leading widget "loses" its title while screens
without one keep it. `ui-check.mjs` now computes each node's **own text**
(`textContent` minus nested semantics children) for `waitForText` and the
`texts` digest. Stories should assert the real title where one exists instead of
substituting a button label.

## Honest gaps (2026-03-02)

What is **not** claimed, because it was not observed:

- **~~The live sweep is rate-limited~~ — resolved 2026-03-02.** The sweep now
  registers **once per app per run** and seeds that token into every story
  (`--token`, which also skips the base story's registration steps). The bounded
  throttle retry remains as a safety net.
- **~~`--fail-on-change` baselines were never created~~ — resolved 2026-03-02.**
  `.tmp/ui/baselines/` now holds 6 digests (created with `--update-baseline`),
  including `rider-home`, `rider-history`, `rider-profile`.
- **~~The harness is untracked~~ — resolved 2026-11-09.** The whole harness
  (`ui-check.mjs`, `ui-regression.mjs`, `ui-regression.ts`, both specs, the 33 stories and the
  fixtures) is committed; `git status --porcelain e2e/` is clean.
- **The new Home booking surface has no browser coverage yet** — the island, the live price cards and
  `Confirm <tier>` are only covered by widget tests. See the 2026-11-09 section above.
- **Mocked stories are a visual contract only.** Fixtures encode what we *think*
  the API returns; the live sweep and the e2e suite remain the integration proof.

## Implementation steps

Already done (in the working tree, untracked): `--mock` (seed + routes + WS stub +
tile stub) in `ui-check.mjs`; the rider stories and fixtures; the location-search
bug fix and the two sidebar `tooltip: 'Menu'` call sites.

Done 2026-03-02: mock sweep 9/9 green; live sweep 3/3 green; the agentic hook
landed in `ride-offer.spec.ts` (`test.afterAll`) and in `ui-regression.spec.ts`
(one test per app); `ui:check` / `ui:regression` npm scripts added; STATUS.md
updated; the digest's merged-title fix landed.

Done 2026-03-02 (second pass): **token reuse landed** — the sweep registers once
per app per run and seeds the token into every story via `--token`; **6 baselines
created** so `--fail-on-change` is a live gate.

Still open:

1. ~~**Commit the harness**~~ — **done (2026-11-09).** `ui-check.mjs`, `ui-regression.mjs`,
   `ui-regression.ts`, both specs, `ui-stories/` and the fixtures are tracked; the e2e tree is clean.
2. **Refresh the rider Home stories + baseline for the island layout** (2026-11-09 section above):
   re-run the nine mocked rider stories with `--fail-on-issues`; extend `rider-home-mock` with the
   destination → live prices → `Confirm <tier>` flow (fixtures shaped per `RIDER_API_GUIDE.md`); then
   refresh `.tmp/ui/baselines/rider-home.json` via the sweep's `--update-baseline`.
3. **Rider register/forgot-password stories in the mock set** — they cannot be
   mocked (`--mock` seeds auth); keep them in the live set.

## Acceptance

- [ ] `--mock` renders every rider story with **no API** (17 rider stories, not
      "nine" — the mock variants are the nine authenticated ones).
- [ ] `--fail-on-issues` is a clean pass/fail on every mocked story.
- [ ] `--baseline` prints `unchanged` on a repeat run.
- [ ] The live e2e suite runs the agentic check and attaches the digest.
- [ ] Token cost per story: digest ≤ 1k, screenshot ≤ 1.5k.
- [ ] `make flutter-analyze` and `make flutter-test` stay green.
- [ ] No invented fixture keys — each fixture matches `RIDER_API_GUIDE.md`.
- [x] The harness is committed (2026-11-09 — `git status --porcelain e2e/` is clean).
- [x] The nine rider mocked stories pass with the island layout (all green, 0 errors / 0 issues), and
      `rider-home-mock` exercises the new booking surface (destination → live prices → `Confirm Sedan`);
      `.tmp/ui/baselines/rider-home.json` refreshed and the repeat live sweep reports `changed: false`.
- [ ] The live `ride-offer.spec.ts` run (`cd e2e && npm run build:apps && npm test`) — the spec now
      drives the new confirm flow, but the run needs both apps built and the driver app is concurrently
      under another workstream's edits.

## Files

- `e2e/scripts/ui-check.mjs` — the runner: `--mock` (seed + routes + WS/tile stubs), `--build`, `--baseline`.
- `e2e/scripts/ui-regression.mjs` — the live sweep (`--fail-on-change`, `--update-baseline`).
- `e2e/ui-stories/fixtures/*.json` — mock fixtures (7; every shape per `RIDER_API_GUIDE.md`).
- `e2e/ui-stories/rider-*-mock.json` — the nine mocked rider stories.
- `e2e/specs/ui-regression.spec.ts` + `e2e/ui-regression.ts` — the agentic check in the live suite.
- `e2e/package.json` — `ui:check` / `ui:regression` scripts.
- `rider_app/lib/features/home/presentation/location_search_screen.dart` — empty-state fix.
- `rider_app/lib/features/home/presentation/home_screen.dart` — sidebar `tooltip`; the 2026-11-09
  island/drawer surface (`home-island`, `destination-clear-button`, `estimate-card-<type>`,
  `confirm-ride-button`).
- `rider_app/lib/features/navigation/rider_shell.dart` — sidebar `tooltip`.
- `rider_app_plans/STATUS.md` — Landed / Known bugs / Open plans.

## Verification

```bash
node e2e/scripts/ui-check.mjs --list
node e2e/scripts/ui-check.mjs --story rider-home-mock --mock --fail-on-issues --json
node e2e/scripts/ui-check.mjs --story rider-location-search-mock --mock --fail-on-issues
node e2e/scripts/ui-check.mjs --story rider-home-mock --mock --baseline .tmp/ui/rider-home.png
cd e2e && npm test
```

(`cd e2e && npm run ui:check ...` is not valid until step 4 adds the script.)

## Notes

- The driver app has its own plan
  (`driver_app_plans/[ui]_ui_regression_and_mocked_suite.md`); it shares the
  `e2e/` harness and does not duplicate `ui-check.mjs`.
- `--mock` fixtures are a **visual** contract only. They do not prove the API
  integration; the live e2e suite remains the integration proof.

## Audit clarifications (rider-planner, 2026-11-08)

Verified against `rider_app/` + `shared/` code. These were corrections to the
first draft of the mock stories; the stories on disk now reflect them (the
`rider-safety-mock` story taps `Security`, `rider-history-mock`'s fixture is keyed
`GET /api/v1/rides/history`, and section 1's endpoint table is rewritten from
these facts). Kept here as the evidence trail:

- **Safety route is `/security`, not `/safety`** — `rider_app/lib/core/router/app_router.dart:79-82`;
  the sidebar item is `AppNavDestination.security → '/security'`
  (`rider_app/lib/features/navigation/rider_nav_items.dart:38-41`). A `/safety` story 404s to the
  no-match error page.
- **History is `GET /api/v1/rides/history`, not `/rider/rides`**
  (`rider_app/lib/features/home/data/history_provider.dart:71-73`).
- **There is no `/rider/profile` read.** `/profile` renders from the session cache seeded by
  `GET /rider/me` (`profile_notifier.dart:38-39` ← `auth_provider.dart:130-141`); the only write is
  `PUT /rider/me` on save.
- **Place search is `GET /api/v1/places/autocomplete`, not `/places/search`**
  (`rider_app/lib/features/home/data/home_provider.dart:147-156`), and it fires **only when the
  route carries `lat`/`lng` extra** (`location_search_screen.dart:49-52`); a bare `/location-search`
  deep link shows "Enable location to search nearby" and calls nothing.
- **`/payment` and `/settings` and `/security` call nothing on mount** — static screens
  (`payment_screen.dart:11-14`, `settings_screen.dart:32-72`, `security_screen.dart:33-72`). Their only
  fixture need is the auth pair for bootstrap.
- **`/driver-matching` calls `GET /rides/current` (5 s poll), not `/rides/:id`**
  (`driver_matching_screen.dart:37-39` → `current_ride_provider.dart:73-80`).
- **`/active-ride` needs more than `/rides/current` + `/rides/:id`**: also
  `GET /navigation/route` per leg (`trip_route_provider.dart:248-259`), `GET /rider/ratings`
  (`ride_provider.dart:300-306`), and — while `accepted` — `GET /geo/eta` (`driver_eta_provider.dart:204-212`).
- **Auth key is `access_token`** (`shared/lib/src/auth/auth_storage.dart:20`, web backend
  `auth_key_value_store_web.dart:18-25` → `window.localStorage`); the cold-start probe is
  `GET /api/v1/rider/me` (`app_auth_controller.dart:208-217` → `auth_provider.dart:42-46`).
- **Deep-linking a non-`/home` shell route is not a reliable way to reach a screen** — while the
  bootstrap is unresolved every non-splash location is redirected to `/splash`
  (`post_auth_route.dart:65-67`), so a direct `goto` to `/profile` etc. is expected to settle on
  `/home`. The two flow screens are reachable purely via the `/rides/current` fixture
  (`pending → /driver-matching`, `accepted → /active-ride`, `post_auth_route.dart:18-30`).
