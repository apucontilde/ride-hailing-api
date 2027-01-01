package apicontract

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

func TestErrorRegistryEntriesAreWellFormed(t *testing.T) {
	seen := map[string]bool{}
	for _, spec := range Registry() {
		if spec.Code == "" || strings.ToUpper(spec.Code) != spec.Code {
			t.Errorf("code %q must be a non-empty uppercase machine code", spec.Code)
		}
		if seen[spec.Code] {
			t.Errorf("duplicate error code %q", spec.Code)
		}
		seen[spec.Code] = true
		if spec.HTTPStatus < 400 || spec.HTTPStatus > 599 {
			t.Errorf("%s status = %d, want 4xx/5xx", spec.Code, spec.HTTPStatus)
		}
		switch spec.MessageShape {
		case "fixed", "field-labeled", "contextual":
		default:
			t.Errorf("%s message_shape = %q", spec.Code, spec.MessageShape)
		}
		if spec.Description == "" {
			t.Errorf("%s missing description", spec.Code)
		}
		if spec.MetadataSchema == nil {
			t.Errorf("%s missing metadata schema", spec.Code)
		}
	}
	// The codes the contract explicitly pins.
	for _, code := range []string{
		CodeBadRequest, CodeValidationError, CodeUnauthorized, CodeForbidden,
		CodeNotFound, CodeConflict, CodeIdempotencyKeyReused,
		CodeRateLimited, CodeRateLimitUnavailable, CodePaymentUnavailable, CodeInternal,
	} {
		if _, ok := Lookup(code); !ok {
			t.Errorf("registry is missing canonical code %s", code)
		}
	}
	if _, ok := Lookup("NOT_A_REAL_CODE"); ok {
		t.Fatal("unknown code unexpectedly registered")
	}
	if !LookupRetryable(CodeRateLimited, 429) || LookupRetryable(CodePaymentUnavailable, 503) || !LookupRetryable(CodeInternal, 500) {
		t.Fatal("retryability flags drifted from the documented policy")
	}
}

func LookupRetryable(code string, status int) bool { return Retryable(code, status) }

func TestIdempotencyRegistryNormalizesGinPathsAndValidatesKeys(t *testing.T) {
	cases := []struct {
		method string
		path   string
		want   bool
	}{
		{"POST", "/api/v1/rides", true},
		{"POST", "/api/v1/rides/", true},
		{"POST", "/api/v1/rides/:id/cancel", true},
		{"POST", "/api/v1/rides/11111111-1111-1111-1111-111111111111/cancel", true},
		{"PUT", "/api/v1/rides/:id/destination", true},
		{"POST", "/api/v1/driver/rides/:id/accept", true},
		{"POST", "/api/v1/driver/rides/:id/decline", true},
		{"POST", "/api/v1/driver/rides/:id/stops/:sequence/pass", true},
		{"POST", "/api/v1/driver/rides/11111111-1111-1111-1111-111111111111/stops/2/pass", true},
		{"POST", "/api/v1/rides/:id/payment/cash-report", true},
		{"POST", "/api/v1/driver/rides/:id/payment/received", true},
		{"POST", "/api/v1/driver/rides/11111111-1111-1111-1111-111111111111/payment/received", true},
		{"POST", "/api/v1/driver/earnings/withdraw", true},
		{"PUT", "/api/v1/rider/payment-methods/11111111-1111-1111-1111-111111111111/default", true},
		{"POST", "/api/v1/promotions/apply", false},
		{"GET", "/api/v1/rides/history", false},
		{"POST", "/api/v1/auth/login", false},
	}
	for _, tc := range cases {
		if got := IdempotencyKeyRequired(tc.method, tc.path); got != tc.want {
			t.Errorf("IdempotencyKeyRequired(%s, %s) = %v, want %v", tc.method, tc.path, got, tc.want)
		}
	}

	if !ValidIdempotencyKey("rf_1") || !ValidIdempotencyKey("idem-key-1") {
		t.Fatal("ordinary keys must be valid")
	}
	for _, bad := range []string{"", "   ", "has space", "tab\tkey", strings.Repeat("a", 256)} {
		if ValidIdempotencyKey(bad) {
			t.Errorf("ValidIdempotencyKey(%q) = true, want false", bad)
		}
	}
}

func TestOpenAPIMatchesContracts(t *testing.T) {
	root := filepath.Join("..", "..")
	raw, err := os.ReadFile(filepath.Join(root, "docs", "openapi.json"))
	if err != nil {
		t.Fatalf("read docs/openapi.json: %v", err)
	}
	var spec struct {
		Swagger    string         `json:"swagger"`
		OpenAPI    string         `json:"openapi"`
		Paths      map[string]any `json:"paths"`
		Components struct {
			Schemas map[string]any `json:"schemas"`
		} `json:"components"`
		Definitions map[string]any `json:"definitions"`
		XRegistry   struct {
			Version string `json:"version"`
			Codes   []struct {
				Code       string `json:"code"`
				HTTPStatus int    `json:"http_status"`
				Retryable  bool   `json:"retryable"`
			} `json:"codes"`
		} `json:"x-error-registry"`
		XIdempotency struct {
			Version string           `json:"version"`
			Routes  []MutationPolicy `json:"routes"`
		} `json:"x-idempotency-registry"`
	}
	if err := json.Unmarshal(raw, &spec); err != nil {
		t.Fatalf("decode openapi: %v", err)
	}
	if spec.OpenAPI != "3.1.0" {
		t.Fatalf("openapi = %q, want 3.1.0", spec.OpenAPI)
	}
	if spec.Swagger != "" || spec.Definitions != nil {
		t.Fatal("spec still carries Swagger 2.0 top-level fields")
	}
	if len(spec.Components.Schemas) == 0 {
		t.Fatal("spec is missing components.schemas")
	}
	for name := range spec.Components.Schemas {
		if strings.Contains(name, ".") || name == "" || name[0] < 'A' || name[0] > 'Z' {
			t.Errorf("component schema %q is not canonical PascalCase", name)
		}
	}

	// x-error-registry matches the Go registry exactly.
	if spec.XRegistry.Version != RegistryVersion {
		t.Errorf("x-error-registry.version = %q, want %q", spec.XRegistry.Version, RegistryVersion)
	}
	gotCodes := make([]string, 0, len(spec.XRegistry.Codes))
	for _, c := range spec.XRegistry.Codes {
		gotCodes = append(gotCodes, c.Code)
		if registered, ok := Lookup(c.Code); !ok {
			t.Errorf("openapi x-error-registry has unregistered code %q", c.Code)
		} else if c.HTTPStatus != registered.HTTPStatus || c.Retryable != registered.Retryable {
			t.Errorf("openapi registry entry %s = (%d,%v), want (%d,%v)", c.Code, c.HTTPStatus, c.Retryable, registered.HTTPStatus, registered.Retryable)
		}
	}
	sort.Strings(gotCodes)
	if strings.Join(gotCodes, ",") != strings.Join(ErrorCodes(), ",") {
		t.Errorf("openapi error codes = %v, want %v", gotCodes, ErrorCodes())
	}

	// ErrorDetail.code enum is the registry code list.
	defs, _ := spec.Components.Schemas["HandlerErrorDetail"].(map[string]any)
	props, _ := defs["properties"].(map[string]any)
	codeProp, _ := props["code"].(map[string]any)
	enumRaw, _ := codeProp["enum"].([]any)
	enum := make([]string, 0, len(enumRaw))
	for _, v := range enumRaw {
		if s, ok := v.(string); ok {
			enum = append(enum, s)
		}
	}
	sort.Strings(enum)
	if strings.Join(enum, ",") != strings.Join(ErrorCodes(), ",") {
		t.Errorf("HandlerErrorDetail.code enum = %v, want %v", enum, ErrorCodes())
	}

	// Every required idempotency route exists in the spec and documents a
	// required Idempotency-Key header parameter; optional routes never claim
	// required=true.
	if spec.XIdempotency.Version != IdempotencyPolicyVersion {
		t.Errorf("x-idempotency-registry.version = %q, want %q", spec.XIdempotency.Version, IdempotencyPolicyVersion)
	}
	requiredCount := 0
	for _, policy := range MutationPolicies() {
		item, ok := spec.Paths[policy.Path].(map[string]any)
		if !ok {
			t.Errorf("idempotency registry path %s missing from openapi paths", policy.Path)
			continue
		}
		op, ok := item[strings.ToLower(policy.Method)].(map[string]any)
		if !ok {
			t.Errorf("idempotency registry operation %s %s missing from openapi", policy.Method, policy.Path)
			continue
		}
		required := false
		hasHeader := false
		if params, ok := op["parameters"].([]any); ok {
			for _, rawParam := range params {
				param, _ := rawParam.(map[string]any)
				if param["in"] == "header" && param["name"] == "Idempotency-Key" {
					hasHeader = true
					required, _ = param["required"].(bool)
				}
			}
		}
		if !hasHeader {
			t.Errorf("%s %s missing Idempotency-Key header parameter", policy.Method, policy.Path)
		}
		if required != policy.Required {
			t.Errorf("%s %s Idempotency-Key required=%v, want %v", policy.Method, policy.Path, required, policy.Required)
		}
		if policy.Required {
			requiredCount++
			responses, _ := op["responses"].(map[string]any)
			if _, ok := responses["422"]; !ok {
				t.Errorf("%s %s missing documented 422 response for Idempotency-Key validation", policy.Method, policy.Path)
			}
		}
	}
	if requiredCount == 0 {
		t.Fatal("no required idempotency routes found")
	}

	// Every emitted error code in Go source (fail() / literal envelopes) is
	// registered before use.
	codePatterns := []*regexp.Regexp{
		regexp.MustCompile(`fail\(c,\s*[^,]+,\s*"([A-Z][A-Z_]+)"`),
		regexp.MustCompile(`"code"\s*:\s*"([A-Z][A-Z_]+)"`),
		regexp.MustCompile(`"error_code",\s*"([A-Z][A-Z_]+)"`),
	}
	for _, dir := range []string{"handler", "middleware"} {
		entries, err := os.ReadDir(filepath.Join(root, "internal", dir))
		if err != nil {
			t.Fatalf("read %s: %v", dir, err)
		}
		for _, entry := range entries {
			if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".go") || strings.HasSuffix(entry.Name(), "_test.go") {
				continue
			}
			src, err := os.ReadFile(filepath.Join(root, "internal", dir, entry.Name()))
			if err != nil {
				t.Fatalf("read %s: %v", entry.Name(), err)
			}
			for _, re := range codePatterns {
				for _, match := range re.FindAllStringSubmatch(string(src), -1) {
					code := match[1]
					if _, ok := Lookup(code); !ok {
						t.Errorf("%s/%s emits unregistered error code %s", dir, entry.Name(), code)
					}
				}
			}
		}
	}
}
