package handler

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

const (
	adminMutationBodyBytes = 64 * 1024
	maxAdminReasonRunes    = 500
	maxAdminIdempotencyLen = 255
)

func parseAdminLimit(c *gin.Context) (int, error) {
	raw := strings.TrimSpace(c.Query("limit"))
	if raw == "" {
		return repository.DefaultAdminPageLimit, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n <= 0 {
		return 0, fmt.Errorf("limit must be a positive integer")
	}
	if n > repository.MaxAdminPageLimit {
		n = repository.MaxAdminPageLimit
	}
	return n, nil
}

func parseAdminTimeQuery(raw, field string) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, nil
	}
	t, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return time.Time{}, fmt.Errorf("%s must be an RFC3339 timestamp", field)
	}
	return t.UTC(), nil
}

// adminIdempotencyKey resolves the replay key from middleware context, the
// Idempotency-Key header, or the optional body field (header wins over body).
func adminIdempotencyKey(c *gin.Context, bodyKey string) string {
	if raw, ok := c.Get("idempotency_key"); ok {
		if s, ok := raw.(string); ok && strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	if header := strings.TrimSpace(c.GetHeader("Idempotency-Key")); header != "" {
		return header
	}
	return strings.TrimSpace(bodyKey)
}

func requireAdminMutationContext(c *gin.Context, reason, bodyKey string) (idempotencyKey string, ok bool) {
	reason = strings.TrimSpace(reason)
	if reason == "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "reason is required", nil)
		return "", false
	}
	if len([]rune(reason)) > maxAdminReasonRunes {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR",
			fmt.Sprintf("reason must be %d characters or fewer", maxAdminReasonRunes), nil)
		return "", false
	}
	key := adminIdempotencyKey(c, bodyKey)
	if key == "" {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "idempotency_key is required", nil)
		return "", false
	}
	if len(key) > maxAdminIdempotencyLen {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "Invalid Idempotency-Key", nil)
		return "", false
	}
	return key, true
}

// writeAdminError maps service/repository errors to the standard envelope.
func writeAdminError(c *gin.Context, err error, notFound, conflict, internal string) {
	var verr *service.ValidationError
	if errors.As(err, &verr) {
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", verr.Message, err)
		return
	}
	switch {
	case errors.Is(err, repository.ErrInvalidAdminCursor):
		fail(c, http.StatusUnprocessableEntity, "VALIDATION_ERROR", "invalid cursor", err)
	case errors.Is(err, repository.ErrNotFound):
		fail(c, http.StatusNotFound, "NOT_FOUND", notFound, err)
	case errors.Is(err, repository.ErrConflict), errors.Is(err, repository.ErrStaleVersion):
		fail(c, http.StatusConflict, "CONFLICT", conflict, err)
	default:
		fail(c, http.StatusInternalServerError, "INTERNAL", internal, err)
	}
}

func maskEmail(email string) string {
	email = strings.TrimSpace(email)
	if email == "" {
		return ""
	}
	at := strings.IndexByte(email, '@')
	if at <= 0 {
		return "***"
	}
	local, domain := email[:at], email[at+1:]
	if len(local) <= 1 {
		return "*@" + domain
	}
	return local[:1] + "***@" + domain
}

func maskPhone(phone string) string {
	phone = strings.TrimSpace(phone)
	if phone == "" {
		return ""
	}
	if len(phone) <= 4 {
		return "***"
	}
	return "***" + phone[len(phone)-4:]
}
