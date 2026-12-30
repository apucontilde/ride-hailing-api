---
tag: request
depends_on:
  - "landed rider request composer + live quote + confirmation + waypoint stops (rider_app_plans/STATUS.md)"
  - "landed shared @poc/ui Sheet/Button/overlay primitives + @poc/mapkit stop selectors (rider_app_plans/STATUS.md)"
status: open
---

# Rider Home request composer: Destination terminology, gated Add stop, itinerary editor

> **Owner request (2026-12-29).** The Home ride-request form currently shows `Add stop` before a
> final destination is picked, labels the final endpoint `Dropoff` across rider surfaces, and sends
> `Add stop` straight to place search. This plan:
> 1. labels the final endpoint **Destination** in all rider-facing copy;
> 2. hides `Add stop` until a final destination is selected; and
> 3. makes `Add stop` open an itinerary editor where the rider sees the current destination, adds a
>    new stop or changes the destination, and rearranges stops.
>
> No API/backend change is required: `/rides`, `/estimates/price` and `/navigation/route` already
> accept an ordered intermediate-stop array plus one final destination. Keep quote, route and create
> payloads derived from the same ordered itinerary helpers — no client route synthesis or arithmetic.
>
> **Review revision (2026-12-29, owner decisions resolved 2026-12-30):** revised after adversarial
> review to pin App-owned editor/search-return state, overlay exclusivity/back behavior, the exact
> copy inventory, immediate edit vs close semantics, accessible reorder controls, quote feedback,
> and Storybook/E2E migration. Owner decisions are recorded under **Resolved owner decisions** at
> the end.

## Decisions locked by this plan

- **Terminology:** rider-facing visible text and accessibility labels say **Destination** / **Pickup**;
  no rider-facing `Dropoff` / `Drop-off` remains. Wire fields (`dropoff_lat`, `dropoff_lng`,
  `dropoff_address`), internal identifiers (`dropoff`, `onDropoffPress`, `PlaceSearchMode 'dropoff'`)
  and stable testIDs (`rider-dropoff`, `rider-dropoff-clear`, `rider-request-confirm-dropoff`) stay
  unchanged. Driver-facing copy and API docs are out of scope.
- **Gating invariant:** an intermediate stop is shown/editable only for an itinerary with a final
  destination. `rider-stop-add` and `rider-stops` are not rendered while `dropoff === null`.
  Clearing the final destination closes the editor and hides `rider-stops` / `rider-stop-add`, but
  **preserves intermediate stops hidden in the draft**; selecting a new destination restores the
  hidden stops and Add stop. At `RIDE_MAX_STOPS` (8) the Add stop button stays visible but disabled
  (existing cap behavior).
- **Editor behavior:** `Add stop` opens an overlay/sheet editor on Home instead of navigating
  directly to place search. The editor shows pickup context, ordered intermediate stops, and the
  current final **Destination** as the last row. The final destination is not reorderable; changing
  the destination replaces the final endpoint and preserves intermediate stops. Intermediate stops
  can be added, removed, and moved up/down.
- **Draft mutation:** add/remove/reorder/change-destination apply to the Home draft immediately,
  clear `selectedTier`, and let the existing `useLiveQuote` effect recompute. There is **no**
  Save/Cancel transaction or rollback: Close/back/backdrop/Escape themselves mutate nothing, but
  edits already applied remain in the draft. Confirmation sheet remains the only way to freeze a
  request snapshot; its fingerprint includes ordered stops and marks an open sheet stale.
- **Pickup-null edge:** editing/adding stops is allowed whenever a final destination exists, even
  if pickup is null/not yet resolved; the editor shows an honest pickup placeholder
  (`Choose pickup`), and quote remains unavailable until pickup exists.

## App state, overlay, and navigation contract

All editor/search-origin state lives in `apps/rider/App.tsx`, not `HomeScreen` (Home unmounts when
`stage === 'search'`):

- `itineraryEditorOpen: boolean` (only rendered when `itineraryEditorOpen && dropoff !== null`).
- `searchOrigin: 'home' | 'editor-add-stop' | 'editor-change-destination' | 'trip-destination'`
  (replace the ad-hoc assumptions around `searchMode`; keep `searchMode` for the picker UI).
- `openSearch(mode, origin)` records origin. `handleSelectPlace` behavior:
  - origin `editor-add-stop`: `addStop` appends before final destination, keeps editor open on return
    (`stage='home'`, `itineraryEditorOpen=true`), clears tier;
  - origin `editor-change-destination`: replaces `dropoff`, preserves stops, keeps editor open;
  - origin `home`/pickup/stop legacy: existing behavior;
  - active-trip `destination` mode keeps existing `setPendingDestination` + Trip return.
- Top-bar Back (`App.tsx:1884-1895`): when origin is editor-add-stop/editor-change-destination,
  returns to Home with editor re-opened and draft unchanged; when editor is open on Home, closes the
  editor; otherwise existing rules. Opening a menu section while editor is open closes the editor
  first (draft edits remain). Stage transitions to matching/trip/receipt, sign-out/session expiry,
  Done reset (`resetRequestDraft`), and clear-destination/clear-dropoff all close the editor.
- **Mutual exclusion:** `openRequestConfirmation` refuses while `itineraryEditorOpen`; opening the
  editor is refused while `confirmation` is open; Home `rider-request` is disabled while editor is
  open; confirmation and editor never mount together. Editor overlay renders at the same stacking
  level as `RequestConfirmOverlay` (`zIndex: 20`) with backdrop, Escape, Android `BackHandler`,
  busy-safe close, `accessibilityViewIsModal`, and focus restoration to `rider-stop-add` (or
  `rider-dropoff` if Add stop is absent). Underlying Home content is hidden from the accessibility
  tree (`importantForAccessibility="no-hide-descendants"` / `aria-hidden`) while the editor is open;
  top-bar Menu remains reachable and closes the editor rather than stacking two overlays.
- **Editor layout:** use shared `@poc/ui` `Sheet` inside a rider composition
  (`apps/rider/src/features/home/ItineraryEditorSheet.tsx`) with explicit `KeyboardAvoidingView`,
  inner `ScrollView`, `maxHeight` from `useWindowDimensions`, safe-area/backdrop handling, tokens
  only, and `useTextScale`. `Sheet` is presentational only — do not assume it provides overlay,
  scroll, or dismiss behavior. Up to 8 rows must scroll at 200% text.

## Implementation scope

### 1. Destination wording (rider-facing copy)

Replace displayed/accessible `Dropoff` / `Drop-off` with `Destination` in the rider composition and
rider examples of shared primitives/components:

- `apps/rider/src/features/home/HomeScreen.tsx` — `Destination` row label, default map-marker label
  `Destination`, swap label `Swap pickup and destination`; keep `rider-dropoff` /
  `rider-dropoff-clear` testIDs and placeholder `Where to?`.
- `apps/rider/src/features/home/RequestConfirmOverlay.tsx` (`dropoffLabel="Destination"`) and
  `requestConfirmation.ts:235` fallback label `Destination`.
- `apps/rider/App.tsx:1994-2007` — favorite label mapping: pickup `Save current pickup`; dropoff/
  destination (including stop picker when save point exists) `Save current destination`; no
  `Save current drop-off`. `PlaceSearchScreen.tsx:75` default `favoriteSaveLabel = 'Save current
  place'`; `:287` fallback name `mode === 'pickup' ? 'Pickup' : 'Destination'` (no “category”
  field exists; `favoriteRequestBody` uses `fallbackName`). Stop-mode currently has
  `favoriteSavePoint = null` (`App.tsx:1994-2000`) — keep that unless owner expands scope.
- `apps/rider/src/features/history/history.ts:281` fallback `Destination` (keep internal `dropoff`
  field).
- Default destination marker labels in `apps/rider/src/features/map` consumers:
  `MatchingScreen.tsx:71`, `TripScreen.tsx:87`, `SafetyScreen.tsx:111` (note: `MapView` marker
  accessible label already defaults to `Destination` from `mapkit`; these are consistency fallbacks).
- Shared rider composition stories/fixtures: `RiderHomeStates.stories.tsx:74`,
  `RiderShell.stories.tsx:39`, `RiderRequestConfirmStates.stories.tsx:37`,
  `RiderPlaceSearchStates.stories.tsx:221`, `RideConfirmSheet.stories.tsx:24`,
  `RiderCancellationStates.stories.tsx:167`. Decide test fixtures with literal `'Dropoff'` inputs
  intentionally remain test inputs except assertions of production fallback copy.

### 2. Gated Add stop on Home

- `HomeScreen.tsx`: render `rider-stops` (stop summary + `rider-stop-add`) only when
  `dropoff !== null`. Home summary rows keep remove action `rider-stop-remove-<index>`; remove the
  old one-tap reorder control (`rider-stop-reorder-<index>`) and `onReorderStop` prop from Home —
  reorder lives in the editor. `rider-stop-add` opens the editor via `onAddStop`; `HomeScreen`
  remains presentational with `confirmation`/editor overlay slots or App renders the editor.
- `App.tsx`: retire `handleReorderStop`/`onReorderStop` wiring; replace `reorderStop` usage with
  the new pure move helper; `handleClearDropoff` closes editor/clears selected tier and hides
  `rider-stops`/`rider-stop-add` while **preserving hidden intermediate stops** in the draft (new
  destination restores them); pickup-null editing allowed per resolved decision; `handleSwapEndpoints`
  still swaps only when both exist (stops remain ordered). Completed-ride Done/sign-out reset still
  clears all draft stops; cancel-Continue keeps endpoints/stops and editor closed. Preserve
  quote-race guards.

### 3. Itinerary editor overlay

Content and selectors (add to `design/specs/e2e-contract.md` first):

- `rider-itinerary-editor` — overlay root; only while opened from Home with a destination.
- `rider-itinerary-editor-close` — explicit Close/Back; backdrop/Escape/Android back also close.
  Close itself never rolls back or adds mutations.
- Pickup context row (`Pickup` + address; `Choose pickup` placeholder when pickup is null).
- `rider-itinerary-editor-stops` ordered rows `rider-itinerary-editor-stop-<index>`: `Stop N` +
  address/label. Controls per row (all shared tokenized primitives, min 48px target):
  - `rider-itinerary-editor-move-up-<index>`, `rider-itinerary-editor-move-down-<index>` — use
    tokenized text `Button`s labeled `Move up` / `Move down` with accessible labels `Move stop N up`/
    `Move stop N down` (do **not** add new arrow glyphs just for this; no drag-only behavior),
    disabled at top/bottom boundary;
  - `rider-itinerary-editor-remove-<index>` — `Remove` with `Remove stop N` accessible label.
- `rider-itinerary-editor-destination` — final row always last, labeled `Destination` + current
  destination label; `rider-itinerary-editor-change-destination` opens destination search
  (`mode='dropoff'`, origin `editor-change-destination`). No reorder/remove on the final destination
  row inside the editor (Home clear destination remains).
- `rider-itinerary-editor-add-stop` — label `Add stop`; opens place search (`mode='stop'`, origin
  `editor-add-stop`); disabled at `RIDE_MAX_STOPS`; empty-stop state still shows current Destination,
  Add stop, and Change destination with no fake stop row.
- Inline quote feedback while editor is open: render compact quote loading/error/retry inside the
  editor footer using existing `loading`/`quoteError`/`onRetryQuote` state (not hidden behind the
  overlay); mid-edit quote failure must show the existing retry/error honesty in the editor and
  Home after close.

Pure helpers (`apps/rider/src/features/ride/itinerary.ts`):

- Keep `addStop`, `removeStop`, `RIDE_MAX_STOPS`, `stopsForApi`; replace `reorderStop` with
  `moveStop<T extends ItineraryPoint>(stops, index, direction: 'up' | 'down'): readonly T[]`
  (bounds-checked, boundary no-op returns same array, non-mutating). Update `request-helpers.test`
  and remove old `reorderStop` imports/callers.
- Stable row keys: derive a key preserving identity across moves (for example
  `${lat}-${lng}-${label ?? ''}` plus duplicate-occurrence suffix) so React does not remount moved
  row controls; update focus/announcement (`accessibilityLiveRegion="polite"`) with e.g.
  `Stop moved to position N`. Row accessible labels include stop name/position.

## Tests, stories, contract, and E2E migration

- Unit: `apps/rider/test/request-helpers.test.ts` — `moveStop` up/down/boundary/no-op/non-mutating,
  add/remove, ordered payload identity across price/route/create; fallback and copy assertions in
  `request-confirmation.test.ts:149`, `place-search-copy.test.ts`, `history.test.ts:267`,
  `request-flow.test.ts:266`.
- Component/render (static markup + mocked `react-native`; no DOM/RTL harness):
  destination-missing Home hides `rider-stop-add`/`rider-stops`; destination-present shows Add stop;
  cap-disabled; editor pickup/ordered stops/current Destination/move/remove/change/add selectors and
  disabled boundaries; pickup-null placeholder; close/backdrop/Escape keep applied edits;
  confirmation/editor mutual-exclusion guards; clear-destination hides stops/Add stop while
  preserving hidden stops and restoring them on the next destination; quote error inside editor;
  `rider-a11y.test` story registry/assertions updated.
- Storybook: only `packages/ui/src/**/*.stories.tsx` is discovered; add `Compositions/Rider...`
  fixtures/stories in `packages/ui` (e.g. extend `RiderHomeStates.stories.tsx` and/or add
  `RiderItineraryEditorStates.stories.tsx` with destination-missing, destination-picked, editor with
  stops, empty-stop destination view, at-cap, 200% text), register them in
  `packages/ui/test/rider-a11y.test.tsx:558-620` and fixture lists `:1056-1061`. All four token modes
  (`rider-light`, `rider-dark`, `driver-light`, `driver-dark`) are generated. Intentional captures
  require `npm run visual:baselines:update` after review and manifest hashes; do not recapture
  unrelated working-tree drift. Coordinate Home/story/contract/baseline edits with the open
  `[request]_nearby_drivers_inline_refresh_timer.md` and rider payments picker plans.
- Playwright `e2e/specs/rider-core.spec.ts`: existing flows that add stops before destination
  (`:225-229`, `:799-894`, `:896-1005`, `:1007-1138`) must select destination first and use
  `rider-itinerary-editor-add-stop`/`change-destination` then `selectPlace(..., {alreadyOpen:true})`
  (`e2e/helpers.ts:191-208`). Assert no `rider-stop-add` before destination, editor shows Destination,
  add/move/remove/change-destination update quote/route/create payload order with destination last,
  close preserves applied edits, clear destination hides stops while preserving hidden stops and
  restoring on new destination, confirmation labels Destination. Re-baseline “exactly one
  route/price request” assertions because each editor edit now triggers live quote/route while
  editor remains open. Update payload/route assertions deliberately (event-count waits, not brittle
  totals). Update Maestro only where selectors/text change.
- Docs/status: update `design/specs/e2e-contract.md` (Destination copy, gating, editor selectors,
  retire Home reorder selector) and `design/specs/flows.md`; treat approved wireframes containing
  `Dropoff` as historical artifacts (specs/stories only).

## Resolved owner decisions (2026-12-30)

1. **Wireframes:** historical artifacts; update specs/stories/code only (no wireframe redraw).
2. **Change destination:** replaces the final endpoint and preserves intermediate stops; old
   destination is discarded, never promoted to a stop.
3. **Clear destination:** preserves intermediate stops hidden in the draft; hides stop section/Add
   stop until a new destination is picked, then restores them.
4. **Pickup-null:** allow Add stop/editor with destination only; show `Choose pickup` placeholder
   and leave quote unavailable until pickup resolves.
5. **Story scope:** add destination-missing/present/editor Storybook compositions across all four
   token modes with intentional baseline capture.

## Verification

```bash
npm run test:unit
npm run lint
npm run design:parity
npm run visual:baselines:update   # after reviewing intentional captures
npm run visual:baselines
npm run verify
npm run api:check
# Native Windows host only:
npm run test:android
```

Targeted while implementing: rider request/confirmation/place-search/history tests,
itinerary-editor component tests, `git diff --check`, and isolated-port Playwright
`e2e/specs/rider-core.spec.ts` against `cmd/e2eserver`.
