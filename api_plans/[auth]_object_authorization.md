---
tag: auth
status: open
depends_on: ["landed [errors] HTTP contract (api_plans/STATUS.md)"]
---

# API: Centralized object-level authorization

## Goal

Replace ad-hoc role-only checks with one actor/object policy layer used by every read and write.
Roles prove *what kind* of caller exists; the policy proves whether that actor may touch this ride,
receipt, payment, payment method, user, or audit record.

## Actor model

- Authenticated actors carry immutable `user_id` and a role/scope set (`rider`, `driver`, `admin`,
  `support`). Do not trust role/owner fields from request bodies or query parameters.
- Define explicit admin/support permissions rather than treating them as ordinary riders/drivers;
  privileged access must be auditable and least-privilege.
- Every protected handler receives an `Actor` plus a resource loaded from storage, then asks a
  policy function before serialization or mutation.

## Policy layer

- Add a small authorization package/helper with pure, tested functions such as:
  - `CanReadRide(actor, ride)` — rider owns ride, assigned driver only, or scoped admin/support.
  - `CanModifyRide(actor, ride, action)` — state transition/cancel/destination rules plus ownership.
  - `CanReadReceipt(actor, ride)` — owner rider, assigned driver (read-only fare breakdown, as used by
    the driver app), or explicitly scoped receipt readers; foreign actors hidden.
  - `CanReadPayment(actor, payment)`, `CanManagePayment(...)`.
  - `CanRead/ManagePaymentMethod(actor, method)` — strictly rider-owned; driver never sees full
    method metadata.
- Use consistent visibility semantics: object not visible to caller returns `404 NOT_FOUND` (no
  existence oracle); role-only denial on a visible resource returns `403 FORBIDDEN` only where the
  contract says so. Avoid leaking whether another user's ride/payment exists.
- Apply the policy to all ride reads (`GET /rides/:id`, receipt, current/history), all mutations
  (cancel, destination, payment, tip, rating), payment/admin endpoints, and cross-user lookups such
  as driver assigned-rider views. Keep driver payment visibility to the settled read-only status.
- Exclude payment metadata from driver projections unless explicitly allowed (method id, failure
  detail, provider ids never go to drivers). Use role-specific response DTOs where needed.

## Implementation / tests

- Add the policy layer, actor extraction in middleware, and migrate handlers repository-by-repository.
- Tests must explicitly use two riders, two drivers, an assigned driver, an unassigned driver, a
  support actor, and an admin actor; assert exact status codes and that no foreign payment metadata is
  serialized. Include tests for deleted/missing ids to prevent existence leaks.
- Add a static/CI checklist test or review guard ensuring new routes that accept a resource id use the
  policy helper (or document an explicit public exception).

## Acceptance criteria

- Every ride/receipt/payment read and write enforces object ownership/assignment centrally; no
  handler duplicates ad-hoc `rider_id != user_id` checks.
- Cross-user ID tests pass for all route groups and never return another actor's data.
- Admin/support permissions are explicit, minimal, and audited by the observability/audit plan.
