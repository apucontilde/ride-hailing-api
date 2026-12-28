package main

import (
	"testing"
)

func TestToOpenAPI31ConvertsSwaggerDocument(t *testing.T) {
	swagger := map[string]any{
		"swagger":  "2.0",
		"host":     "localhost:8080",
		"basePath": "/",
		"schemes":  []any{"http"},
		"consumes": []any{"application/json"},
		"produces": []any{"application/json"},
		"securityDefinitions": map[string]any{
			"BearerAuth": map[string]any{
				"type":        "apiKey",
				"in":          "header",
				"name":        "Authorization",
				"description": "JWT",
			},
		},
		"definitions": map[string]any{
			"handler.Nullable": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"name": map[string]any{"type": "string", "x-nullable": true},
					"ref":  map[string]any{"$ref": "#/definitions/handler.Item", "x-nullable": true},
				},
			},
			"handler.Item": map[string]any{"type": "object"},
		},
		"paths": map[string]any{
			"/thing": map[string]any{
				"post": map[string]any{
					"consumes": []any{"application/json"},
					"produces": []any{"application/json"},
					"parameters": []any{
						map[string]any{
							"in": "body", "name": "body", "required": true,
							"schema": map[string]any{"$ref": "#/definitions/handler.Nullable"},
						},
						map[string]any{
							"in": "query", "name": "limit", "type": "integer", "default": 20,
						},
					},
					"responses": map[string]any{
						"200": map[string]any{
							"description": "OK",
							"schema":      map[string]any{"$ref": "#/definitions/handler.Item"},
						},
					},
				},
			},
			"/export": map[string]any{
				"get": map[string]any{
					"produces": []any{"text/csv"},
					"responses": map[string]any{
						"200": map[string]any{
							"description": "CSV",
							"schema":      map[string]any{"type": "file"},
						},
					},
				},
			},
		},
	}

	got := toOpenAPI31(swagger)
	if got["openapi"] != "3.1.0" {
		t.Fatalf("openapi = %v, want 3.1.0", got["openapi"])
	}
	for _, legacy := range []string{"swagger", "host", "basePath", "schemes", "consumes", "produces", "definitions", "securityDefinitions"} {
		if _, exists := got[legacy]; exists {
			t.Errorf("legacy field %q survived conversion", legacy)
		}
	}
	components := got["components"].(map[string]any)
	schemas := components["schemas"].(map[string]any)
	nullable := schemas["handler.Nullable"].(map[string]any)
	props := nullable["properties"].(map[string]any)
	nameType, ok := props["name"].(map[string]any)["type"].([]any)
	if !ok || len(nameType) != 2 || nameType[0] != "string" || nameType[1] != "null" {
		t.Errorf("nullable primitive type = %#v, want [string null]", props["name"])
	}
	refProp := props["ref"].(map[string]any)
	if _, hasRef := refProp["$ref"]; hasRef {
		t.Errorf("nullable $ref should be wrapped in anyOf, got %#v", refProp)
	}
	if _, hasAnyOf := refProp["anyOf"]; !hasAnyOf {
		t.Errorf("nullable $ref missing anyOf wrapper: %#v", refProp)
	}
	scheme := components["securitySchemes"].(map[string]any)["BearerAuth"].(map[string]any)
	if scheme["type"] != "http" || scheme["scheme"] != "bearer" {
		t.Errorf("BearerAuth = %#v, want http bearer", scheme)
	}

	thing := got["paths"].(map[string]any)["/thing"].(map[string]any)["post"].(map[string]any)
	if _, hasParams := thing["parameters"]; !hasParams {
		t.Error("query parameter missing after body conversion")
	}
	for _, param := range thing["parameters"].([]any) {
		p := param.(map[string]any)
		if p["in"] == "body" {
			t.Fatalf("body parameter survived conversion")
		}
		if p["name"] == "limit" {
			if p["schema"].(map[string]any)["type"] != "integer" {
				t.Errorf("query parameter schema = %#v", p["schema"])
			}
		}
	}
	if _, ok := thing["requestBody"].(map[string]any); !ok {
		t.Error("body parameter was not converted to requestBody")
	}
	okResp := thing["responses"].(map[string]any)["200"].(map[string]any)
	content := okResp["content"].(map[string]any)["application/json"].(map[string]any)
	ref := content["schema"].(map[string]any)["$ref"]
	if ref != "#/components/schemas/handler.Item" {
		t.Errorf("response ref = %v, want components/schemas ref", ref)
	}

	export := got["paths"].(map[string]any)["/export"].(map[string]any)["get"].(map[string]any)
	exportResp := export["responses"].(map[string]any)["200"].(map[string]any)
	csv := exportResp["content"].(map[string]any)["text/csv"].(map[string]any)["schema"].(map[string]any)
	if csv["type"] != "string" || csv["contentMediaType"] != "text/csv" {
		t.Errorf("file response schema = %#v, want string contentMediaType text/csv", csv)
	}

	// Conversion is idempotent when cmd/openapi is re-run on an existing 3.1 doc.
	again := toOpenAPI31(got)
	if again["openapi"] != "3.1.0" {
		t.Fatalf("second conversion openapi = %v", again["openapi"])
	}
}
