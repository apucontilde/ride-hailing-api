package main

import (
	"strings"
	"testing"
)

func TestCanonicalizeSchemaNamesRewritesKeysAndRefs(t *testing.T) {
	spec := map[string]any{
		"components": map[string]any{
			"schemas": map[string]any{
				"internal_handler.RideReceiptResponse": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"ride": map[string]any{"$ref": "#/components/schemas/ride-hailing-api_internal_model.Ride"},
					},
				},
				"ride-hailing-api_internal_model.Ride": map[string]any{
					"type": "object",
					"properties": map[string]any{
						"state": map[string]any{"$ref": "#/components/schemas/ride-hailing-api_internal_features.FeatureState"},
					},
				},
				"ride-hailing-api_internal_features.FeatureState": map[string]any{"type": "string"},
				"handler.AuditLogEntry":                           map[string]any{"type": "object"},
				"client.Earnings":                                 map[string]any{"type": "object"},
				"ModelAlreadyCanonical":                           map[string]any{"type": "object"},
			},
		},
		"paths": map[string]any{
			"/x": map[string]any{
				"get": map[string]any{
					"responses": map[string]any{
						"200": map[string]any{
							"content": map[string]any{
								"application/json": map[string]any{
									"schema": map[string]any{"$ref": "#/components/schemas/internal_handler.RideReceiptResponse"},
								},
							},
						},
					},
				},
			},
		},
	}
	if err := canonicalizeSchemaNames(spec); err != nil {
		t.Fatalf("canonicalizeSchemaNames: %v", err)
	}
	schemas := spec["components"].(map[string]any)["schemas"].(map[string]any)
	want := []string{"HandlerRideReceiptResponse", "ModelRide", "FeaturesFeatureState", "HandlerAuditLogEntry", "ClientEarnings", "ModelAlreadyCanonical"}
	for _, name := range want {
		if _, ok := schemas[name]; !ok {
			t.Errorf("canonical schema %q missing from %v", name, schemas)
		}
	}
	for name := range schemas {
		if strings.Contains(name, ".") {
			t.Errorf("dotted schema key %q survived canonicalization", name)
		}
	}
	ride := schemas["HandlerRideReceiptResponse"].(map[string]any)["properties"].(map[string]any)["ride"].(map[string]any)
	if got := ride["$ref"]; got != "#/components/schemas/ModelRide" {
		t.Errorf("nested ref = %v, want canonical ModelRide", got)
	}
	state := schemas["ModelRide"].(map[string]any)["properties"].(map[string]any)["state"].(map[string]any)
	if got := state["$ref"]; got != "#/components/schemas/FeaturesFeatureState" {
		t.Errorf("nested ref = %v, want canonical FeaturesFeatureState", got)
	}
	pathRef := spec["paths"].(map[string]any)["/x"].(map[string]any)["get"].(map[string]any)["responses"].(map[string]any)["200"].(map[string]any)["content"].(map[string]any)["application/json"].(map[string]any)["schema"].(map[string]any)["$ref"]
	if pathRef != "#/components/schemas/HandlerRideReceiptResponse" {
		t.Errorf("path ref = %v, want canonical HandlerRideReceiptResponse", pathRef)
	}

	// Idempotent on already-canonical documents.
	if err := canonicalizeSchemaNames(spec); err != nil {
		t.Fatalf("second canonicalizeSchemaNames: %v", err)
	}
}

func TestCanonicalizeSchemaNamesRejectsUnknownNamespacesAndDottedKeys(t *testing.T) {
	cases := []map[string]any{
		{
			"components": map[string]any{"schemas": map[string]any{
				"other.Thing": map[string]any{"type": "object"},
			}},
		},
		{
			"components": map[string]any{"schemas": map[string]any{
				"lowercase": map[string]any{"type": "object"},
			}},
		},
		{
			"components": map[string]any{"schemas": map[string]any{
				"handler.A":          map[string]any{"type": "object"},
				"internal_handler.A": map[string]any{"type": "object"},
			}},
		},
	}
	for i, spec := range cases {
		if err := canonicalizeSchemaNames(spec); err == nil {
			t.Errorf("case %d: expected canonicalizeSchemaNames to fail", i)
		}
	}
}
