---
tag: expo
depends_on: []
status: open
---

# [expo] Replace Flutter with an Expo + TypeScript UI stack (agent-first POC)

> **OPEN — canonical chain head.** Owner: `rider-planner`; `driver-planner` consumes this plan by
> reference (cross-domain pointer in `driver_app_plans/STATUS.md` → Open plans). Target verification:
> `npm run verify` (tokens + lint + Playwright on web) and `npm run test:android`
> (`expo run:android` + Maestro on the **Windows/Android host**, not WSL).
>
> This plan is unnumbered because `depends_on: []`: a chain head is independent by convention.
> `02_[expo]_background_tracking.md` depends on this open plan and is therefore numbered 02.

## Decisions locked by the owner (2026-11-28 — do not re-litigate)

| Decision | Chosen | Consequence |
| --- | --- | --- |
| Flutter removal | **Hard delete now** | Delete `rider_app/`, `driver_app/`, `shared/`, `pubspec.yaml`, `pubspec.lock`, `melos_ride_hailing.iml`, Flutter Makefile targets. Git history is the archive. A rollback **tag** before the delete commit is allowed; a parallel kept tree is not. |
| POC scope | **Thin end-to-end loop, both roles** | Not full Flutter parity. Skip list below is authoritative. |
| Design pipeline | **Hard gate** | No screen code until Excalidraw wireframes are approved, tokens build, and Storybook screenshots pass. |
| Map stack | **MapLibre GL JS on web + MapLibre RN on Android** | One style contract. For the POC use the **MapLibre demo vector style**, with visible attribution. |
| Design identity | **One shared primitive system + locked look C, two role variants** | C · Neutral Utility locked 2026-11-28; option exploration retired. Shared palette/type/space/radius/motion; rider and driver differ only in semantic roles, density and mode. |
| Android workflow | **Local Windows dev build + emulator** | `expo run:android` / local Gradle, Maestro flows. No EAS dependency. WSL harness cannot close Android gates. |
| Plan ownership | **Canonical in `rider_app_plans/`** | Driver domain references it; no new domain, no `api_plans` plan for this work. |
| Definition of done | **Core loop green on web + emulator** | Playwright + Maestro for both apps on both targets. No store-readiness, no demo-URL criterion. |
| Backend | **Go API untouched; OpenAPI/client-generation fixes only** | TS client generated from `cmd/openapi`. Any endpoint/contract change requires a separate `api_plans` plan. |
| Driver background tracking | **Separate dependent stage 02** | This plan is foreground-only. `02_[expo]_background_tracking.md` owns the Android foreground service and bug #18. |
| Package manager | **npm workspaces** (assumption; owner did not choose) | Existing `e2e/package-lock.json` and `@playwright/test ^1.63` are retained; no pnpm migration. Change only if the owner overrides. |

**Recorded drift (resolved, not reopened):** round 2 chose “reuse the current OSM config”; round 3 chose the
**MapLibre demo vector style**. The final decision is the demo style. The OSM contact-bearing UA /
`ricardoapuch@gmail.com` / tile host from `shared/lib/src/map/` are **not** carried into the style JSON;
they apply only if a later plan switches back to raster OSM tiles. Attribution must still be visible.

## Selected design language (owner pick, 2026-11-28 — locked)

**C · Neutral Utility**: map-first restraint, one green accent, thin borders, quiet light rider /
quiet dark driver. Owner pick 2026-11-28 (final; the option-exploration artifact is retired and deleted).
Artifacts: `design/specs/design-decision.json` (pick + rationale-derived notes) and
`design/specs/design-language.md` (shared primitives, per-role deltas, signature type/motion,
route-honesty visuals, component contract). The “may read as generic” risk is answered by the
signature system (tabular numerics, one micro-label per screen, 240 ms route-draw reveal) — not by
adding decoration. Do not reopen alternative directions without a new owner decision.

## Goal and non-goals

**Goal:** replace the Flutter tree with an Expo + TypeScript monorepo in which AI agents can (a) design
the UI as text artifacts first, (b) generate screens against a typed, generated API client, and
(c) verify the same core loop in a browser and on an Android emulator. Delete all Flutter code.

**Non-goals:** full parity with landed Flutter capabilities; real push delivery; payment methods,
tipping, promos, place geocode/details, analytics, social/verify-email/phone; self-hosted vector tiles;
iOS verification (Expo may provide it for free, but no gate depends on it); store signing/metadata.

## The thin loop (exact scope)

**Rider:** login → home map → place search → live price quote → confirm → matching → live driver
marker + ETA → active trip (road geometry, stops, destination-change confirmation) → completion +
receipt. Rider location ping while matching/on-trip.

**Driver:** login → online toggle → offer sheet (countdown, trip estimate) → accept → trip stages
(enroute → `driver_arrived` from the **server geofence** → in progress → complete) → receipt/fare
breakdown + earnings from `GET /driver/me/earnings` → rate rider. Location published while online.

**Skip list (authoritative; do not build UI on these):** `GET/POST/DELETE /rider/payment-methods`,
`POST /rides/:id/tip`, `GET /promotions` + `/promotions/apply`, `GET /places/geocode` + `/places/details`,
`GET /geo/isochrone`, `GET /heatmap`, `POST /auth/social`, `verify-email`, `verify-phone`, real
`POST/DELETE /devices` (no FCM/APNs SDK), driver `/rides/queue`, `/rides/:id/rider`. Re-verify against
`internal/router/router.go` before loosening any row.

**Carried-forward invariants (these are backend/design truths, not Flutter artifacts):**
- Never draw a client-synthesized straight line on an error. `is_estimate` → API geometry, grey +
  dashed, behind an explicit banner; `ready` → solid; any 5xx/failed leg → **no polyline** + Retry.
- `eta_seconds == 300` means “unknown”, never a rendered ETA.
- Money comes from API cents + `fare_currency`; never hardcode `$`, never round to whole dollars.
- Final charge replaces the booked quote; no quoted-vs-charged UI.
- Vehicle class is a **price tier only** (dispatch ignores `vehicle_type`).
- The driver has **no manual “arrived” button**; the server geofence owns that transition.
- Offer sheet is explicit-dismissal only (Accept / Pass / Dismiss-when-expired).
- The API never signals an outage with 4xx; treat 5xx as retryable, not as a user error.

## Design-before-code pipeline (hard gate)

Agents must produce these artifacts in order. A human approval is required between stages; an agent must
not jump ahead, even if the code would compile.

1. **Wireframes** — `design/wireframes/*.excalidraw`: agent-generated, git-diffable low-fi scenes for
   every screen in the thin loop, plus `design/specs/*.md` naming rider/driver differences (rider =
   calm, occasional; driver = glanceable, high-contrast, large targets, dark-first). Gate: open the
   JSON in Excalidraw and approve. **This locks flows; the visual style is already locked as C ·
   Neutral Utility in `design/specs/design-language.md`.**
2. **Tokens** — `packages/tokens/src/base.json` holds the **shared primitives** (palette, spacing
   scale, type scale, radii, motion, shadows). `src/rider.json` / `src/driver.json` contain **semantic
   deltas only** (`color.action`, `color.surface`, `size.touchMin`, `font.size.base`, map marker
   colors, `app.mode`). `npm run tokens:build` emits
   `packages/tokens/dist/{rider,driver}/{tokens.css,tokens.ts}`. `npm run design:check` rejects
   unresolved aliases, WCAG-AA contrast failures, and touch targets below 48 px (56 px for driver).
   `npm run design:parity` (see below) rejects primitive drift. Gate: all three green.
   This is the original token stage, retained verbatim in purpose: colors + type scale + spacing +
   radii + shadow + motion, with rider/driver variants, building CSS variables and TS constants for
   both apps. The only refinement is that the single `tokens.json` is split into `base.json` plus two
   role-override files, so “shared where possible” becomes mechanically checkable.
3. **Component library** — `packages/ui` components rendered through `react-native-web` in Storybook.
   Every story is rendered in **both** rider and driver token modes; `npm run test:visual` screenshots
   both and diffs against approved baselines. Gate: baseline diff approved.
4. Only then: screen implementation in `apps/rider` / `apps/driver`, composed from `packages/ui`.

## Shared design, two roles (enforced, not aspirational)

- **One primitive truth.** `base.json` is the only place a raw color, spacing step, radius, duration or
  font size is declared. Role files may only alias primitives into semantic names and override density
  (`size.touchMin`, `font.size.base`) and `app.mode`. `npm run design:parity` fails if the two built
  token sets disagree on any primitive, or if a role file introduces a new raw value.
- **Components are role-agnostic.** `packages/ui` never contains `if (app === 'driver')`; variation is
  expressed by theme + props (`variant`, `density`, `mode`). An app-specific composition stays in its
  `apps/*/features` folder. If the second app needs the same composition, promote it into `packages/ui`
  in the same change ("second use wins") instead of copying it.
- **No app literals in shared code.** ESLint boundary rule: `packages/ui`, `packages/theme`,
  `packages/core` and `packages/mapkit` may not import from `apps/*`, and may not contain the strings
  `rider_app` / `driver_app`. App identity enters only through the token set and props.
- **No raw design values in screens.** Stylelint/ESLint reject hex colors and non-token spacing in
  `apps/*`; Playwright asserts `getComputedStyle` on representative controls in both modes.
- **Map styling is shared too.** The MapLibre style URL, marker palette and route colors come from
  `packages/mapkit`, fed by `tokens`; neither app hardcodes a marker color or route width.
- **Drift review at landing.** The adversarial reviewer gets the two Storybook baseline sets and the
  parity output; a “looks the same” claim without both is NOT-LANDED.

## Target repo layout

```text
(Go API untouched: cmd/, internal/, migrations/, api_plans/, tests/, scripts/)
apps/
  rider/  src/app/, src/features/{auth,home,request,tracking,trip,profile}/, app.json, vite.config.ts
  driver/ src/app/, src/features/{auth,online,offer,trip,earnings,profile}/, app.json, vite.config.ts
packages/
  tokens/      src/base.json (SHARED primitives) + src/{rider,driver}.json (semantic deltas only),
               style-dictionary.config.mjs, scripts/check-contrast.mjs, dist/
  ui/          components + *.stories.tsx, .storybook/
  theme/       ThemeProvider; token → CSS / RN StyleSheet mapping
  core/        pure logic: ride state machine, money/ETA formatting, validation
  api-client/  GENERATED from cmd/openapi + Zod schemas (never hand-edited)
  mapkit/      one interface; MapLibre GL JS (web) + MapLibre RN (Android); local demo style JSON
  test-kit/    MSW handlers, Playwright fixtures, Maestro helpers
design/
  wireframes/  *.excalidraw — approved low-fi flows
  specs/       design-decision.json (locked pick), design-language.md (locked visual identity)
e2e/           REUSE the existing Playwright harness; replace Flutter web stories with Expo web flows;
               add e2e/maestro/*.yaml for the emulator
scripts/       verify.mjs, build-apps.mjs (retarget from Flutter builds)
package.json   npm workspaces (apps/*, packages/*) + verify/scripts
```

Dependency direction to enforce with ESLint boundaries:
`apps/* → ui, theme, core, api-client, mapkit`; `ui → theme, tokens` (never `apps`, never `core`);
`core → api-client`; `tokens → nothing`. No app may import another app.

## Implementation stages

1. **Wireframes** — `design/wireframes/*.excalidraw` + `design/specs/*.md` approved. Locks flows only;
   the visual identity is already locked as C in `design/specs/design-language.md`.
2. **Tokens + component baselines** — `base.json` shared primitives, per-role semantic deltas,
   `npm run tokens:build`, `design:check`, `design:parity`, and approved dual-mode Storybook baselines.
3. **Monorepo scaffold + API client** — npm workspaces, tsconfig base, boundary lint, generated client
   from `cmd/openapi` (+ Zod), MSW handlers for the skip-list endpoints. Verify: `npm run lint` and a
   generated-client smoke test against `RIDER_API_GUIDE.md`.
4. **Shared primitives** — session/auth (web `localStorage`, native `expo-secure-store` via a
   platform adapter), `ApiClient` with the same error contract (`{"error":{"code","message"}}`),
   WS service with reconnect + heartbeat, theme, mapkit, test-kit. Verify: unit tests + Storybook.
5. **Rider thin loop** — the rider steps above. Verify: Playwright flow `e2e/specs/rider-core.spec.ts`.
6. **Driver thin loop** — the driver steps above, including shell-mounted offer listener so an offer
   arrives on any section. Verify: Playwright flow `e2e/specs/driver-core.spec.ts`.
7. **Android emulator gate** — `expo run:android` dev build on the Windows host; Maestro flows for both
   apps (login → core loop → sign-out), location permission path, map tile load + visible attribution.
   Verify: `npm run test:android` green; screenshots attached to the landing claim.
8. **Hard delete + repo rewrite** — delete the Flutter tree and targets listed in the decision table;
   rewrite `AGENTS.md` (repo layout, fact 1 Flutter toolchain, quick commands, invariants that name
   `shared/`, `flutter_map`, Melos), `Makefile` (drop `flutter-bootstrap|analyze|test`), `README.md`,
   and the app plan docs that describe Flutter screens. Retarget `e2e/scripts/build-apps.mjs`.
9. **Close Flutter plans** — at landing, delete the open Flutter plan files and condense their state
   into the domain `STATUS.md`: rider `[ui]_ui_regression_and_mocked_suite.md`,
   `[ui]_rider_ux_pass.md`, `[map]_self_hosted_tile_host.md`,
   `[map]_runtime_remote_tile_config.md`, `[release]_app_id_and_store_readiness.md`,
   `01_[tracking]_cancel_single_flight.md`; driver `[ui]_ui_regression_and_mocked_suite.md`,
   `[ui]_driver_ux_pass.md`, `01_[offer]_server_confirmed_accept_and_cancel_recovery.md`,
   `[location]_background_tracking.md` (superseded by stage 02). Unfixed rider bugs #35–#39 and
   driver bug #18 are **not** carried as defects of the new stack; bug #18 moves to stage 02.
10. **Land** — run the verification matrix, spawn `antagonistic-reviewer` with the specific claim, and
   only after a CONFIRMED verdict move one-line Landed entries into both `STATUS.md` files, delete this
   plan, and fix every pointer. No landing from prose.

## Verification (definition of done)

```bash
npm ci
npm run tokens:build && npm run design:check && npm run design:parity  # gate 2
npm run lint && npm run test:unit                  # contracts + boundaries
npm run test:visual                                # Storybook baselines, rider + driver modes
npm run build:apps && npm run test                 # Playwright core loop on web, both apps
# Windows/Android host only (WSL cannot close these):
npx expo run:android && npm run test:android       # dev build + Maestro core loop, both apps
```

Done means the last four commands are green **and** the design gates were approved before screen code.
Android on-device behaviors that the emulator cannot prove (real background tracking, real push,
Play Store declaration) stay open and belong to stage 02, not here.

## Risks

- MapLibre RN ↔ GL JS parity (gestures, attribution, marker styling) is the likeliest visual drift;
  keep the style and marker palette in `packages/mapkit`, generated from `tokens`.
- `react-native-web` aliasing in Storybook can diverge from the native renderer; visual baselines are
  the detection mechanism, not a substitute for the emulator gate.
- Hard delete is irreversible except via the pre-delete git tag; no parallel Flutter tree means a
  failed POC cannot be “rolled back” by switching folders.
- OpenAPI generation may need fixes (explicitly allowed). If a fix changes the server contract, stop
  and write an `api_plans` plan instead.
- The hard design gate slows the first week by design; do not weaken it to recover velocity.

## Assumptions not confirmed by the owner

- npm workspaces (chosen because the existing `e2e/` is npm-based); override before stage 2 if wrong.
- iOS is out of scope for verification.
- The demo vector style needs network access in the emulator; if the host blocks it, switch to a
  locally served style in a **new** plan rather than silently reverting to OSM raster tiles.
