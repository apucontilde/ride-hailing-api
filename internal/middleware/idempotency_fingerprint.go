package middleware

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"

	"ride-hailing-api/internal/apicontract"
)

const idempotencyFingerprintVersion = "v1:"

// idempotencyRequestFingerprint binds an Idempotency-Key to one logical request:
// HTTP method, matched route template, concrete path, canonical query string and
// a canonicalized JSON body (falling back to exact bytes for non-JSON bodies).
// A retry that differs in any of these dimensions is a key reuse conflict.
func idempotencyRequestFingerprint(r *http.Request, routePath string, body []byte) string {
	if r == nil {
		return idempotencyFingerprintVersion + "empty"
	}
	var b strings.Builder
	writeFingerprintField(&b, strings.ToUpper(r.Method))
	writeFingerprintField(&b, routePath)
	writeFingerprintField(&b, apicontract.NormalizePath(r.URL.Path))
	writeFingerprintField(&b, canonicalQuery(r.URL.RawQuery))
	writeFingerprintField(&b, canonicalRequestBody(body))
	sum := sha256.Sum256([]byte(b.String()))
	return idempotencyFingerprintVersion + hex.EncodeToString(sum[:])
}

func writeFingerprintField(b *strings.Builder, value string) {
	b.WriteString(strconv.Itoa(len(value)))
	b.WriteByte(':')
	b.WriteString(value)
	b.WriteByte('|')
}

func canonicalQuery(raw string) string {
	if strings.TrimSpace(raw) == "" {
		return ""
	}
	values, err := url.ParseQuery(raw)
	if err != nil {
		return "raw:" + raw
	}
	for key := range values {
		sort.Strings(values[key])
	}
	return values.Encode()
}

func canonicalRequestBody(body []byte) string {
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		return "empty"
	}
	if json.Valid(trimmed) {
		decoder := json.NewDecoder(bytes.NewReader(trimmed))
		decoder.UseNumber()
		var value any
		if err := decoder.Decode(&value); err == nil {
			var extra any
			if err := decoder.Decode(&extra); err == io.EOF {
				if canonical, err := json.Marshal(value); err == nil {
					return "json:" + string(canonical)
				}
			}
		}
	}
	return "raw:" + string(body)
}

func readAndRestoreRequestBody(r *http.Request) ([]byte, error) {
	if r == nil || r.Body == nil {
		return nil, nil
	}
	body, err := io.ReadAll(r.Body)
	_ = r.Body.Close()
	r.Body = io.NopCloser(bytes.NewReader(body))
	return body, err
}
