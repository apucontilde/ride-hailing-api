---
tag: vehicles
depends_on: ["api_plans/[vehicles]_driver_vehicle_details.md"]
status: open
---

# Driver: Vehicle menu screen — set up vehicle details

> **Stage 01 of the `vehicles` chain** — depends on the **open** API chain head
> `api_plans/[vehicles]_driver_vehicle_details.md`. The existing `/driver/me/vehicle` routes are
> stubs; do not ship fake vehicle data or call `StubPayment` before the real generated client
> operations (`getDriverMeVehicle` / `putDriverMeVehicle`) land.

## Goal

Add a **Vehicle** option to the driver app's left sidebar menu that opens a screen where the
driver can view and set up their current vehicle details: make, model, color, year, plate
number, and vehicle type. It should work for a driver with no saved vehicle (first setup) and
for a driver editing an existing vehicle with optimistic-concurrency stale-conflict recovery.

Current state:
- Driver menu items are Online & offers, Earnings, Trip history, Profile, Feedback
  (`apps/driver/src/features/menu/AppMenu.tsx`, `DriverSection` union, rendered by
  `apps/driver/App.tsx`). `DriverTopBar` is shared on every authenticated stage; driver has no
  screen-level Back (menu trigger only).
- Profile (`apps/driver/src/features/profile/ProfileScreen.tsx`) handles name/email/phone/status
  via `GET/PUT /driver/me` and already demonstrates versioned saves, draft preservation on `409`,
  retry/refresh, attempt guards, and safe error rendering (`apps/driver/src/core/profile.ts`,
  `apps/driver/src/features/profile/profileFlow.ts`, `apps/driver/test/profile.test.ts`).
- `driver_vehicles` exists in the API and dispatch uses its active row, but the driver app has
  no vehicle screen and the API routes are stubs (see the API plan).
- Existing driver selectors/flow contracts are in `design/specs/e2e-contract.md` and
  `design/specs/flows.md`; stories live in `packages/ui/src/components/Driver*States.stories.tsx`
  with visual baselines under `packages/ui/baselines/`.

## Product and navigation decisions

1. **Menu entry:** label “Vehicle”, section id `vehicle`, icon `car`, description
   “Vehicle details and plate”, placed after Earnings and before Trip history (final order
   adjustable in the menu but the id/selector are fixed); active highlight when selected;
   selector `driver-menu-item-vehicle`. Extend `DriverSection` with `'vehicle'`, render
   `VehicleScreen` from `apps/driver/App.tsx` for `section === 'vehicle'`, close the drawer on
   navigation, and preserve the existing stage-driven reset back to home for active trips/offers.
2. **Screen structure:** new `apps/driver/src/features/vehicle/VehicleScreen.tsx` using the
   driver `SafeAreaView` + `ScrollView` pattern, shared `@poc/ui` `SectionHeader`, `Sheet`,
   `TextField`, `Button`, `ErrorRow` and tokens only (no raw design values, no app-local shims).
   Root testID `driver-vehicle`. Title “Vehicle”, eyebrow “DRIVER VEHICLE” (one micro-label,
   matching the design-language rule), comfortable driver density.
3. **Fields and controls:** editable `make`, `model`, `color`, `year`, `plate_number`, and a
   selectable `vehicle_type` among the seven API enum values (`sedan`, `suv`, `hatchback`,
   `van`, `premium`, `motorcycle`, `bicycle`) with readable labels and `accessibilityState.selected`
   on the chosen type. All controls honor the 56 px driver touch target. Loading shows an honest
   loading state; `{"vehicle": null}` shows the empty setup state (`driver-vehicle-empty`, blank
   form, primary “Save vehicle” action) without fabricating defaults; a saved vehicle populates
   the form from API fields only.
4. **Save and stale conflict:** build the PUT body from trimmed draft fields + `expected_version`
   only when a loaded vehicle has a version (first create omits it; the API ignores any
   supplied expected_version when no active row exists). Single-flight/attempt guard
   prevents double submits; editing clears the saved status. On success apply the returned
   vehicle/version to state, show a polite `driver-vehicle-saved` status, and retain the
   authoritative values. On `409` stale version keep the draft visible, show the public server
   message verbatim, and expose an explicit Refresh action that re-reads the vehicle/version
   (no auto-loop, no silent overwrite). On load/save errors show `driver-vehicle-error` with
   Retry (load retry re-reads; save retry resubmits the explicit action). Ignore stale/unmount
   responses.
5. **Client validation mirrors, never replaces, the server:** pure helpers validate required
   trimmed fields, field length limits, year range and enum type for clear inline helper/field
   errors and disabled-save UX; the server remains authoritative and any API `422`/`409`/`5xx`
   message still renders verbatim through the shared error contract. Do not invent a default
   year/type/plate; an empty draft is allowed to show validation guidance.
6. **No profile duplication or hidden side effects:** Profile stays account-only; the Vehicle
   entry is the only vehicle editor. Saving vehicle details does not change online state, ride
   state, or earnings.

## Pure client logic and API facade

- `apps/driver/src/core/vehicle.ts` (unit-testable, no React):
  - `DriverVehicle` view with `id?`, `make`, `model`, `color`, `year`, `plateNumber`,
    `vehicleType`, `version?`; parse only those safe fields from `{vehicle}` (return `null` for
    explicit `null`, never synthesize a vehicle from malformed/empty data; unknown/sensitive
    keys ignored; parse version with existing `parseVersion` semantics).
  - `driverVehicleDraft` type + `vehicleFromApi`, `emptyDriverVehicleDraft`,
    `draftFromVehicle`, `driverVehicleRequestFromDraft` (trimmed required fields, numeric year,
    lowercase enum, `expected_version` only when defined), local validation helpers with
    user-facing field messages, and `isStaleDriverVehicleConflict` matching the API public
    `409` message `vehicle details were modified; refresh and retry` without conflating other
    409s.
- `apps/driver/src/features/vehicle/vehicleFlow.ts` (mirrors `profileFlow.ts`): load outcome
  (`loaded` / `ignored` / `error`) and save outcome (`saved` / `stale` / `error` / `ignored`),
  with explicit `isCurrent` guards and no optimistic mutation.
- `apps/driver/src/api/client.ts`: add `getDriverVehicle()` (`GET /driver/me/vehicle`) and
  `updateDriverVehicle(body: HandlerPutDriverVehicleRequest)` (`PUT /driver/me/vehicle`) using
  generated `OPERATIONS`; update response types only after `npm run api:generate` from the API
  plan. Keep `callApi` error normalization; no stub calls.

## Selectors and design contract (update contract first)

Update `design/specs/e2e-contract.md` (and `design/specs/flows.md` menu/screen notes) **before**
screen code:

- Menu selector: `driver-menu-item-vehicle` (existing `driver-menu-item-<id>` row already
  covers the convention; add the concrete id to the contract).
- New Vehicle row:
  - `driver-vehicle` — screen root;
  - `driver-vehicle-make`, `driver-vehicle-model`, `driver-vehicle-color`,
    `driver-vehicle-year`, `driver-vehicle-plate` — text/numeric fields;
  - `driver-vehicle-type-<type>` — selectable type options (`sedan`, `suv`, `hatchback`, `van`,
    `premium`, `motorcycle`, `bicycle`);
  - `driver-vehicle-empty` — first-setup/empty state;
  - `driver-vehicle-save`, `driver-vehicle-saved`, `driver-vehicle-error` — primary save action,
    polite saved status, and retryable error/stale-conflict row.
- Keep the shared driver top bar/menu selectors (`driver-top-bar`, `driver-menu-open`,
  `driver-menu`, `driver-menu-close`) untouched. Verify no selector is invented outside the
  contract.

## Implementation surfaces

- `apps/driver/src/features/menu/AppMenu.tsx`: add Vehicle item to the sidebar and `DriverSection`.
- `apps/driver/App.tsx`: render `VehicleScreen` for `section === 'vehicle'`; menu navigation
  already closes the drawer and stage changes reset sections.
- New `apps/driver/src/features/vehicle/VehicleScreen.tsx` + `vehicleFlow.ts`, plus
  `apps/driver/src/core/vehicle.ts`; reuse `TextField`, `Button`, `ErrorRow`, `Sheet`,
  `SectionHeader` and theme/density tokens.
- Storybook/visual/a11y: add composed `DriverVehicleStates.stories.tsx` (or extend the
  driver-state family without breaking existing stories) covering no-vehicle setup, loaded
  vehicle, saved state, load/save error, stale conflict draft retention, and 200% text; approve
  and update visual baselines intentionally (`npm run visual:baselines:update`); cover touch
  targets, accessible names, selected state, live region, and contrast in the UI tests.

## Tests and acceptance criteria

- Unit tests `apps/driver/test/vehicle.test.ts`: parse `null`/valid/malformed payloads without
  inventing defaults; request builder includes only allowed fields + trimmed values + expected
  version when present; local validation boundaries (blank, long, out-of-range year, invalid
  type); stale conflict classification; 422/5xx error surfaces public message.
- Flow/screen tests (follow `profile.test.ts` / `cancellation-ui.test.tsx` patterns):
  - load null → empty setup state; load vehicle → populated fields; save first vehicle omits
    expected version and applies returned version; edit sends loaded version;
  - single-flight double-tap guard; stale 409 keeps draft, shows server message, explicit
    Refresh re-reads and clears conflict; load/save error retries; unmount/stale responses
    ignored; saved status clears on edit;
  - menu selects Vehicle, back to Home/Cancel state behavior unchanged; Profile has no vehicle
    editor.
- E2E (web): deterministic coverage in `e2e/specs/driver-core.spec.ts` for opening the Vehicle
  menu item, seeing empty or seeded details, saving valid details, and seeing the saved state;
  use local API/server fixtures (no external DMV/VIN service). Update any a11y/story/selector
  manifests accordingly.
- Acceptance: after the API plan + generated client land, a driver can open Vehicle from the
  left menu on any authenticated stage, set up or edit all required vehicle details, see
  server-authoritative saved values, and recover honestly from invalid input, stale versions
  and API outages; no stub responses, no fake vehicle data, and all existing menu/ride flows
  remain unchanged.

## Verification

```bash
npm run api:check
npm run lint && npm run test:unit
npm run design:parity
npm run visual:baselines
npm run verify
```

Native Android gate (`npm run test:android`) only on the native Windows emulator host
(`AGENTS.md` fact 1). Per `skills/plan-management/SKILL.md`, land only after the
`antagonistic-reviewer` checks code evidence against this plan.

## Out of scope

- Multiple vehicles/switching/deactivation, VIN decoding or external vehicle registry,
  insurance/registration document upload or verification, admin vehicle editing, and
  online/offline or active-ride gating beyond the existing menu/navigation behavior.
