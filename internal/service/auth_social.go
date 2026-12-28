package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/MicahParks/keyfunc/v3"
	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/time/rate"

	"ride-hailing-api/internal/config"
)

const (
	socialClockSkew = 30 * time.Second
	jwksHTTPTimeout = 5 * time.Second
)

type cachedSocialVerifier struct {
	config config.SocialProviderConfig
	verify func(ctx context.Context, token string) (*SocialIdentity, error)
}

func sameSocialProviderConfig(a, b config.SocialProviderConfig) bool {
	return a.Issuer == b.Issuer &&
		a.Audience == b.Audience &&
		a.JWKSURL == b.JWKSURL &&
		a.HMACSecret == b.HMACSecret &&
		slices.Equal(a.Algorithms, b.Algorithms)
}

// verifySocialToken verifies a provider token through the injected test seam
// when present, otherwise through the validated provider configuration. Missing
// or invalid configuration is ErrSocialProviderNotConfigured (503 at the
// handler); every token/key verification failure is ErrInvalidSocialToken (401)
// so failures are fail-closed and never leak provider/key/token details.
func (s *AuthService) verifySocialToken(provider, token string) (*SocialIdentity, error) {
	if s.cfg == nil {
		return nil, ErrSocialProviderNotConfigured
	}
	if s.cfg.Auth.SocialVerifier != nil {
		identity, err := s.cfg.Auth.SocialVerifier.Verify(context.Background(), provider, token)
		if err != nil {
			if errors.Is(err, ErrSocialProviderNotConfigured) || errors.Is(err, ErrInvalidSocialToken) {
				return nil, err
			}
			return nil, fmt.Errorf("%w: %v", ErrInvalidSocialToken, err)
		}
		return identity, nil
	}

	providerCfg, ok := s.cfg.Auth.SocialProviders[provider]
	if !ok {
		return nil, ErrSocialProviderNotConfigured
	}
	if err := config.ValidateSocialProvider(provider, providerCfg); err != nil {
		return nil, ErrSocialProviderNotConfigured
	}

	verifier, err := s.socialVerifierFor(provider, providerCfg)
	if err != nil {
		return nil, ErrInvalidSocialToken
	}
	identity, err := verifier.verify(context.Background(), token)
	if err != nil {
		return nil, ErrInvalidSocialToken
	}
	if identity == nil || strings.TrimSpace(identity.Subject) == "" {
		return nil, ErrInvalidSocialToken
	}
	identity.Provider = provider
	return identity, nil
}

func (s *AuthService) socialVerifierFor(provider string, providerCfg config.SocialProviderConfig) (*cachedSocialVerifier, error) {
	s.socialMu.Lock()
	defer s.socialMu.Unlock()
	if s.socialVerifiers == nil {
		s.socialVerifiers = make(map[string]*cachedSocialVerifier)
	}
	if cached, ok := s.socialVerifiers[provider]; ok && sameSocialProviderConfig(cached.config, providerCfg) {
		return cached, nil
	}
	verifyFn, err := newSocialVerifier(provider, providerCfg)
	if err != nil {
		return nil, err
	}
	cached := &cachedSocialVerifier{config: providerCfg, verify: verifyFn}
	s.socialVerifiers[provider] = cached
	return cached, nil
}

func newSocialVerifier(provider string, cfg config.SocialProviderConfig) (func(context.Context, string) (*SocialIdentity, error), error) {
	if provider == config.SocialDevProvider {
		return newDevHMACVerifier(provider, cfg), nil
	}
	return newJWKSVerifier(provider, cfg)
}

func newDevHMACVerifier(provider string, cfg config.SocialProviderConfig) func(context.Context, string) (*SocialIdentity, error) {
	options := socialParserOptions(cfg)
	keyFunc := func(t *jwt.Token) (any, error) {
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("unexpected signing method")
		}
		return []byte(cfg.HMACSecret), nil
	}
	return func(_ context.Context, token string) (*SocialIdentity, error) {
		claims := &socialJWTClaims{}
		parsed, err := jwt.ParseWithClaims(token, claims, keyFunc, options...)
		if err != nil || !parsed.Valid {
			return nil, ErrInvalidSocialToken
		}
		return socialIdentityFromClaims(provider, claims)
	}
}

func newJWKSVerifier(provider string, cfg config.SocialProviderConfig) (func(context.Context, string) (*SocialIdentity, error), error) {
	// Fail closed at construction time when the initial JWKS fetch fails; the
	// caller retries on the next request instead of caching a broken verifier.
	noErrorOnFirstFetch := false
	kf, err := keyfunc.NewDefaultOverrideCtx(context.Background(), []string{cfg.JWKSURL}, keyfunc.Override{
		HTTPTimeout:               jwksHTTPTimeout,
		RefreshInterval:           15 * time.Minute,
		RefreshUnknownKID:         rate.NewLimiter(rate.Every(5*time.Second), 1),
		RateLimitWaitMax:          time.Second,
		NoErrorReturnFirstHTTPReq: &noErrorOnFirstFetch,
	})
	if err != nil {
		return nil, err
	}

	allowedAlgorithms := slices.Clone(cfg.Algorithms)
	options := socialParserOptions(cfg)
	return func(ctx context.Context, token string) (*SocialIdentity, error) {
		keyFunc := func(t *jwt.Token) (any, error) {
			if !slices.Contains(allowedAlgorithms, t.Method.Alg()) {
				return nil, fmt.Errorf("unexpected signing method %q", t.Method.Alg())
			}
			kid, _ := t.Header["kid"].(string)
			if strings.TrimSpace(kid) == "" {
				return nil, fmt.Errorf("missing kid header")
			}
			// keyfunc refreshes the bounded JWKS cache on an unknown kid and
			// returns an error when the refresh fails (fail closed).
			return kf.KeyfuncCtx(ctx)(t)
		}
		claims := &socialJWTClaims{}
		parser := jwt.NewParser(options...)
		parsed, err := parser.ParseWithClaims(token, claims, keyFunc)
		if err != nil || !parsed.Valid {
			return nil, ErrInvalidSocialToken
		}
		return socialIdentityFromClaims(provider, claims)
	}, nil
}

func socialParserOptions(cfg config.SocialProviderConfig) []jwt.ParserOption {
	return []jwt.ParserOption{
		jwt.WithValidMethods(cfg.Algorithms),
		jwt.WithIssuer(cfg.Issuer),
		jwt.WithAudience(cfg.Audience),
		jwt.WithExpirationRequired(),
		jwt.WithLeeway(socialClockSkew),
	}
}

type socialJWTClaims struct {
	jwt.RegisteredClaims
	Email         string          `json:"email"`
	EmailVerified json.RawMessage `json:"email_verified"`
	Phone         string          `json:"phone"`
	PhoneVerified json.RawMessage `json:"phone_verified"`
}

func socialIdentityFromClaims(provider string, claims *socialJWTClaims) (*SocialIdentity, error) {
	subject := strings.TrimSpace(claims.Subject)
	if subject == "" {
		return nil, ErrInvalidSocialToken
	}
	return &SocialIdentity{
		Provider:      provider,
		Subject:       subject,
		Email:         strings.TrimSpace(claims.Email),
		EmailVerified: parseClaimBool(claims.EmailVerified),
		Phone:         strings.TrimSpace(claims.Phone),
		PhoneVerified: parseClaimBool(claims.PhoneVerified),
	}, nil
}

// parseClaimBool normalizes provider email_verified/phone_verified claims,
// which may be JSON booleans (Google) or strings such as "true"/"false" (Apple).
func parseClaimBool(raw json.RawMessage) bool {
	if len(raw) == 0 || string(raw) == "null" {
		return false
	}
	var b bool
	if err := json.Unmarshal(raw, &b); err == nil {
		return b
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		switch strings.ToLower(strings.TrimSpace(s)) {
		case "true", "1":
			return true
		}
	}
	return false
}
