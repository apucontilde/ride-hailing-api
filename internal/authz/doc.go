// Package authz implements the centralized, pure object-authorization policy
// for ride, receipt, payment, and payment-method resources
// (api_plans/[auth]_object_authorization.md).
//
// The package has no side effects and no request/response dependencies: a
// handler loads the authenticated Actor and the target resource from storage,
// then asks a policy function before serialization or mutation. Policy
// functions never trust role/owner fields from request bodies or query
// parameters; the Actor snapshot is expected to be derived server-side from the
// validated credentials.
//
// # Visibility and handler error mapping
//
// Denials carry a Reason so every handler maps them consistently:
//
//   - ReasonHidden: the object is not visible to this actor. This includes
//     foreign owners, unassigned drivers, missing/unknown ids, and incomplete
//     object rows. Handlers MUST answer 404 NOT_FOUND (the same response as a
//     genuinely missing row) so a caller cannot use the API as an existence
//     oracle. Never answer 403 for a hidden object.
//   - ReasonForbidden: the actor can already see the object (for example an
//     assigned driver reading the ride they are driving), but the requested
//     operation is not allowed for their role/relationship. Handlers answer
//     403 FORBIDDEN only where the endpoint contract says so.
//   - ReasonUnauthenticated: the actor has no user id. Handlers answer 401.
//   - ReasonInvalidState: ownership/role is fine, but the resource lifecycle
//     does not allow the mutation. Handlers answer the endpoint's state-conflict
//     status (409 CONFLICT, or 400 where the existing contract specifies it).
//
// Privileged access is explicit and least-privilege: an Actor carrying an
// admin or support role gets no access by itself. Cross-owner reads require a
// read scope, and mutations require a write scope held by an admin actor.
// Scope checks are never an owner bypass: payment methods remain strictly
// rider-owned unless a dedicated payment-method scope was explicitly granted.
// Rider and driver access is always relationship-based (owner rider or assigned
// driver), never role-only.
package authz
