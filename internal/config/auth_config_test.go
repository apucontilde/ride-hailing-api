package config

import (
	"strings"
	"testing"
)

func TestSocialProvidersFromEnv(t *testing.T) {
	t.Setenv("SOCIAL_PROVIDERS", " Google, apple-id, dev ")
	t.Setenv("SOCIAL_GOOGLE_ISSUER", " https://accounts.google.test ")
	t.Setenv("SOCIAL_GOOGLE_AUDIENCE", " ride-api ")
	t.Setenv("SOCIAL_GOOGLE_JWKS_URL", " https://accounts.google.test/certs ")
	t.Setenv("SOCIAL_GOOGLE_ALGORITHMS", " rs256, RS256 ")
	t.Setenv("SOCIAL_APPLE_ID_ISSUER", "https://apple.test")
	t.Setenv("SOCIAL_APPLE_ID_AUDIENCE", "apple-aud")
	t.Setenv("SOCIAL_APPLE_ID_JWKS_URL", "https://apple.test/keys")
	t.Setenv("SOCIAL_APPLE_ID_ALGORITHMS", "ES256")
	t.Setenv("SOCIAL_DEV_ISSUER", "https://dev-auth.test")
	t.Setenv("SOCIAL_DEV_AUDIENCE", "dev-api")
	t.Setenv("SOCIAL_DEV_ALGORITHMS", "HS256")
	t.Setenv("SOCIAL_DEV_HMAC_SECRET", " dev-secret ")

	providers, err := socialProvidersFromEnv()
	if err != nil {
		t.Fatalf("socialProvidersFromEnv: %v", err)
	}
	if len(providers) != 3 {
		t.Fatalf("providers = %+v, want 3 entries", providers)
	}
	google, ok := providers["google"]
	if !ok ||
		google.Issuer != "https://accounts.google.test" ||
		google.Audience != "ride-api" ||
		google.JWKSURL != "https://accounts.google.test/certs" ||
		len(google.Algorithms) != 1 || google.Algorithms[0] != "RS256" ||
		google.HMACSecret != "" {
		t.Fatalf("google provider config = %+v", google)
	}
	apple, ok := providers["apple-id"]
	if !ok ||
		apple.Issuer != "https://apple.test" ||
		apple.Audience != "apple-aud" ||
		apple.JWKSURL != "https://apple.test/keys" ||
		len(apple.Algorithms) != 1 || apple.Algorithms[0] != "ES256" {
		t.Fatalf("apple-id provider config = %+v", apple)
	}
	dev, ok := providers["dev"]
	if !ok ||
		dev.Issuer != "https://dev-auth.test" ||
		dev.Audience != "dev-api" ||
		dev.HMACSecret != "dev-secret" ||
		len(dev.Algorithms) != 1 || dev.Algorithms[0] != "HS256" {
		t.Fatalf("dev provider config = %+v", dev)
	}
}

func TestSocialProvidersFromEnvRejectsInvalidConfiguration(t *testing.T) {
	cases := []struct {
		name string
		env  map[string]string
		want string
	}{
		{
			name: "missing issuer",
			env: map[string]string{
				"SOCIAL_PROVIDERS":         "google",
				"SOCIAL_GOOGLE_AUDIENCE":   "ride-api",
				"SOCIAL_GOOGLE_JWKS_URL":   "https://accounts.google.test/certs",
				"SOCIAL_GOOGLE_ALGORITHMS": "RS256",
			},
			want: "issuer is required",
		},
		{
			name: "missing audience",
			env: map[string]string{
				"SOCIAL_PROVIDERS":         "google",
				"SOCIAL_GOOGLE_ISSUER":     "https://accounts.google.test",
				"SOCIAL_GOOGLE_JWKS_URL":   "https://accounts.google.test/certs",
				"SOCIAL_GOOGLE_ALGORITHMS": "RS256",
			},
			want: "audience is required",
		},
		{
			name: "missing jwks url",
			env: map[string]string{
				"SOCIAL_PROVIDERS":         "google",
				"SOCIAL_GOOGLE_ISSUER":     "https://accounts.google.test",
				"SOCIAL_GOOGLE_AUDIENCE":   "ride-api",
				"SOCIAL_GOOGLE_ALGORITHMS": "RS256",
			},
			want: "JWKS URL is required",
		},
		{
			name: "missing algorithms",
			env: map[string]string{
				"SOCIAL_PROVIDERS":       "google",
				"SOCIAL_GOOGLE_ISSUER":   "https://accounts.google.test",
				"SOCIAL_GOOGLE_AUDIENCE": "ride-api",
				"SOCIAL_GOOGLE_JWKS_URL": "https://accounts.google.test/certs",
			},
			want: "algorithms are required",
		},
		{
			name: "whitespace required field",
			env: map[string]string{
				"SOCIAL_PROVIDERS":         "google",
				"SOCIAL_GOOGLE_ISSUER":     "   ",
				"SOCIAL_GOOGLE_AUDIENCE":   "ride-api",
				"SOCIAL_GOOGLE_JWKS_URL":   "https://accounts.google.test/certs",
				"SOCIAL_GOOGLE_ALGORITHMS": "RS256",
			},
			want: "issuer is required",
		},
		{
			name: "duplicate normalized provider",
			env: map[string]string{
				"SOCIAL_PROVIDERS": "Google, google",
			},
			want: "duplicate provider",
		},
		{
			name: "colliding env key",
			env: map[string]string{
				"SOCIAL_PROVIDERS": "apple-id, apple_id",
			},
			want: "both map to SOCIAL_APPLE_ID_*",
		},
		{
			name: "unsupported asymmetric algorithm",
			env: map[string]string{
				"SOCIAL_PROVIDERS":         "google",
				"SOCIAL_GOOGLE_ISSUER":     "https://accounts.google.test",
				"SOCIAL_GOOGLE_AUDIENCE":   "ride-api",
				"SOCIAL_GOOGLE_JWKS_URL":   "https://accounts.google.test/certs",
				"SOCIAL_GOOGLE_ALGORITHMS": "HS256",
			},
			want: "unsupported asymmetric algorithm",
		},
		{
			name: "production legacy secret rejected",
			env: map[string]string{
				"SOCIAL_PROVIDERS":       "google",
				"SOCIAL_GOOGLE_SECRET":   "legacy-secret",
				"SOCIAL_GOOGLE_ISSUER":   "https://accounts.google.test",
				"SOCIAL_GOOGLE_AUDIENCE": "ride-api",
			},
			want: "SOCIAL_GOOGLE_SECRET is not allowed",
		},
		{
			name: "production hmac secret rejected",
			env: map[string]string{
				"SOCIAL_PROVIDERS":          "google",
				"SOCIAL_GOOGLE_HMAC_SECRET": "hmac-secret",
				"SOCIAL_GOOGLE_ISSUER":      "https://accounts.google.test",
				"SOCIAL_GOOGLE_AUDIENCE":    "ride-api",
				"SOCIAL_GOOGLE_JWKS_URL":    "https://accounts.google.test/certs",
				"SOCIAL_GOOGLE_ALGORITHMS":  "RS256",
			},
			want: "HMAC_SECRET is only allowed for the dev provider",
		},
		{
			name: "invalid jwks url",
			env: map[string]string{
				"SOCIAL_PROVIDERS":         "google",
				"SOCIAL_GOOGLE_ISSUER":     "https://accounts.google.test",
				"SOCIAL_GOOGLE_AUDIENCE":   "ride-api",
				"SOCIAL_GOOGLE_JWKS_URL":   "not-a-url",
				"SOCIAL_GOOGLE_ALGORITHMS": "RS256",
			},
			want: "invalid JWKS URL",
		},
		{
			name: "plain http jwks url rejected for remote host",
			env: map[string]string{
				"SOCIAL_PROVIDERS":         "google",
				"SOCIAL_GOOGLE_ISSUER":     "https://accounts.google.test",
				"SOCIAL_GOOGLE_AUDIENCE":   "ride-api",
				"SOCIAL_GOOGLE_JWKS_URL":   "http://accounts.google.test/certs",
				"SOCIAL_GOOGLE_ALGORITHMS": "RS256",
			},
			want: "scheme must be https",
		},
		{
			name: "dev missing hmac secret",
			env: map[string]string{
				"SOCIAL_PROVIDERS":      "dev",
				"SOCIAL_DEV_ISSUER":     "https://dev-auth.test",
				"SOCIAL_DEV_AUDIENCE":   "dev-api",
				"SOCIAL_DEV_ALGORITHMS": "HS256",
			},
			want: "HMAC secret is required",
		},
		{
			name: "dev asymmetric algorithm rejected",
			env: map[string]string{
				"SOCIAL_PROVIDERS":       "dev",
				"SOCIAL_DEV_ISSUER":      "https://dev-auth.test",
				"SOCIAL_DEV_AUDIENCE":    "dev-api",
				"SOCIAL_DEV_ALGORITHMS":  "RS256",
				"SOCIAL_DEV_HMAC_SECRET": "dev-secret",
			},
			want: "unsupported dev provider algorithm",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for key, value := range tc.env {
				t.Setenv(key, value)
			}
			providers, err := socialProvidersFromEnv()
			if err == nil {
				t.Fatalf("socialProvidersFromEnv = %+v, want error containing %q", providers, tc.want)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %q, want substring %q", err.Error(), tc.want)
			}
		})
	}
}

func TestAuthConfigValidateDirect(t *testing.T) {
	valid := &AuthConfig{
		SocialProviders: map[string]SocialProviderConfig{
			"google": {
				Issuer:     "https://accounts.google.com",
				Audience:   "rider-client",
				JWKSURL:    "https://www.googleapis.com/oauth2/v3/certs",
				Algorithms: []string{"RS256"},
			},
		},
	}
	if err := valid.Validate(); err != nil {
		t.Fatalf("valid config Validate = %v", err)
	}

	invalid := []struct {
		name     string
		provider string
		cfg      SocialProviderConfig
		want     string
	}{
		{
			name:     "untrimmed provider name",
			provider: " Google ",
			cfg:      valid.SocialProviders["google"],
			want:     "not normalized",
		},
		{
			name:     "untrimmed issuer",
			provider: "google",
			cfg: SocialProviderConfig{
				Issuer:     " https://accounts.google.com ",
				Audience:   "rider-client",
				JWKSURL:    "https://www.googleapis.com/oauth2/v3/certs",
				Algorithms: []string{"RS256"},
			},
			want: "leading/trailing whitespace",
		},
		{
			name:     "duplicate algorithm",
			provider: "google",
			cfg: SocialProviderConfig{
				Issuer:     "https://accounts.google.com",
				Audience:   "rider-client",
				JWKSURL:    "https://www.googleapis.com/oauth2/v3/certs",
				Algorithms: []string{"RS256", "RS256"},
			},
			want: "duplicate algorithm",
		},
		{
			name:     "hmac secret on named provider",
			provider: "google",
			cfg: SocialProviderConfig{
				Issuer:     "https://accounts.google.com",
				Audience:   "rider-client",
				JWKSURL:    "https://www.googleapis.com/oauth2/v3/certs",
				Algorithms: []string{"RS256"},
				HMACSecret: "secret",
			},
			want: "only allowed for the dev provider",
		},
	}
	for _, tc := range invalid {
		t.Run(tc.name, func(t *testing.T) {
			cfg := &AuthConfig{SocialProviders: map[string]SocialProviderConfig{tc.provider: tc.cfg}}
			err := cfg.Validate()
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("Validate error = %v, want substring %q", err, tc.want)
			}
		})
	}
}

func TestLoadInvalidSocialProviderFailsClosed(t *testing.T) {
	t.Setenv("SOCIAL_PROVIDERS", "google")
	t.Setenv("SOCIAL_GOOGLE_ISSUER", "https://accounts.google.test")
	t.Setenv("SOCIAL_GOOGLE_AUDIENCE", "")
	t.Setenv("SOCIAL_GOOGLE_JWKS_URL", "https://accounts.google.test/certs")
	t.Setenv("SOCIAL_GOOGLE_ALGORITHMS", "RS256")

	cfg := Load()
	if len(cfg.Auth.SocialProviders) != 0 {
		t.Fatalf("invalid SOCIAL_PROVIDERS loaded %+v, want empty fail-closed map", cfg.Auth.SocialProviders)
	}
}

func TestDebugLoggingDoesNotEnableDevIssueCodes(t *testing.T) {
	t.Setenv("DEBUG_LOGGING", "true")
	t.Setenv("AUTH_DEV_ISSUE_CODES", "")
	cfg := Load()
	if cfg.DebugLogging != true {
		t.Fatal("DEBUG_LOGGING did not load")
	}
	if cfg.Auth.DevIssueCodes {
		t.Fatal("DEBUG_LOGGING alone enabled AUTH_DEV_ISSUE_CODES; must be decoupled")
	}

	t.Setenv("AUTH_DEV_ISSUE_CODES", " true ")
	cfg = Load()
	if !cfg.Auth.DevIssueCodes {
		t.Fatal("explicit AUTH_DEV_ISSUE_CODES=true should enable the dev hook")
	}
}
