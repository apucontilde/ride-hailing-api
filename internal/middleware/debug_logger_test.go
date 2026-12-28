package middleware

import (
	"bytes"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestMaskSensitiveRedsCardDataAndKeepsNormalFields(t *testing.T) {
	body := `{
		"method_type":"card",
		"brand":"visa",
		"last4":"4242",
		"card_number":"4111111111111111",
		"PAN":"4111 1111 1111 1111",
		"cvv":"123",
		"cvc":"456",
		"card_cvc":"789",
		"card-cvc":"321",
		"CardNumber":"5555555555554444",
		"security_code":"999",
		"security-code":"888"
	}`
	masked := string(maskSensitive([]byte(body)))

	for _, secret := range []string{
		"4111111111111111",
		"4111 1111 1111 1111",
		`"123"`,
		`"456"`,
		`"789"`,
		`"321"`,
		"5555555555554444",
		`"999"`,
		`"888"`,
	} {
		if strings.Contains(masked, secret) {
			t.Fatalf("maskSensitive leaked %q: %s", secret, masked)
		}
	}
	if !strings.Contains(masked, `"method_type":"card"`) || !strings.Contains(masked, `"last4":"4242"`) {
		t.Fatalf("maskSensitive removed normal debug fields: %s", masked)
	}
}

func TestDebugLoggerMasksRejectedPaymentMethodCardBody(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var logBuf bytes.Buffer
	prevWriter := log.Writer()
	prevFlags := log.Flags()
	log.SetOutput(&logBuf)
	log.SetFlags(0)
	t.Cleanup(func() {
		log.SetOutput(prevWriter)
		log.SetFlags(prevFlags)
	})

	r := gin.New()
	r.Use(DebugLogger())
	r.POST("/api/v1/rider/payment-methods", func(c *gin.Context) {
		c.JSON(http.StatusUnprocessableEntity, gin.H{
			"error": gin.H{"code": "VALIDATION_ERROR", "message": "Invalid card_number"},
		})
	})

	reqBody := `{"method_type":"card","brand":"visa","last4":"4242","exp_month":12,"exp_year":2030,"card_number":"4111111111111111","cvv":"123","pan":"4111111111111111","card_cvc":"456","security_code":"789"}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/rider/payment-methods", strings.NewReader(reqBody))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	r.ServeHTTP(w, req)

	logged := logBuf.String()
	if !strings.Contains(logged, "[DEBUG] REQ POST") {
		t.Fatalf("debug request log missing: %s", logged)
	}
	for _, secret := range []string{"4111111111111111", `"123"`, `"456"`, `"789"`} {
		if strings.Contains(logged, secret) {
			t.Fatalf("debug log leaked %q: %s", secret, logged)
		}
	}
	if !strings.Contains(logged, `"method_type":"card"`) || !strings.Contains(logged, `"last4":"4242"`) {
		t.Fatalf("debug log lost normal fields: %s", logged)
	}
}
