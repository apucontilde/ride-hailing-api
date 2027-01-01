package router

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"strings"
	"testing"

	"ride-hailing-api/internal/config"
)

type routeAuthzSpec struct {
	handler   string
	policy    string // authz.<Func> the handler (or a same-package helper) must call
	exception string // non-empty documents an intentional public exception
}

// TestEveryResourceIDRouteIsPolicyGuarded is the CI adoption checklist for
// api_plans/STATUS.md [auth]: every registered route that accepts
// a path resource id must be classified here, and policy routes must actually
// invoke the named authz policy (directly or through a handler helper). Adding
// a new :id route fails this test until its object-authorization path (or an
// explicit public exception) is documented.
func TestEveryResourceIDRouteIsPolicyGuarded(t *testing.T) {
	r := SetupWithRepos(&config.Config{}, nil, nil, nil, nil, nil, nil)

	manifest := map[string]routeAuthzSpec{
		"GET /api/v1/rides/:id":                                {"RideHandler.GetRideByID", "authz.CanReadRide", ""},
		"GET /api/v1/driver/rides/:id":                         {"RideHandler.GetRideByID", "authz.CanReadRide", ""},
		"GET /api/v1/rides/:id/receipt":                        {"RideHandler.GetRideReceipt", "authz.CanReadReceipt", ""},
		"GET /api/v1/rides/:id/cancellation-options":           {"RideHandler.GetCancellationOptions", "authz.CanPreviewCancellation", ""},
		"GET /api/v1/driver/rides/:id/cancellation-options":    {"RideHandler.GetCancellationOptions", "authz.CanPreviewCancellation", ""},
		"POST /api/v1/rides/:id/cancellation-fee/attempts":     {"RideHandler.CreateCancellationFeeAttempt", "authz.CanModifyRide", ""},
		"POST /api/v1/rides/:id/cancel":                        {"RideHandler.CancelRide", "authz.CanModifyRide", ""},
		"POST /api/v1/driver/rides/:id/cancel":                 {"RideHandler.CancelRide", "authz.CanModifyRide", ""},
		"POST /api/v1/rides/:id/rate":                          {"RideHandler.RateRide", "authz.CanModifyRide", ""},
		"POST /api/v1/driver/rides/:id/rate":                   {"RideHandler.RateRide", "authz.CanModifyRide", ""},
		"POST /api/v1/rides/:id/tip":                           {"RideHandler.TipDriver", "authz.CanModifyRide", ""},
		"PUT /api/v1/rides/:id/destination":                    {"RideHandler.UpdateDestination", "authz.CanModifyRide", ""},
		"PUT /api/v1/rides/:id/payment":                        {"RideHandler.UpdatePaymentMethod", "authz.CanModifyRide", ""},
		"POST /api/v1/rides/:id/payment/attempts":              {"RideHandler.CreatePaymentAttempt", "authz.CanModifyRide", ""},
		"POST /api/v1/rides/:id/payment/cash-report":           {"RideHandler.ReportCashPayment", "authz.CanModifyRide", ""},
		"GET /api/v1/rides/:id/payment":                        {"PaymentHandler.GetRidePayment", "authz.CanReadPayment", ""},
		"GET /api/v1/payments/:id":                             {"PaymentHandler.GetPayment", "authz.CanReadPayment", ""},
		"GET /api/v1/driver/rides/:id/rider":                   {"PlatformHandler.DriverRiderInfo", "authz.CanReadRide", ""},
		"POST /api/v1/driver/rides/:id/accept":                 {"RideHandler.AcceptRide", "authz.CanModifyRide", ""},
		"POST /api/v1/driver/rides/:id/decline":                {"RideHandler.DeclineRide", "authz.CanModifyRide", ""},
		"POST /api/v1/driver/rides/:id/payment/received":       {"RideHandler.ConfirmCashReceived", "authz.CanModifyRide", ""},
		"POST /api/v1/driver/rides/:id/stops/:sequence/pass":   {"RideHandler.PassStop", "authz.CanModifyRide", ""},
		"PUT /api/v1/driver/rides/:id/status":                  {"RideHandler.AdvanceStatus", "authz.CanModifyRide", ""},
		"DELETE /api/v1/rider/favorites/:id":                   {"FavoritesHandler.DeleteFavorite", "authz.CanAccessRiderSelf", ""},
		"DELETE /api/v1/rider/payment-methods/:id":             {"PlatformHandler.DeletePaymentMethod", "authz.CanManagePaymentMethod", ""},
		"PUT /api/v1/rider/payment-methods/:id/default":        {"PlatformHandler.SetDefaultPaymentMethod", "authz.CanManagePaymentMethod", ""},
		"DELETE /api/v1/device-tokens/:token":                  {"PlatformHandler.DeviceUnregister", "authz.CanAccessSelf", ""},
		"GET /api/v1/drivers/:id/location":                     {"GeoHandler.GetDriverLocation", "authz.CanReadDriverLocation", ""},
		"GET /api/v1/admin/payments/:id":                       {"AdminHandler.AdminGetPayment", "authz.CanReadAdminPayments", ""},
		"POST /api/v1/admin/payments/:id/refunds":              {"PaymentHandler.AdminCreateRefund", "authz.CanManageAdminPayments", ""},
		"POST /api/v1/admin/payments/:id/disputes":             {"PaymentHandler.AdminCreateDispute", "authz.CanManageAdminPayments", ""},
		"PATCH /api/v1/admin/payments/:id/disputes/:disputeId": {"PaymentHandler.AdminResolveDispute", "authz.CanManageAdminPayments", ""},
		"GET /api/v1/admin/rides/:id":                          {"AdminHandler.AdminGetRide", "authz.CanReadAdminRides", ""},
		"POST /api/v1/admin/rides/:id/cancel":                  {"AdminHandler.AdminCancelRide", "authz.CanManageAdminRides", ""},
		"POST /api/v1/admin/rides/:id/status":                  {"AdminHandler.AdminAdvanceRideStatus", "authz.CanManageAdminRides", ""},
		"GET /api/v1/admin/users/:id":                          {"AdminHandler.AdminGetUser", "authz.CanReadAdminUsers", ""},
		"PATCH /api/v1/admin/users/:id/status":                 {"AdminHandler.AdminUpdateUserStatus", "authz.CanManageAdminUsers", ""},
		"PATCH /api/v1/admin/users/:id/verification":           {"AdminHandler.AdminUpdateUserVerification", "authz.CanManageAdminUsers", ""},
		"GET /api/v1/admin/promotions/:id":                     {"AdminHandler.AdminGetPromotion", "authz.CanReadAdminPromotions", ""},
		"PUT /api/v1/admin/promotions/:id":                     {"AdminHandler.AdminUpdatePromotion", "authz.CanManageAdminPromotions", ""},
		"POST /api/v1/admin/promotions/:id/archive":            {"AdminHandler.AdminArchivePromotion", "authz.CanManageAdminPromotions", ""},
		"POST /api/v1/admin/cancellation-reasons/:id/archive":  {"AdminHandler.AdminArchiveCancellationReason", "authz.CanManageCancellationCatalog", ""},
		"POST /api/v1/admin/cancellation-fee-policies/:id/archive": {
			"AdminHandler.AdminArchiveCancellationFeePolicy", "authz.CanManageCancellationCatalog", "",
		},
		"POST /api/v1/payments/webhooks/:provider": {
			"PaymentHandler.PaymentWebhook", "",
			"public signed provider webhook: HMAC signature + timestamp over exact raw body replaces bearer auth",
		},
	}

	seen := make(map[string]bool)
	for _, ri := range r.Routes() {
		if !strings.Contains(ri.Path, ":") {
			continue
		}
		key := ri.Method + " " + ri.Path
		if _, ok := manifest[key]; !ok {
			t.Errorf("resource-id route %q is not classified in the authz route manifest", key)
			continue
		}
		seen[key] = true
	}
	for key := range manifest {
		if !seen[key] {
			t.Errorf("manifest route %q is not registered by router.SetupWithRepos", key)
		}
	}

	funcs := loadHandlerFuncAuthzSymbols(t)
	for key, spec := range manifest {
		if spec.exception != "" {
			if spec.policy != "" {
				t.Errorf("%s: public exception must not also declare a policy", key)
			}
			continue
		}
		if spec.policy == "" {
			t.Errorf("%s: missing policy or explicit exception", key)
			continue
		}
		syms, ok := resolveFuncAuthzSymbols(funcs, spec.handler)
		if !ok {
			t.Errorf("%s: handler %s not found in internal/handler", key, spec.handler)
			continue
		}
		if !syms[spec.policy] {
			t.Errorf("%s: handler %s does not call %s (found %v)", key, spec.handler, spec.policy, syms)
		}
	}
}

type parsedHandlerFunc struct {
	direct map[string]bool
	calls  map[string]bool
}

func loadHandlerFuncAuthzSymbols(t *testing.T) map[string]parsedHandlerFunc {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join("..", "handler", "*.go"))
	if err != nil {
		t.Fatalf("glob handler files: %v", err)
	}
	fset := token.NewFileSet()
	out := make(map[string]parsedHandlerFunc)
	for _, path := range paths {
		if strings.HasSuffix(path, "_test.go") {
			continue
		}
		file, err := parser.ParseFile(fset, path, nil, 0)
		if err != nil {
			t.Fatalf("parse %s: %v", path, err)
		}
		for _, decl := range file.Decls {
			fn, ok := decl.(*ast.FuncDecl)
			if !ok || fn.Body == nil {
				continue
			}
			direct := make(map[string]bool)
			calls := make(map[string]bool)
			ast.Inspect(fn.Body, func(n ast.Node) bool {
				switch node := n.(type) {
				case *ast.SelectorExpr:
					if id, ok := node.X.(*ast.Ident); ok && id.Name == "authz" {
						direct["authz."+node.Sel.Name] = true
					}
				case *ast.CallExpr:
					if id, ok := node.Fun.(*ast.Ident); ok {
						calls[id.Name] = true
					}
				}
				return true
			})
			key := fn.Name.Name
			if fn.Recv != nil && len(fn.Recv.List) > 0 {
				key = receiverTypeName(fn.Recv.List[0].Type) + "." + key
			}
			out[key] = parsedHandlerFunc{direct: direct, calls: calls}
		}
	}
	return out
}

func receiverTypeName(expr ast.Expr) string {
	switch t := expr.(type) {
	case *ast.StarExpr:
		return receiverTypeName(t.X)
	case *ast.Ident:
		return t.Name
	case *ast.IndexExpr:
		return receiverTypeName(t.X)
	default:
		return ""
	}
}

func resolveFuncAuthzSymbols(funcs map[string]parsedHandlerFunc, key string) (map[string]bool, bool) {
	root, ok := funcs[key]
	if !ok {
		return nil, false
	}
	syms := make(map[string]bool)
	visited := make(map[string]bool)
	var walk func(string, parsedHandlerFunc)
	walk = func(k string, fn parsedHandlerFunc) {
		if visited[k] {
			return
		}
		visited[k] = true
		for sym := range fn.direct {
			syms[sym] = true
		}
		for callee := range fn.calls {
			if helper, ok := funcs[callee]; ok {
				walk(callee, helper)
			}
		}
	}
	walk(key, root)
	return syms, true
}
