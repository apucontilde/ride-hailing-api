package service_test

import (
	"errors"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/service"
	"ride-hailing-api/tests/testutil"
)

func TestIssueVerificationCodeRequiresDevConfig(t *testing.T) {
	repo := testutil.NewMockUserRepo()
	user := &model.User{
		Email:        "dev.code@example.com",
		Phone:        "+13000000020",
		PasswordHash: "x",
		Role:         "rider",
		Status:       "active",
	}
	if err := repo.CreateUser(user); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	cfg := &config.Config{JWTSecret: "test-secret"}
	svc := service.NewAuthService(cfg, repo)

	if _, err := svc.IssueVerificationCode(user.ID, model.VerificationChannelEmail); !errors.Is(err, service.ErrVerificationIssuanceOff) {
		t.Fatalf("IssueVerificationCode without dev config = %v, want ErrVerificationIssuanceOff", err)
	}

	// DEBUG_LOGGING is logging verbosity, not an auth test capability.
	cfg.DebugLogging = true
	if _, err := svc.IssueVerificationCode(user.ID, model.VerificationChannelEmail); !errors.Is(err, service.ErrVerificationIssuanceOff) {
		t.Fatalf("IssueVerificationCode with DEBUG_LOGGING only = %v, want ErrVerificationIssuanceOff", err)
	}

	cfg.Auth.DevIssueCodes = true
	code, err := svc.IssueVerificationCode(user.ID, model.VerificationChannelEmail)
	if err != nil {
		t.Fatalf("IssueVerificationCode with AUTH_DEV_ISSUE_CODES: %v", err)
	}
	if code == "" {
		t.Fatal("IssueVerificationCode returned an empty code")
	}
	stored, err := repo.FindLatestVerificationCode(user.ID, model.VerificationChannelEmail)
	if err != nil {
		t.Fatalf("FindLatestVerificationCode: %v", err)
	}
	if stored.CodeHash == code {
		t.Fatal("verification code stored raw; want hash only")
	}
	if stored.CodeHash != service.HashVerificationCode(code) {
		t.Fatalf("stored code hash does not match HashVerificationCode")
	}
	if err := svc.VerifyEmail(user.ID, code); err != nil {
		t.Fatalf("VerifyEmail with issued code: %v", err)
	}
	if err := svc.VerifyEmail(user.ID, code); !errors.Is(err, service.ErrInvalidVerificationCode) {
		t.Fatalf("reused code error = %v, want ErrInvalidVerificationCode", err)
	}
}

func TestSocialLoginVerifiesConfiguredProviderJWT(t *testing.T) {
	repo := testutil.NewMockUserRepo()
	cfg := &config.Config{
		JWTSecret:     "jwt-secret",
		JWTAccessTTL:  time.Minute,
		JWTRefreshTTL: time.Hour,
		Auth: config.AuthConfig{
			SocialProviders: map[string]config.SocialProviderConfig{
				config.SocialDevProvider: {
					Issuer:     "https://accounts.example.test",
					Audience:   "ride-api",
					Algorithms: []string{"HS256"},
					HMACSecret: "provider-secret",
				},
			},
		},
	}
	svc := service.NewAuthService(cfg, repo)

	sign := func(secret, issuer, audience, subject, email string, expires time.Time) string {
		t.Helper()
		claims := jwt.MapClaims{
			"iss":            issuer,
			"sub":            subject,
			"aud":            audience,
			"exp":            expires.Unix(),
			"iat":            time.Now().Add(-time.Second).Unix(),
			"email":          email,
			"email_verified": true,
		}
		token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte(secret))
		if err != nil {
			t.Fatalf("sign token: %v", err)
		}
		return token
	}

	valid := sign("provider-secret", "https://accounts.example.test", "ride-api",
		"jwt-subject-1", "social.jwt@example.com", time.Now().Add(time.Hour))
	tokens, user, err := svc.SocialLogin("dev", valid)
	if err != nil {
		t.Fatalf("SocialLogin with valid provider JWT: %v", err)
	}
	if tokens == nil || tokens.AccessToken == "" || tokens.RefreshToken == "" {
		t.Fatalf("SocialLogin returned incomplete token pair: %+v", tokens)
	}
	if user == nil || user.Role != "rider" || user.Email != "social.jwt@example.com" {
		t.Fatalf("SocialLogin user = %+v, want rider social.jwt@example.com", user)
	}

	cases := []struct {
		name  string
		token string
	}{
		{"bad signature", sign("wrong-secret", "https://accounts.example.test", "ride-api", "s2", "bad.sig@example.com", time.Now().Add(time.Hour))},
		{"wrong issuer", sign("provider-secret", "https://evil.example.test", "ride-api", "s3", "bad.iss@example.com", time.Now().Add(time.Hour))},
		{"wrong audience", sign("provider-secret", "https://accounts.example.test", "other-api", "s4", "bad.aud@example.com", time.Now().Add(time.Hour))},
		{"expired", sign("provider-secret", "https://accounts.example.test", "ride-api", "s5", "expired@example.com", time.Now().Add(-time.Minute))},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, _, err := svc.SocialLogin("dev", tc.token); !errors.Is(err, service.ErrInvalidSocialToken) {
				t.Fatalf("SocialLogin error = %v, want ErrInvalidSocialToken", err)
			}
		})
	}

	if _, _, err := svc.SocialLogin("github", valid); !errors.Is(err, service.ErrSocialProviderNotConfigured) {
		t.Fatalf("unconfigured provider error = %v, want ErrSocialProviderNotConfigured", err)
	}
}

func TestProductionProviderRejectsHMACSecret(t *testing.T) {
	repo := testutil.NewMockUserRepo()
	cfg := &config.Config{
		JWTSecret:     "jwt-secret",
		JWTAccessTTL:  time.Minute,
		JWTRefreshTTL: time.Hour,
		Auth: config.AuthConfig{
			SocialProviders: map[string]config.SocialProviderConfig{
				"google": {
					Issuer:     "https://accounts.example.test",
					Audience:   "ride-api",
					Algorithms: []string{"HS256"},
					HMACSecret: "provider-secret",
				},
			},
		},
	}
	svc := service.NewAuthService(cfg, repo)
	claims := jwt.MapClaims{
		"iss": "https://accounts.example.test",
		"sub": "sub-1",
		"aud": "ride-api",
		"exp": time.Now().Add(time.Hour).Unix(),
	}
	token, err := jwt.NewWithClaims(jwt.SigningMethodHS256, claims).SignedString([]byte("provider-secret"))
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}
	if _, _, err := svc.SocialLogin("google", token); !errors.Is(err, service.ErrSocialProviderNotConfigured) {
		t.Fatalf("HMAC-configured production provider error = %v, want ErrSocialProviderNotConfigured", err)
	}
}
