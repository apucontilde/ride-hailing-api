---
name: rider-map
description: Use when working on the Flutter rider app's map UI — rider_app lib/features/home, home_screen.dart, flutter_map / flutter_map 7 map rendering, polylines, markers, CameraFit/zoom-to-fit, Riverpod providers, home_provider.dart, endpoints.dart, or how the app draws the navigation route from the API. Includes the WSL limitation that flutter/dart CLI cannot run.
---

# Rider App Map UI (Flutter, flutter_map 7)

## Working constraints (IMPORTANT)

- The Flutter/Dart CLI is **broken in this WSL harness**: every `flutter`/`dart` command fails
  with `/mnt/i/flutter/bin/internal/shared.sh: line 5: $'\r': command not found`. Do NOT attempt
  `flutter analyze`, `dart format`, `flutter test`, `flutter pub get`, etc. Do NOT try to fix
  the SDK.
- Rely on careful manual review: read the surrounding code, match existing patterns exactly,
  cross-check widget signatures against the installed package versions in `pubspec.yaml`
  (flutter_map `^7.0.2`, flutter_riverpod `^2.6.1`, dio `^5.7.0`, go_router `^14.8.0`,
  latlong2 `^0.9.1` — flutter_map 7 API differs from 6.x).
- Behavior changes should be recorded in the `rider_app_plans/STATUS.md` section that owns
  the area (e.g. `[map]`, `[routing]`, `[tracking]`).

## Key files (rider_app/)

- `lib/features/home/presentation/home_screen.dart` — the home map: FlutterMap, markers,
  PolylineLayer, bottom sheet, pickup/destination state, fit-camera logic.
- `lib/features/home/data/home_provider.dart` — Riverpod providers incl. `navigationRouteProvider`
  (a `FutureProvider.family` keyed by `RouteArgs`), plus the `NavigationRoute` model.
- `lib/core/api/endpoints.dart` — REST paths; `navigationRoute =
  '$prefix/navigation/route'` (line ~23).
- `lib/core/api/api_client.dart` — Dio client with the auth interceptor; authed requests need
  the Bearer token stored by `lib/core/auth/auth_storage.dart`.

## Route polyline pattern (established behavior)

In `home_screen.dart` `build()`:

1. Compute `pickup` (`_pickupLocation` or `_currentPosition`). If either `pickup` or
   `_destination` is null, no route is drawn.
2. Build `RouteArgs` and watch `ref.watch(navigationRouteProvider(routeArgs))`.
3. `PolylineLayer.polylines` renders `routeAsync.when(...)` — must handle all three states:
   - `data:` → blue `route.polyline` (strokeWidth 4),
   - `loading:` → grey straight pickup→dropoff (strokeWidth 2),
   - `error:` → blue straight pickup→dropoff fallback.
   Remove none of these branches; the app must always draw *something* once both pins exist.

The backend contract (see `road-routing` skill): `{polyline: [{lat,lng}...], total_distance_m,
total_duration_s}`; `total_distance_m` is meters, `total_duration_s` seconds. Polyline points
create road-following paths; endpoints are pinned exactly to the pickup/dropoff coordinates.

## Zoom-to-fit pattern (flutter_map 7 gotchas)

- `CameraFit.bounds(edges: ..., bounds: LatLngBounds(...))` **defaults `maxZoom` to the map max
  zoom (~19)** — for nearby pickup/dropoff this over-zooms. Pass `maxZoom: 16.0` explicitly.
- Call `_mapController.fitCamera(...)` after setting pickup AND after setting destination; if
  there is no destination yet, fall back to `_mapController.move(pickup, 15.0)`.
- Marker layer must be gated on `pickup != null || destination != null` so dropping a
  destination alone still re-renders markers (screen-refresh fix, plan 10).

## Conventions & QA checklist (no compiler available)

- Match existing provider/view patterns; reuse `ApiEndpoints` constants; never re-declare magic
  URL strings in screens.
- New HTTP model classes should have `factory X.fromJson(Map<String, dynamic>)` using
  `(x as num).toDouble()` for lat/lng, similar to `NavigationRoute` in `home_provider.dart`.
- lat/lng are `LatLng` (latlong2) in models; `Place` uses `lat`/`lng` doubles — be careful about
  which you are handling when constructing markers vs. calling the API.
- Keep intra-line edits minimal and surgical; prefer `edit` on the exact surrounding code so
  imports/unused code don't get orphaned.
- Re-read the plan doc and the callers (e.g. `ride_estimate_sheet.dart`, `location_search_screen.dart`)
  before changing shared provider shapes; other screens may consume the same providers.