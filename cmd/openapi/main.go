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
	specPath := "docs/swagger.json"
	if len(os.Args) > 1 {
		specPath = os.Args[1]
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

	// swag --parseDependency qualifies schema keys with the full package
	// path (e.g. internal_handler, ride-hailing-api_internal_model). Restore
	// the historical short namespaces (handler./model./features.) used by the
	// generated client overlays and existing consumers.
	normalizeDefinitionNamespaces(spec)

	// Complete the contract for every operation: explicit success schemas for
	// previously synthesized handlers, idempotency header/error declarations
	// from the central registry, and error envelopes for operations that lacked
	// explicit failure responses. Admin routes added concurrently by their
	// annotations are preserved and only receive the generic registry metadata.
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
	if writeErr := os.WriteFile(specPath, append(out, '\n'), 0o644); writeErr != nil {
		fmt.Fprintf(os.Stderr, "openapi: %v\n", writeErr)
		os.Exit(1)
	}

	yamlPath := strings.TrimSuffix(specPath, ".json") + ".yaml"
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

	fmt.Printf("openapi: reconciled %d operations into OpenAPI %s (%s and %s)\n", len(runtimeList), openAPIVersion, specPath, yamlPath)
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

// normalizeDefinitionNamespaces restores the legacy short schema prefixes
// after swag --parseDependency emits fully-qualified package paths.
func normalizeDefinitionNamespaces(spec map[string]any) {
	components, _ := spec["components"].(map[string]any)
	if components == nil {
		return
	}
	definitions, _ := components["schemas"].(map[string]any)
	if definitions == nil {
		return
	}
	rename := map[string]string{}
	normalized := make(map[string]any, len(definitions))
	for name, value := range definitions {
		short := name
		switch {
		case strings.HasPrefix(name, "internal_handler."):
			short = "handler." + strings.TrimPrefix(name, "internal_handler.")
		case strings.HasPrefix(name, "ride-hailing-api_internal_model."):
			short = "model." + strings.TrimPrefix(name, "ride-hailing-api_internal_model.")
		case strings.HasPrefix(name, "ride-hailing-api_internal_features."):
			short = "features." + strings.TrimPrefix(name, "ride-hailing-api_internal_features.")
		}
		if _, exists := normalized[short]; !exists {
			rename[name] = short
			normalized[short] = value
		}
	}
	components["schemas"] = normalized
	var rewrite func(any)
	rewrite = func(node any) {
		switch v := node.(type) {
		case map[string]any:
			for key, child := range v {
				if ref, ok := child.(string); ok && strings.HasPrefix(ref, "#/components/schemas/") {
					old := strings.TrimPrefix(ref, "#/components/schemas/")
					if short, ok := rename[old]; ok {
						v[key] = "#/components/schemas/" + short
					}
				} else {
					rewrite(child)
				}
			}
		case []any:
			for i, child := range v {
				if ref, ok := child.(string); ok && strings.HasPrefix(ref, "#/components/schemas/") {
					old := strings.TrimPrefix(ref, "#/components/schemas/")
					if short, ok := rename[old]; ok {
						v[i] = "#/components/schemas/" + short
					}
				} else {
					rewrite(child)
				}
			}
		}
	}
	rewrite(spec)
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
		Summary: "List driver documents (placeholder)", SchemaRef: "#/components/schemas/handler.StubResponse", Tags: []string{"driver"},
	},
	"POST /api/v1/driver/me/documents": {
		Summary: "Submit driver documents (placeholder)", SchemaRef: "#/components/schemas/handler.StubResponse", Tags: []string{"driver"},
	},
	"GET /api/v1/driver/me/vehicle": {
		Summary: "Get driver vehicle (placeholder)", SchemaRef: "#/components/schemas/handler.StubResponse", Tags: []string{"driver"},
	},
	"PUT /api/v1/driver/me/vehicle": {
		Summary: "Update driver vehicle (placeholder)", SchemaRef: "#/components/schemas/handler.StubResponse", Tags: []string{"driver"},
	},
	"GET /api/v1/geo/isochrone": {
		Summary: "Get an isochrone (placeholder)", SchemaRef: "#/components/schemas/handler.StubResponse", Tags: []string{"geo"},
	},
	"GET /api/v1/driver/rides/current": {
		Summary: "Get the driver's current ride", SchemaRef: "#/components/schemas/handler.RideWithStopsResponse", Tags: []string{"rides"},
	},
	"GET /api/v1/driver/rides/history": {
		Summary: "List driver ride history", SchemaRef: "#/components/schemas/handler.RideListResponse", Tags: []string{"rides"},
	},
	"GET /api/v1/driver/rides/{id}": {
		Summary: "Get a ride for the assigned driver", SchemaRef: "#/components/schemas/handler.RideWithStopsResponse", Tags: []string{"rides"},
	},
	"POST /api/v1/driver/rides/{id}/rate": {
		Summary: "Rate a completed ride as the driver", SchemaRef: "#/components/schemas/handler.MessageResponse", Tags: []string{"rides"},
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
	if detail, ok := definitions["handler.ErrorDetail"].(map[string]any); ok {
		detail["required"] = []any{"code", "message"}
		if props, ok := detail["properties"].(map[string]any); ok {
			if codeProp, ok := props["code"].(map[string]any); ok {
				codeProp["enum"] = toAnySlice(apicontract.ErrorCodes())
				codeProp["description"] = "Canonical machine error code from x-error-registry (version " + apicontract.RegistryVersion + ")"
			}
		}
	}
	if envelope, ok := definitions["handler.ErrorResponse"].(map[string]any); ok {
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
					setJSONResponseSchema(resp, "#/components/schemas/handler.ErrorResponse")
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
				setJSONResponseSchema(internal, "#/components/schemas/handler.ErrorResponse")
				responses["500"] = internal
			}
			auth, _ := op["security"].([]any)
			if len(auth) > 0 {
				if _, ok := responses["401"]; !ok {
					unauthorized := map[string]any{
						"description": "Authentication required",
					}
					setJSONResponseSchema(unauthorized, "#/components/schemas/handler.ErrorResponse")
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
				setJSONResponseSchema(validation, "#/components/schemas/handler.ErrorResponse")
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
