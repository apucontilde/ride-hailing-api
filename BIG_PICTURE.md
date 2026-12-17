# Ride-Hailing API

A self-hostable ride-hailing backend.

## How It Works

- **Data:** PostgreSQL + PostGIS stores users, rides, positions, places, fares, and roads.
- **API:** Go + Gin; requests pass through handlers and services into repositories.
- **Routing:** Cities are region-scoped. Native A* is the default; pgRouting is opt-in. Missing coverage gives an estimate, not an error.
- **Trips:** The server owns dispatch, acceptance, arrival, tracking, completion, and cancellation.
- **Pricing:** Fare cards and conditions are region-local and snapshotted when a ride is booked.
- **Real time:** WebSockets deliver ride and location updates. Redis is not used.

## Important Rules

- Money is cents internally; APIs expose major units for rides.
- Replayable writes are idempotent; each region can fail independently.

JWT is the current authentication mechanism. OAuth and WebSocket scaling across processes remain future work.

## Apps

Both apps use Expo, React Native, TypeScript, npm workspaces, and the generated API client. Shared packages provide auth/session state, API and WebSocket runtime, tokens, UI primitives, and MapLibre support.

### Shared app rules

- The generated client is the only HTTP boundary; route geometry and estimates come from the API.
- `is_estimate` routes are dashed; failed routes render no line and a retry action.
- Unknown ETA is not shown as a fake number. Ride money uses API currency; earnings use cents.
- Role variation uses shared primitives and theme props, not role-specific package branches.

### Rider app

The passenger app is  interface for booking and observing a trip:

- Login and restore an existing session or ride.
- Search places and choose pickup/dropoff points.
- Show live route, fare tiers, ETA, and route-honesty states.
- Create a ride with idempotency and follow matching through WebSockets.
- Track the matched driver, view trip progress, change the destination, and receive completion/receipt updates.

### Driver app

The driver app is interface for completing trips:

- Login and restore an active ride after reconnect.
- Publish online status and GPS location; foreground location updates feed matching and arrival geofencing.
- Receive timed ride offers, view API-sourced details, and explicitly accept or pass.
- Advance enroute, arrived, in-progress, and completed trip stages.
- Load the final receipt and earnings, then rate the rider.

Details: `api_plans/STATUS.md`, `rider_app_plans/STATUS.md`, `driver_app_plans/STATUS.md`, `RIDER_API_GUIDE.md`, `docs/swagger.json`.
