// Command openapi reconciles the swag-generated OpenAPI document against the
// routes actually registered in the router, so the spec always matches the
// code. It fills in any route swag could not associate with an annotated
// handler, drops routes that no longer exist, and guarantees unique
// operationIds.
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"

	"github.com/gin-gonic/gin"
	"gopkg.in/yaml.v3"

	"ride-hailing-api/internal/apicontract"
	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/router"
)

type route struct {
	method string
	path   string
}

func main() {
	// Usage: openapi [input.json [output.json]]
	// The input defaults to the canonical docs/openapi.json; when an explicit
	// input is a temporary swag document, pass the canonical output path as the
	// second argument. The YAML sibling is always written next to the output.
	specPath := "docs/openapi.json"
	if len(os.Args) > 1 {
		specPath = os.Args[1]
	}
	outPath := specPath
	if len(os.Args) > 2 {
		outPath = os.Args[2]
	}

	gin.SetMode(gin.ReleaseMode)
	engine := router.SetupWithRepos(&config.Config{
		PlacesMaxRadiusM:   50000,
		PlacesDefaultLimit: 10,
	}, nil, nil, nil, nil, nil, nil)

	raw, err := os.ReadFile(specPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "openapi: %v\n", err)
		os.Exit(1)
	}

	var spec map[string]any
	if jsonErr := json.Unmarshal(raw, &spec); jsonErr != nil {
		fmt.Fprintf(os.Stderr, "openapi: invalid JSON in %s: %v\n", specPath, jsonErr)
		os.Exit(1)
	}
	spec = toOpenAPI31(spec)

	paths, ok := spec["paths"].(map[string]any)
	if !ok {
		paths = map[string]any{}
		spec["paths"] = paths
	}

	// Enumerate the routes actually registered in the router.
	runtime := map[string]bool{}
	var runtimeList []route
	for _, r := range engine.Routes() {
		if r.Method == "HEAD" || r.Method == "OPTIONS" {
			continue
		}
		openPath := ginPathToOpen(r.Path)
		if strings.HasPrefix(openPath, "/docs") {
			continue // swagger UI / spec endpoints are not part of the API surface
		}
		key := normalizeKey(r.Method, openPath)
		if runtime[key] {
			continue
		}
		runtime[key] = true
		runtimeList = append(runtimeList, route{method: r.Method, path: openPath})
	}

	// Canonicalize spec path keys (strip trailing slashes) so empty-suffix
	// registrations like rides.POST("") match their gin runtime path.
	for path := range paths {
		trimmed := strings.TrimRight(path, "/")
		if trimmed == path {
			continue
		}
		target := ensureMap(paths, trimmed)
		for method, op := range paths[path].(map[string]any) {
			if _, exists := target[method]; !exists {
				target[method] = op
			}
		}
		delete(paths, path)
	}

	// Fill in any registered route swag missed.
	for _, rt := range runtimeList {
		item := ensureMap(paths, rt.path)
		method := strings.ToLower(rt.method)
		if _, exists := item[method]; exists {
			continue
		}
		op := map[string]any{
			"tags":        []string{tagFor(rt.path)},
			"summary":     rt.method + " " + rt.path,
			"operationId": defaultOpID(rt.method, rt.path),
			"responses": map[string]any{
				"200": map[string]any{"description": "OK"},
			},
		}
		if !isPublic(rt.method, rt.path) {
			op["security"] = []any{map[string]any{"BearerAuth": []any{}}}
		}
		if ps := pathParams(rt.path); len(ps) > 0 {
			params := make([]any, 0, len(ps))
			for _, p := range ps {
				params = append(params, map[string]any{
					"name":     p,
					"in":       "path",
					"required": true,
					"schema":   map[string]any{"type": "string"},
				})
			}
			op["parameters"] = params
		}
		item[method] = op
	}

	// Drop operations whose route is no longer registered.
	for path := range paths {
		item, _ := paths[path].(map[string]any)
		for method := range item {
			if !runtime[normalizeKey(method, path)] {
				delete(item, method)
			}
		}
		if len(item) == 0 {
			delete(paths, path)
		}
	}

	// swag --parseDependency qualifies schema keys with the provider package
	// (e.g. internal_handler, ride-hailing-api_internal_model). Canonicalize
	// every component key to an explicit PascalCase name so the spec and the
	// generated client have a single stable schema namespace.
	if canonicalErr := canonicalizeSchemaNames(spec); canonicalErr != nil {
		fmt.Fprintf(os.Stderr, "openapi: %v\n", canonicalErr)
		os.Exit(1)
	}

	// Complete the contract for every operation: explicit success schemas for
	// previously synthesized handlers, idempotency header/error declarations
	// from the central registry, and error envelopes for operations that lacked
	// explicit failure responses. Admin routes added concurrently by their
	// annotations are preserved and only receive the generic registry metadata.
	applyContractSchemas(spec)
	applyContractOverrides(paths)
	applyErrorContract(spec, paths)
	applyIdempotencyContract(paths)
	applyErrorRegistryExtensions(spec)

	// Guarantee unique operationIds.
	counts := map[string]int{}
	for path, rawItem := range paths {
		for method, rawOp := range rawItem.(map[string]any) {
			op, _ := rawOp.(map[string]any)
			if op == nil {
				continue
			}
			id, _ := op["operationId"].(string)
			if id == "" {
				id = defaultOpID(strings.ToUpper(method), path)
			}
			counts[id]++
			if counts[id] > 1 {
				id = fmt.Sprintf("%s-%d", id, counts[id])
			}
			op["operationId"] = id
		}
	}

	out, err := json.MarshalIndent(spec, "", "  ")
	if err != nil {
		fmt.Fprintf(os.Stderr, "openapi: %v\n", err)
		os.Exit(1)
	}
	if writeErr := os.WriteFile(outPath, append(out, '\n'), 0o644); writeErr != nil {
		fmt.Fprintf(os.Stderr, "openapi: %v\n", writeErr)
		os.Exit(1)
	}

	yamlPath := strings.TrimSuffix(outPath, ".json") + ".yaml"
	yamlOut, err := yaml.Marshal(spec)
	if err != nil {
		fmt.Fprintf(os.Stderr, "openapi: %v\n", err)
		os.Exit(1)
	}
	var back map[string]any
	if err := yaml.Unmarshal(yamlOut, &back); err != nil {
		fmt.Fprintf(os.Stderr, "openapi: generated YAML failed to parse: %v\n", err)
		os.Exit(1)
	}
	if err := os.WriteFile(yamlPath, yamlOut, 0o644); err != nil {
		fmt.Fprintf(os.Stderr, "openapi: %v\n", err)
		os.Exit(1)
	}

	fmt.Printf("openapi: reconciled %d operations into OpenAPI %s (%s and %s)\n", len(runtimeList), openAPIVersion, outPath, yamlPath)
}

var publicRoutes = map[string]bool{
	"GET /health":                               true,
	"GET /health/ready":                         true,
	"GET /api/v1/version":                       true,
	"POST /api/v1/auth/register":                true,
	"POST /api/v1/auth/login":                   true,
	"POST /api/v1/auth/refresh":                 true,
	"POST /api/v1/auth/forgot-password":         true,
	"POST /api/v1/auth/reset-password":          true,
	"POST /api/v1/auth/social":                  true,
	"POST /api/v1/payments/webhooks/{provider}": true,
}

func isPublic(method, path string) bool {
	return publicRoutes[method+" "+strings.TrimRight(path, "/")]
}

func normalizeKey(method, path string) string {
	return strings.ToLower(method) + " " + strings.TrimRight(path, "/")
}

func ensureMap(m map[string]any, key string) map[string]any {
	item, ok := m[key].(map[string]any)
	if !ok {
		item = map[string]any{}
		m[key] = item
	}
	return item
}

// ginPathToOpen converts a gin route path (:id) to OpenAPI form ({id}).
func ginPathToOpen(p string) string {
	segments := strings.Split(p, "/")
	var b strings.Builder
	b.Grow(len(p))
	for i, s := range segments {
		if i > 0 {
			b.WriteByte('/')
		}
		if len(s) > 1 && (s[0] == ':' || s[0] == '*') {
			b.WriteByte('{')
			b.WriteString(s[1:])
			b.WriteByte('}')
		} else {
			b.WriteString(s)
		}
	}
	return b.String()
}

func pathParams(p string) []string {
	var out []string
	for _, s := range strings.Split(p, "/") {
		if len(s) > 2 && s[0] == '{' && s[len(s)-1] == '}' {
			out = append(out, s[1:len(s)-1])
		}
	}
	return out
}

func tagFor(path string) string {
	segs := strings.Split(strings.Trim(path, "/"), "/")
	for _, s := range segs {
		if strings.HasPrefix(s, "{") || s == "api" || s == "v1" || s == "ws" {
			continue
		}
		return s
	}
	return "default"
}

// canonicalComponentName maps a swag-emitted definition name (package-
// qualified or already canonical) to its single canonical PascalCase form:
//
//	handler.RideReceiptResponse / internal_handler.RideReceiptResponse -> HandlerRideReceiptResponse
//	model.Ride / ride-hailing-api_internal_model.Ride                  -> ModelRide
//	features.FeatureState / ride-hailing-api_internal_features.FeatureState -> FeaturesFeatureState
//	client.Earnings                                                    -> ClientEarnings
func canonicalComponentName(name string) (string, error) {
	dot := strings.IndexByte(name, '.')
	if dot < 0 {
		if name == "" {
			return "", fmt.Errorf("empty schema component name")
		}
		if name[0] >= 'A' && name[0] <= 'Z' {
			return name, nil
		}
		return "", fmt.Errorf("schema component %q is not canonical PascalCase", name)
	}
	prefix, rest := name[:dot], name[dot+1:]
	if rest == "" || strings.Contains(rest, ".") {
		return "", fmt.Errorf("unexpected schema component name %q", name)
	}
	var namespace string
	switch prefix {
	case "handler", "internal_handler":
		namespace = "Handler"
	case "model", "ride-hailing-api_internal_model":
		namespace = "Model"
	case "features", "ride-hailing-api_internal_features":
		namespace = "Features"
	case "client":
		namespace = "Client"
	default:
		return "", fmt.Errorf("unrecognized schema namespace %q in component %q", prefix, name)
	}
	canonical := namespace + strings.ToUpper(rest[:1]) + rest[1:]
	if canonical[0] < 'A' || canonical[0] > 'Z' {
		return "", fmt.Errorf("schema component %q is not canonical PascalCase", canonical)
	}
	return canonical, nil
}

// canonicalizeSchemaNames rewrites every components.schemas key and all local
// schema $refs to the single canonical PascalCase namespace. It is idempotent
// and fails on unknown namespaces or collisions instead of preserving a legacy
// dotted alias.
func canonicalizeSchemaNames(spec map[string]any) error {
	components, _ := spec["components"].(map[string]any)
	if components == nil {
		return nil
	}
	definitions, _ := components["schemas"].(map[string]any)
	if definitions == nil {
		return nil
	}
	rename := make(map[string]string, len(definitions))
	canonical := make(map[string]any, len(definitions))
	origin := make(map[string]string, len(definitions))
	for name, value := range definitions {
		newName, err := canonicalComponentName(name)
		if err != nil {
			return err
		}
		if previous, exists := origin[newName]; exists && previous != name {
			return fmt.Errorf("schema name collision after canonicalization: %q and %q -> %q", previous, name, newName)
		}
		rename[name] = newName
		origin[newName] = name
		canonical[newName] = value
	}
	components["schemas"] = canonical

	var rewrite func(any) error
	rewrite = func(node any) error {
		switch v := node.(type) {
		case map[string]any:
			for key, child := range v {
				if ref, ok := child.(string); ok && strings.HasPrefix(ref, "#/components/schemas/") {
					old := strings.TrimPrefix(ref, "#/components/schemas/")
					newName, ok := rename[old]
					if !ok {
						return fmt.Errorf("schema ref %q targets unknown component %q", ref, old)
					}
					v[key] = "#/components/schemas/" + newName
				} else if err := rewrite(child); err != nil {
					return err
				}
			}
		case []any:
			for i, child := range v {
				if ref, ok := child.(string); ok && strings.HasPrefix(ref, "#/components/schemas/") {
					old := strings.TrimPrefix(ref, "#/components/schemas/")
					newName, ok := rename[old]
					if !ok {
						return fmt.Errorf("schema ref %q targets unknown component %q", ref, old)
					}
					v[i] = "#/components/schemas/" + newName
				} else if err := rewrite(child); err != nil {
					return err
				}
			}
		}
		return nil
	}
	return rewrite(spec)
}

// contractSchemas supplies component definitions referenced by
// contractOverrides when no swag annotation pulls the Go DTO into the
// generated document. Canonical PascalCase keys match the canonicalized swag
// definitions so re-running cmd/openapi over an already reconciled spec stays
// idempotent.
var contractSchemas = map[string]any{
	"HandlerStubResponse": map[string]any{
		"type":     "object",
		"required": []any{"status", "message"},
		"properties": map[string]any{
			"status":  map[string]any{"type": "string"},
			"message": map[string]any{"type": "string"},
		},
	},
}

func applyContractSchemas(spec map[string]any) {
	components, ok := spec["components"].(map[string]any)
	if !ok {
		components = map[string]any{}
		spec["components"] = components
	}
	schemas, ok := components["schemas"].(map[string]any)
	if !ok {
		schemas = map[string]any{}
		components["schemas"] = schemas
	}
	for name, schema := range contractSchemas {
		if _, exists := schemas[name]; !exists {
			schemas[name] = schema
		}
	}
}

// contractOverride supplies the documented success shape for routes whose
// handlers predate complete swag annotations (or are intentionally not JSON;
// e.g. the WebSocket upgrade). It is applied only to the existing operation so
// route presence stays governed by the live router.
type contractOverride struct {
	Summary     string
	Description string
	SchemaRef   string
	NoSchema    bool
	Status      string
	Tags        []string
}

var contractOverrides = map[string]contractOverride{
	"GET /api/v1/driver/me/documents": {
		Summary: "List driver documents (placeholder)", SchemaRef: "#/components/schemas/HandlerStubResponse", Tags: []string{"driver"},
	},
	"POST /api/v1/driver/me/documents": {
		Summary: "Submit driver documents (placeholder)", SchemaRef: "#/components/schemas/HandlerStubResponse", Tags: []string{"driver"},
	},
	"GET /api/v1/driver/me/vehicle": {
		Summary: "Get driver vehicle (placeholder)", SchemaRef: "#/components/schemas/HandlerStubResponse", Tags: []string{"driver"},
	},
	"PUT /api/v1/driver/me/vehicle": {
		Summary: "Update driver vehicle (placeholder)", SchemaRef: "#/components/schemas/HandlerStubResponse", Tags: []string{"driver"},
	},
	"GET /api/v1/geo/isochrone": {
		Summary: "Get an isochrone (placeholder)", SchemaRef: "#/components/schemas/HandlerStubResponse", Tags: []string{"geo"},
	},
	"GET /api/v1/driver/rides/current": {
		Summary: "Get the driver's current ride", SchemaRef: "#/components/schemas/HandlerRideWithStopsResponse", Tags: []string{"rides"},
	},
	"GET /api/v1/driver/rides/history": {
		Summary: "List driver ride history", SchemaRef: "#/components/schemas/HandlerRideListResponse", Tags: []string{"rides"},
	},
	"GET /api/v1/driver/rides/{id}": {
		Summary: "Get a ride for the assigned driver", SchemaRef: "#/components/schemas/HandlerRideWithStopsResponse", Tags: []string{"rides"},
	},
	"POST /api/v1/driver/rides/{id}/rate": {
		Summary: "Rate a completed ride as the driver", SchemaRef: "#/components/schemas/HandlerMessageResponse", Tags: []string{"rides"},
	},
	"GET /ws": {
		Summary: "Open a WebSocket connection", Description: "Protocol upgrade to WebSocket (101 Switching Protocols). Message shapes are documented in RIDER_API_GUIDE.md `## WebSocket`.",
		NoSchema: true, Status: "101", Tags: []string{"websocket"},
	},
}

func applyContractOverrides(paths map[string]any) {
	for key, override := range contractOverrides {
		parts := strings.SplitN(key, " ", 2)
		if len(parts) != 2 {
			continue
		}
		item, ok := paths[parts[1]].(map[string]any)
		if !ok {
			continue
		}
		op, ok := item[strings.ToLower(parts[0])].(map[string]any)
		if !ok {
			continue
		}
		if override.Summary != "" {
			op["summary"] = override.Summary
		}
		if override.Description != "" {
			op["description"] = override.Description
		}
		if len(override.Tags) > 0 {
			op["tags"] = toAnySlice(override.Tags)
		}
		status := override.Status
		if status == "" {
			if _, has200 := op["responses"].(map[string]any)["200"]; has200 {
				status = "200"
			} else if _, has201 := op["responses"].(map[string]any)["201"]; has201 {
				status = "201"
			}
		}
		if status == "" {
			continue
		}
		responses := ensureResponseMap(op)
		if override.NoSchema {
			if _, exists := responses[status]; !exists {
				responses[status] = map[string]any{"description": httpStatusText(status)}
			}
			if status == "101" {
				delete(responses, "200")
			}
			continue
		}
		resp, _ := responses[status].(map[string]any)
		if resp == nil {
			resp = map[string]any{}
			responses[status] = resp
		}
		if override.SchemaRef != "" {
			setJSONResponseSchema(resp, override.SchemaRef)
		}
		if desc, _ := resp["description"].(string); desc == "" || desc == "OK" {
			resp["description"] = override.Summary
		}
	}
}

func setJSONResponseSchema(resp map[string]any, ref string) {
	content, _ := resp["content"].(map[string]any)
	if content == nil {
		content = map[string]any{}
		resp["content"] = content
	}
	entry, _ := content["application/json"].(map[string]any)
	if entry == nil {
		entry = map[string]any{}
		content["application/json"] = entry
	}
	entry["schema"] = map[string]any{"$ref": ref}
}

func responseHasSchema(resp map[string]any) bool {
	content, _ := resp["content"].(map[string]any)
	if len(content) == 0 {
		return false
	}
	for _, raw := range content {
		if entry, ok := raw.(map[string]any); ok {
			if _, exists := entry["schema"]; exists {
				return true
			}
		}
	}
	return false
}

func applyErrorContract(spec map[string]any, paths map[string]any) {
	components, _ := spec["components"].(map[string]any)
	definitions, _ := components["schemas"].(map[string]any)
	if detail, ok := definitions["HandlerErrorDetail"].(map[string]any); ok {
		detail["required"] = []any{"code", "message"}
		if props, ok := detail["properties"].(map[string]any); ok {
			if codeProp, ok := props["code"].(map[string]any); ok {
				codeProp["enum"] = toAnySlice(apicontract.ErrorCodes())
				codeProp["description"] = "Canonical machine error code from x-error-registry (version " + apicontract.RegistryVersion + ")"
			}
		}
	}
	if envelope, ok := definitions["HandlerErrorResponse"].(map[string]any); ok {
		envelope["required"] = []any{"error"}
	}

	for path, rawItem := range paths {
		item, _ := rawItem.(map[string]any)
		for method, rawOp := range item {
			op, _ := rawOp.(map[string]any)
			if op == nil {
				continue
			}
			responses := ensureResponseMap(op)
			key := strings.ToUpper(method) + " " + path
			if key == "GET /ws" || key == "GET /health" || key == "GET /health/ready" {
				// Health readiness has its own non-envelope 503; ws is an upgrade.
				continue
			}
			// Ensure the standard error envelope is documented for every
			// failure status that lacks a schema.
			for code, rawResp := range responses {
				if len(code) != 3 || (code[0] != '4' && code[0] != '5') {
					continue
				}
				resp, _ := rawResp.(map[string]any)
				if resp == nil {
					continue
				}
				if !responseHasSchema(resp) {
					setJSONResponseSchema(resp, "#/components/schemas/HandlerErrorResponse")
				}
			}
			hasFailure := false
			for code := range responses {
				if len(code) == 3 && (code[0] == '4' || code[0] == '5') {
					hasFailure = true
					break
				}
			}
			if !hasFailure {
				internal := map[string]any{
					"description": "Internal failure (standard error envelope)",
				}
				setJSONResponseSchema(internal, "#/components/schemas/HandlerErrorResponse")
				responses["500"] = internal
			}
			auth, _ := op["security"].([]any)
			if len(auth) > 0 {
				if _, ok := responses["401"]; !ok {
					unauthorized := map[string]any{
						"description": "Authentication required",
					}
					setJSONResponseSchema(unauthorized, "#/components/schemas/HandlerErrorResponse")
					responses["401"] = unauthorized
				}
			}
		}
	}
}

func applyIdempotencyContract(paths map[string]any) {
	for _, policy := range apicontract.MutationPolicies() {
		item, ok := paths[policy.Path].(map[string]any)
		if !ok {
			continue
		}
		op, ok := item[strings.ToLower(policy.Method)].(map[string]any)
		if !ok {
			continue
		}
		params, _ := op["parameters"].([]any)
		description := "Idempotency key for replay-safe mutations"
		if policy.Required {
			description = "Required idempotency key (1-255 visible ASCII characters). Missing/malformed -> 422 VALIDATION_ERROR."
		} else if policy.Note != "" {
			description = "Optional idempotency key: " + policy.Note
		}
		found := false
		for _, rawParam := range params {
			param, _ := rawParam.(map[string]any)
			if param["in"] == "header" && param["name"] == "Idempotency-Key" {
				param["required"] = policy.Required
				param["description"] = description
				param["schema"] = map[string]any{"type": "string"}
				found = true
			}
		}
		if !found {
			params = append(params, map[string]any{
				"name":        "Idempotency-Key",
				"in":          "header",
				"schema":      map[string]any{"type": "string"},
				"required":    policy.Required,
				"description": description,
			})
		}
		op["parameters"] = params
		op["x-idempotency-required"] = policy.Required
		op["x-idempotency-category"] = policy.Category
		if policy.Required {
			responses := ensureResponseMap(op)
			if _, ok := responses["422"]; !ok {
				validation := map[string]any{
					"description": "Validation error (including missing/malformed Idempotency-Key)",
				}
				setJSONResponseSchema(validation, "#/components/schemas/HandlerErrorResponse")
				responses["422"] = validation
			}
		}
	}
}

func applyErrorRegistryExtensions(spec map[string]any) {
	spec["x-error-registry"] = map[string]any{
		"version": apicontract.RegistryVersion,
		"codes":   apicontract.Registry(),
	}
	spec["x-idempotency-registry"] = map[string]any{
		"version": apicontract.IdempotencyPolicyVersion,
		"routes":  apicontract.MutationPolicies(),
	}
	spec["x-cursor-pagination"] = apicontract.CursorPaginationContract()
}

func ensureResponseMap(op map[string]any) map[string]any {
	responses, ok := op["responses"].(map[string]any)
	if !ok {
		responses = map[string]any{}
		op["responses"] = responses
	}
	return responses
}

func toAnySlice(values []string) []any {
	out := make([]any, len(values))
	for i, v := range values {
		out[i] = v
	}
	return out
}

func httpStatusText(code string) string {
	switch code {
	case "101":
		return "Switching Protocols"
	case "200":
		return "OK"
	case "201":
		return "Created"
	default:
		return "Response"
	}
}

func defaultOpID(method, path string) string {
	var parts []string
	for _, s := range strings.Split(strings.Trim(path, "/"), "/") {
		if strings.HasPrefix(s, "{") {
			parts = append(parts, "ByID")
		} else if s != "api" && s != "v1" {
			parts = append(parts, s)
		}
	}
	base := strings.Join(parts, "-")
	if base == "" {
		base = "Root"
	}
	first := strings.ToUpper(base[:1])
	return strings.ToLower(method) + first + base[1:]
}
