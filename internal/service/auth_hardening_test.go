package service_test

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/service"
	"ride-hailing-api/tests/testutil"
)

func newDevService(t *testing.T, mutate func(*config.Config)) (*service.AuthService, *testutil.MockUserRepo, *model.User) {
	t.Helper()
	repo := testutil.NewMockUserRepo()
	user := &model.User{
		Email:        "hardening@example.com",
		Phone:        "+13000000099",
		PasswordHash: "x",
		Role:         "rider",
		Status:       "active",
	}
	if err := repo.CreateUser(user); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	cfg := &config.Config{
		JWTSecret:     "test-secret",
		JWTAccessTTL:  time.Minute,
		JWTRefreshTTL: time.Hour,
		Auth: config.AuthConfig{
			DevIssueCodes: true,
		},
	}
	if mutate != nil {
		mutate(cfg)
	}
	return service.NewAuthService(cfg, repo), repo, user
}

func TestVerificationCodeAttemptLimitConsumesCode(t *testing.T) {
	svc, repo, user := newDevService(t, func(cfg *config.Config) {
		cfg.Auth.VerificationMaxAttempts = 3
	})
	code, err := svc.IssueVerificationCode(user.ID, model.VerificationChannelEmail)
	if err != nil {
		t.Fatalf("IssueVerificationCode: %v", err)
	}
	wrong := "000000"
	if code == wrong {
		wrong = "111111"
	}

	for i := 0; i < 3; i++ {
		if verifyErr := svc.VerifyEmail(user.ID, wrong); !errors.Is(verifyErr, service.ErrInvalidVerificationCode) {
			t.Fatalf("wrong attempt %d error = %v, want ErrInvalidVerificationCode", i+1, verifyErr)
		}
	}
	// The cap consumed the code: even the correct value is now rejected.
	if verifyErr := svc.VerifyEmail(user.ID, code); !errors.Is(verifyErr, service.ErrInvalidVerificationCode) {
		t.Fatalf("correct code after cap error = %v, want ErrInvalidVerificationCode", verifyErr)
	}
	u, err := repo.FindByID(user.ID)
	if err != nil {
		t.Fatalf("FindByID: %v", err)
	}
	if u.EmailVerified {
		t.Fatal("user must remain unverified after throttled attempts")
	}

	// A fresh code requested afterwards still works.
	code2, err := svc.IssueVerificationCode(user.ID, model.VerificationChannelEmail)
	if err != nil {
		t.Fatalf("second IssueVerificationCode: %v", err)
	}
	if err := svc.VerifyEmail(user.ID, code2); err != nil {
		t.Fatalf("VerifyEmail with fresh code: %v", err)
	}
}

func TestIssueVerificationCodeInvalidatesPreviousCode(t *testing.T) {
	repo := testutil.NewMockUserRepo()
	user := &model.User{
		Email:        "invalidate@example.com",
		Phone:        "+13000000100",
		PasswordHash: "x",
		Role:         "rider",
		Status:       "active",
	}
	if err := repo.CreateUser(user); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	cfg := &config.Config{JWTSecret: "test-secret", Auth: config.AuthConfig{DevIssueCodes: true}}
	svc := service.NewAuthService(cfg, repo)

	code1, err := svc.IssueVerificationCode(user.ID, model.VerificationChannelEmail)
	if err != nil {
		t.Fatalf("first IssueVerificationCode: %v", err)
	}
	code2, err := svc.IssueVerificationCode(user.ID, model.VerificationChannelEmail)
	if err != nil {
		t.Fatalf("second IssueVerificationCode: %v", err)
	}
	if verifyErr := svc.VerifyEmail(user.ID, code1); !errors.Is(verifyErr, service.ErrInvalidVerificationCode) {
		t.Fatalf("superseded code error = %v, want ErrInvalidVerificationCode", verifyErr)
	}
	if verifyErr := svc.VerifyEmail(user.ID, code2); verifyErr != nil {
		t.Fatalf("latest code VerifyEmail: %v", verifyErr)
	}
	updated, err := repo.FindByID(user.ID)
	if err != nil {
		t.Fatalf("FindByID: %v", err)
	}
	if !updated.EmailVerified {
		t.Fatal("latest code should mark email verified")
	}
}

func TestRequestVerificationCodeUsesSenderSeam(t *testing.T) {
	repo := testutil.NewMockUserRepo()
	user := &model.User{
		Email:        "sender@example.com",
		Phone:        "+13000000101",
		PasswordHash: "x",
		Role:         "rider",
		Status:       "active",
	}
	if err := repo.CreateUser(user); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	cfg := &config.Config{JWTSecret: "test-secret"}
	svc := service.NewAuthService(cfg, repo)

	if err := svc.RequestVerificationCode(context.Background(), user.ID, model.VerificationChannelEmail); !errors.Is(err, service.ErrVerificationDeliveryUnavailable) {
		t.Fatalf("RequestVerificationCode without sender = %v, want ErrVerificationDeliveryUnavailable", err)
	}

	var deliveredCode string
	svc.SetVerificationCodeSender(service.VerificationCodeSenderFunc(func(_ context.Context, userID, channel, code string) error {
		if userID != user.ID || channel != model.VerificationChannelEmail {
			t.Errorf("sender target = (%s, %s)", userID, channel)
		}
		deliveredCode = code
		return nil
	}))
	if err := svc.RequestVerificationCode(context.Background(), user.ID, model.VerificationChannelEmail); err != nil {
		t.Fatalf("RequestVerificationCode: %v", err)
	}
	if deliveredCode == "" {
		t.Fatal("sender did not receive a code")
	}
	stored, err := repo.FindLatestVerificationCode(user.ID, model.VerificationChannelEmail)
	if err != nil {
		t.Fatalf("FindLatestVerificationCode: %v", err)
	}
	if stored.CodeHash == deliveredCode || stored.CodeHash != service.HashVerificationCode(deliveredCode) {
		t.Fatal("verification code was not stored hash-only")
	}
	if verifyErr := svc.VerifyEmail(user.ID, deliveredCode); verifyErr != nil {
		t.Fatalf("VerifyEmail with delivered code: %v", verifyErr)
	}

	// A failed delivery must revoke the undelivered code and leave the user
	// unverified.
	failingUser := &model.User{
		Email:        "senderfail@example.com",
		Phone:        "+13000000102",
		PasswordHash: "x",
		Role:         "rider",
		Status:       "active",
	}
	if createErr := repo.CreateUser(failingUser); createErr != nil {
		t.Fatalf("CreateUser failingUser: %v", createErr)
	}
	var undelivered string
	svc.SetVerificationCodeSender(service.VerificationCodeSenderFunc(func(_ context.Context, _, _, code string) error {
		undelivered = code
		return errors.New("smtp down")
	}))
	if sendErr := svc.RequestVerificationCode(context.Background(), failingUser.ID, model.VerificationChannelEmail); sendErr == nil {
		t.Fatal("RequestVerificationCode with failing sender returned nil")
	}
	if verifyErr := svc.VerifyEmail(failingUser.ID, undelivered); !errors.Is(verifyErr, service.ErrInvalidVerificationCode) {
		t.Fatalf("undelivered code error = %v, want ErrInvalidVerificationCode", verifyErr)
	}
	reloaded, err := repo.FindByID(failingUser.ID)
	if err != nil {
		t.Fatalf("FindByID: %v", err)
	}
	if reloaded.EmailVerified {
		t.Fatal("failed delivery must not verify the user")
	}
}

func TestVerifyCodeWrongAttemptRepoFailureIsInternal(t *testing.T) {
	repo := testutil.NewMockUserRepo()
	user := &model.User{
		Email:        "attemptfail@example.com",
		Phone:        "+13000000103",
		PasswordHash: "x",
		Role:         "rider",
		Status:       "active",
	}
	if err := repo.CreateUser(user); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	cfg := &config.Config{JWTSecret: "test-secret", Auth: config.AuthConfig{DevIssueCodes: true}}
	svc := service.NewAuthService(cfg, repo)
	code, err := svc.IssueVerificationCode(user.ID, model.VerificationChannelEmail)
	if err != nil {
		t.Fatalf("IssueVerificationCode: %v", err)
	}
	wrong := "000000"
	if code == wrong {
		wrong = "111111"
	}
	repo.SetFailNextRecordVerificationAttempt(errors.New("db down"))
	err = svc.VerifyEmail(user.ID, wrong)
	if err == nil || errors.Is(err, service.ErrInvalidVerificationCode) {
		t.Fatalf("attempt-counter failure = %v, want internal error (not invalid-code)", err)
	}
}

// --- JWKS verifier tests ---

type testJWKS struct {
	mu       sync.Mutex
	status   int
	keys     []map[string]any
	requests int
}

func (s *testJWKS) handler(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.requests++
	if s.status != 0 {
		http.Error(w, "jwks unavailable", s.status)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"keys": s.keys})
}

func (s *testJWKS) setKeys(keys ...map[string]any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.keys = keys
}

func (s *testJWKS) setStatus(status int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.status = status
}

func b64URL(data []byte) string {
	return base64.RawURLEncoding.EncodeToString(data)
}

func rsaJWK(kid string, pub *rsa.PublicKey) map[string]any {
	return map[string]any{
		"kty": "RSA",
		"kid": kid,
		"use": "sig",
		"alg": "RS256",
		"n":   b64URL(pub.N.Bytes()),
		"e":   b64URL(big.NewInt(int64(pub.E)).Bytes()),
	}
}

func ecJWK(kid string, pub *ecdsa.PublicKey) map[string]any {
	size := (pub.Curve.Params().BitSize + 7) / 8
	x := make([]byte, size)
	y := make([]byte, size)
	pub.X.FillBytes(x)
	pub.Y.FillBytes(y)
	return map[string]any{
		"kty": "EC",
		"crv": "P-256",
		"kid": kid,
		"use": "sig",
		"alg": "ES256",
		"x":   b64URL(x),
		"y":   b64URL(y),
	}
}

func socialClaims(issuer, audience, subject, email string, exp time.Time, emailVerified any) jwt.MapClaims {
	return jwt.MapClaims{
		"iss":            issuer,
		"sub":            subject,
		"aud":            audience,
		"exp":            exp.Unix(),
		"iat":            time.Now().Add(-time.Minute).Unix(),
		"email":          email,
		"email_verified": emailVerified,
	}
}

func signRS256(t *testing.T, key *rsa.PrivateKey, kid string, claims jwt.MapClaims) string {
	t.Helper()
	token := jwt.NewWithClaims(jwt.SigningMethodRS256, claims)
	if kid != "" {
		token.Header["kid"] = kid
	}
	signed, err := token.SignedString(key)
	if err != nil {
		t.Fatalf("sign RS256: %v", err)
	}
	return signed
}

func signES256(t *testing.T, key *ecdsa.PrivateKey, kid string, claims jwt.MapClaims) string {
	t.Helper()
	token := jwt.NewWithClaims(jwt.SigningMethodES256, claims)
	if kid != "" {
		token.Header["kid"] = kid
	}
	signed, err := token.SignedString(key)
	if err != nil {
		t.Fatalf("sign ES256: %v", err)
	}
	return signed
}

func generateRSAKey(t *testing.T) *rsa.PrivateKey {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatalf("rsa.GenerateKey: %v", err)
	}
	return key
}

func generateECKey(t *testing.T) *ecdsa.PrivateKey {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("ecdsa.GenerateKey: %v", err)
	}
	return key
}

func newJWKSConfig(t *testing.T, jwksURL string) *config.Config {
	t.Helper()
	return &config.Config{
		JWTSecret:     "jwt-secret",
		JWTAccessTTL:  time.Minute,
		JWTRefreshTTL: time.Hour,
		Auth: config.AuthConfig{
			SocialProviders: map[string]config.SocialProviderConfig{
				"google": {
					Issuer:     "https://accounts.example.test",
					Audience:   "rider-client",
					JWKSURL:    jwksURL,
					Algorithms: []string{"RS256"},
				},
				"apple": {
					Issuer:     "https://accounts.example.test",
					Audience:   "rider-client",
					JWKSURL:    jwksURL,
					Algorithms: []string{"ES256"},
				},
			},
		},
	}
}

func TestSocialLoginJWKSVerificationAndRejections(t *testing.T) {
	rsaKey := generateRSAKey(t)
	ecKey := generateECKey(t)
	jwks := &testJWKS{keys: []map[string]any{
		rsaJWK("rsa-1", &rsaKey.PublicKey),
		ecJWK("ec-1", &ecKey.PublicKey),
	}}
	jwksSrv := httptest.NewServer(http.HandlerFunc(jwks.handler))
	defer jwksSrv.Close()

	repo := testutil.NewMockUserRepo()
	cfg := newJWKSConfig(t, jwksSrv.URL)
	svc := service.NewAuthService(cfg, repo)
	issuer := cfg.Auth.SocialProviders["google"].Issuer
	audience := cfg.Auth.SocialProviders["google"].Audience
	exp := time.Now().Add(time.Hour)

	rsaToken := signRS256(t, rsaKey, "rsa-1",
		socialClaims(issuer, audience, "rsa-subject", "rsa.social@example.com", exp, true))
	tokens, user, err := svc.SocialLogin("google", rsaToken)
	if err != nil {
		t.Fatalf("valid RS256 SocialLogin: %v", err)
	}
	if tokens == nil || tokens.AccessToken == "" || tokens.RefreshToken == "" {
		t.Fatal("valid RS256 social login returned incomplete token pair")
	}
	if user == nil || user.Role != "rider" || !user.EmailVerified {
		t.Fatalf("valid RS256 user = %+v, want verified rider", user)
	}

	// Apple ES256 + string email_verified claim normalization.
	ecToken := signES256(t, ecKey, "ec-1",
		socialClaims(issuer, audience, "ec-subject", "ec.social@example.com", exp, "true"))
	if _, ecUser, ecErr := svc.SocialLogin("apple", ecToken); ecErr != nil {
		t.Fatalf("valid ES256 SocialLogin: %v", ecErr)
	} else if !ecUser.EmailVerified {
		t.Fatal(`string email_verified="true" was not normalized`)
	}

	cases := []struct {
		name     string
		provider string
		token    string
	}{
		{
			name:     "wrong issuer",
			provider: "google",
			token: signRS256(t, rsaKey, "rsa-1",
				socialClaims("https://evil.example.test", audience, "s2", "bad.iss@example.com", exp, true)),
		},
		{
			name:     "wrong audience",
			provider: "google",
			token: signRS256(t, rsaKey, "rsa-1",
				socialClaims(issuer, "other-client", "s3", "bad.aud@example.com", exp, true)),
		},
		{
			name:     "missing audience",
			provider: "google",
			token: signRS256(t, rsaKey, "rsa-1",
				jwt.MapClaims{"iss": issuer, "sub": "s4", "exp": exp.Unix()}),
		},
		{
			name:     "expired",
			provider: "google",
			token: signRS256(t, rsaKey, "rsa-1",
				socialClaims(issuer, audience, "s5", "expired@example.com", time.Now().Add(-2*time.Minute), true)),
		},
		{
			name:     "disallowed algorithm for provider",
			provider: "google",
			token: signES256(t, ecKey, "ec-1",
				socialClaims(issuer, audience, "s6", "wrong.alg@example.com", exp, true)),
		},
		{
			name:     "hmac algorithm rejected",
			provider: "google",
			token: func() string {
				tok := jwt.NewWithClaims(jwt.SigningMethodHS256,
					socialClaims(issuer, audience, "s7", "hmac@example.com", exp, true))
				tok.Header["kid"] = "rsa-1"
				signed, signErr := tok.SignedString([]byte("attacker-secret"))
				if signErr != nil {
					t.Fatalf("sign HS256: %v", signErr)
				}
				return signed
			}(),
		},
		{
			name:     "unknown kid",
			provider: "google",
			token: signRS256(t, rsaKey, "unknown-kid",
				socialClaims(issuer, audience, "s8", "unknown.kid@example.com", exp, true)),
		},
		{
			name:     "missing kid",
			provider: "google",
			token: signRS256(t, rsaKey, "",
				socialClaims(issuer, audience, "s9", "missing.kid@example.com", exp, true)),
		},
		{
			name:     "missing subject",
			provider: "google",
			token: signRS256(t, rsaKey, "rsa-1",
				socialClaims(issuer, audience, "   ", "no.sub@example.com", exp, true)),
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, _, verifyErr := svc.SocialLogin(tc.provider, tc.token); !errors.Is(verifyErr, service.ErrInvalidSocialToken) {
				t.Fatalf("SocialLogin error = %v, want ErrInvalidSocialToken", verifyErr)
			}
		})
	}

	// Rejecting a token for a wrong provider key must not leak details through
	// error text.
	_, _, err = svc.SocialLogin("google", rsaToken+"tampered")
	if err == nil || strings.Contains(err.Error(), rsaToken) {
		t.Fatalf("tampered token error = %v, must be invalid without token leakage", err)
	}
}

func TestSocialLoginJWKSKeyRotationAndFetchFailure(t *testing.T) {
	rsaKey1 := generateRSAKey(t)
	rsaKey2 := generateRSAKey(t)
	jwks := &testJWKS{keys: []map[string]any{rsaJWK("rsa-1", &rsaKey1.PublicKey)}}
	jwksSrv := httptest.NewServer(http.HandlerFunc(jwks.handler))
	defer jwksSrv.Close()

	repo := testutil.NewMockUserRepo()
	cfg := newJWKSConfig(t, jwksSrv.URL)
	svc := service.NewAuthService(cfg, repo)
	issuer := cfg.Auth.SocialProviders["google"].Issuer
	audience := cfg.Auth.SocialProviders["google"].Audience
	exp := time.Now().Add(time.Hour)

	first := signRS256(t, rsaKey1, "rsa-1",
		socialClaims(issuer, audience, "rotate-1", "rotate1@example.com", exp, true))
	if _, _, err := svc.SocialLogin("google", first); err != nil {
		t.Fatalf("initial key SocialLogin: %v", err)
	}

	// Rotate the JWKS endpoint to a new key; an unknown kid triggers a bounded
	// refresh and the new token verifies.
	jwks.setKeys(rsaJWK("rsa-2", &rsaKey2.PublicKey))
	second := signRS256(t, rsaKey2, "rsa-2",
		socialClaims(issuer, audience, "rotate-2", "rotate2@example.com", exp, true))
	if _, _, err := svc.SocialLogin("google", second); err != nil {
		t.Fatalf("rotated key SocialLogin: %v", err)
	}

	// A JWKS outage during rotation fails closed (invalid token, never a
	// placeholder success). Use a fresh verifier so its refresh limiter is
	// available, then flip the endpoint to 500 and present an unknown kid.
	rsaKey3 := generateRSAKey(t)
	failJWKS := &testJWKS{keys: []map[string]any{rsaJWK("rsa-a", &rsaKey1.PublicKey)}}
	failSrv := httptest.NewServer(http.HandlerFunc(failJWKS.handler))
	defer failSrv.Close()
	repo2 := testutil.NewMockUserRepo()
	cfg2 := newJWKSConfig(t, failSrv.URL)
	svc2 := service.NewAuthService(cfg2, repo2)
	base := signRS256(t, rsaKey1, "rsa-a",
		socialClaims(issuer, audience, "fail-1", "fail1@example.com", exp, true))
	if _, _, err := svc2.SocialLogin("google", base); err != nil {
		t.Fatalf("pre-outage SocialLogin: %v", err)
	}
	failJWKS.setStatus(http.StatusInternalServerError)
	unknownKeyToken := signRS256(t, rsaKey3, "rsa-b",
		socialClaims(issuer, audience, "fail-2", "fail2@example.com", exp, true))
	if _, _, err := svc2.SocialLogin("google", unknownKeyToken); !errors.Is(err, service.ErrInvalidSocialToken) {
		t.Fatalf("JWKS outage rotation error = %v, want ErrInvalidSocialToken", err)
	}
}

func TestSocialLoginJWKSInitialFetchFailureFailsClosed(t *testing.T) {
	rsaKey := generateRSAKey(t)
	jwks := &testJWKS{status: http.StatusInternalServerError}
	jwksSrv := httptest.NewServer(http.HandlerFunc(jwks.handler))
	defer jwksSrv.Close()

	repo := testutil.NewMockUserRepo()
	cfg := newJWKSConfig(t, jwksSrv.URL)
	svc := service.NewAuthService(cfg, repo)
	issuer := cfg.Auth.SocialProviders["google"].Issuer
	audience := cfg.Auth.SocialProviders["google"].Audience
	token := signRS256(t, rsaKey, "rsa-1",
		socialClaims(issuer, audience, "fetch-fail", "fetchfail@example.com", time.Now().Add(time.Hour), true))
	if _, _, err := svc.SocialLogin("google", token); !errors.Is(err, service.ErrInvalidSocialToken) {
		t.Fatalf("initial JWKS fetch failure error = %v, want ErrInvalidSocialToken", err)
	}
}

func TestSocialLoginMissingAudienceProviderConfigFailsClosed(t *testing.T) {
	repo := testutil.NewMockUserRepo()
	cfg := &config.Config{
		JWTSecret: "jwt-secret",
		Auth: config.AuthConfig{
			SocialProviders: map[string]config.SocialProviderConfig{
				"google": {
					Issuer:     "https://accounts.example.test",
					JWKSURL:    "https://accounts.example.test/certs",
					Algorithms: []string{"RS256"},
				},
			},
		},
	}
	svc := service.NewAuthService(cfg, repo)
	if _, _, err := svc.SocialLogin("google", "not-even-a-jwt"); !errors.Is(err, service.ErrSocialProviderNotConfigured) {
		t.Fatalf("missing-audience provider error = %v, want ErrSocialProviderNotConfigured", err)
	}
}
