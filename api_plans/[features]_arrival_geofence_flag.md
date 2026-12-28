---
tag: features
depends_on: ["landed global-only feature flags (api_plans/STATUS.md [features])", "landed proximity arrival geofence (api_plans/STATUS.md [arrival])"]
status: open
---

# API: put proximity arrival geofence behind a global feature flag (chain head)

**Owner request:** wrap the arrival geofence in a feature flag for both API and apps, replacing the
legacy `GEOFENCE_ENABLED` off-mode compatibility path with the standard global-only capability
contract. This API plan is the chain head; app plans:
- Rider: [`../rider_app_plans/01_[features]_rider_arrival_geofence_flag.md`](../rider_app_plans/01_[features]_rider_arrival_geofence_flag.md)
- Driver: [`../driver_app_plans/02_[features]_driver_arrival_geofence_flag.md`](../driver_app_plans/02_[features]_driver_arrival_geofence_flag.md)

## API changes

- Add global-only flag `FEATURE_ARRIVAL_GEOFENCE_ENABLED` to `config.FeatureFlags`,
  `internal/features` (`FeatureArrivalGeofence`, `All`), `/api/v1/version` `features` payload, and
  admin `GET /api/v1/admin/features`. Follow global-only semantics (no `region_features`), expose
  `features.arrival_geofence.enabled`; choose and document default preserving current shipped
  behavior (currently ON) unless owner changes it, and fail closed on malformed env values.
- Replace/fold `GEOFENCE_ENABLED` into the feature flag (remove legacy env toggle); keep radius env
  tuning (`GEOFENCE_NEARBY_RADIUS_M`, `GEOFENCE_ARRIVE_RADIUS_M`, `GEOFENCE_HYSTERESIS_M`,
  `GEOFENCE_MIN_MOVE_M`) unchanged. When flag is disabled: no auto `accepted -> driver_arrived`,
  no proximity arrival fields on `driver.location` (legacy shape preserved), logged/observable state.
- Update config/features tests, handler/router wiring (`SetArrivalGeofence`/geo hot path), OpenAPI
  `VersionResponse`/feature schema/guide/docs/env examples, and remove the legacy off-mode wording
  from `internal/config/config.go`/`AGENTS.md`; document flag in `RIDER_API_GUIDE.md` and feature
  tests.
- Ensure the disabled flag still has a safe driver progression contract: existing
  `PUT /api/v1/driver/rides/:id/status` manual transition must remain available where policy
  allows, or document the explicit fallback the apps will use (no stranding at `accepted`).

## Acceptance / verification

- Flag is global-only, exposed on `/api/v1/version` and admin feature list, gates server geofence
  and proximity fields, and removes `GEOFENCE_ENABLED` legacy compatibility mode.
- Enabled behavior matches current geofence contract; disabled behavior returns legacy location
  shape and performs no automatic arrival transition.
- Go tests/vet/lint, feature/router/arrival integration tests, `api:generate`/`api:check`, docs and
  app plans' gates pass.
