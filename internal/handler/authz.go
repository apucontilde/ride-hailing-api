package handler

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/authz"
)

// actorFromContext builds the immutable policy actor from the verified
// authentication claims stored on the gin context by middleware. Identity and
// role are read only from the context (never request bodies, query parameters,
// or path values); an unknown or absent role grants no additional privileges.
func actorFromContext(c *gin.Context) authz.Actor {
	userID, _ := c.Get("user_id")
	id, _ := userID.(string)
	roleValue, _ := c.Get("role")
	role, _ := roleValue.(string)

	switch authz.Role(role) {
	case authz.RoleRider:
		return authz.NewRiderActor(id)
	case authz.RoleDriver:
		return authz.NewDriverActor(id)
	case authz.RoleAdmin:
		return authz.NewAdminActor(id)
	case authz.RoleSupport:
		return authz.NewSupportActor(id)
	default:
		return authz.NewActor(id)
	}
}

// authzErrorMessages carries the public, call-site-specific messages for each
// denied policy reason. Status and error code are always derived from the
// decision so every handler shares the same envelope mapping.
type authzErrorMessages struct {
	hidden          string
	forbidden       string
	invalidState    string
	unauthenticated string
}

// failAuthz maps a denied authz.Decision to the standard error envelope and
// returns true when a response was written. An allowed decision is a no-op.
func failAuthz(c *gin.Context, decision authz.Decision, msgs authzErrorMessages, cause error) bool {
	if decision.Allowed {
		return false
	}
	var status int
	var code, message string
	switch decision.Reason {
	case authz.ReasonHidden:
		status = http.StatusNotFound
		code, message = "NOT_FOUND", msgs.hidden
	case authz.ReasonForbidden:
		status = http.StatusForbidden
		code, message = "FORBIDDEN", msgs.forbidden
	case authz.ReasonInvalidState:
		status = http.StatusConflict
		code, message = "CONFLICT", msgs.invalidState
	case authz.ReasonUnauthenticated:
		status = http.StatusUnauthorized
		code, message = "UNAUTHORIZED", msgs.unauthenticated
	default:
		status = http.StatusForbidden
		code, message = "FORBIDDEN", msgs.forbidden
	}
	if message == "" {
		switch code {
		case "NOT_FOUND":
			message = "not found"
		case "FORBIDDEN":
			message = "forbidden"
		case "CONFLICT":
			message = "invalid state"
		case "UNAUTHORIZED":
			message = "authentication required"
		}
	}
	fail(c, status, code, message, cause)
	return true
}
