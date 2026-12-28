package config

import "testing"

func TestSocialProvidersFromEnv(t *testing.T) {
	t.Setenv("SOCIAL_PROVIDERS", "Google, apple-id")
	t.Setenv("SOCIAL_GOOGLE_ISSUER", "https://accounts.google.test")
	t.Setenv("SOCIAL_GOOGLE_AUDIENCE", "ride-api")
	t.Setenv("SOCIAL_GOOGLE_SECRET", "google-secret")
	t.Setenv("SOCIAL_APPLE_ID_ISSUER", "https://apple.test")
	t.Setenv("SOCIAL_APPLE_ID_AUDIENCE", "apple-aud")
	t.Setenv("SOCIAL_APPLE_ID_SECRET", "apple-secret")

	providers := socialProvidersFromEnv()
	if len(providers) != 2 {
		t.Fatalf("providers = %+v, want 2 entries", providers)
	}
	google, ok := providers["google"]
	if !ok || google.Issuer != "https://accounts.google.test" ||
		google.Audience != "ride-api" || google.Secret != "google-secret" {
		t.Fatalf("google provider config = %+v", google)
	}
	apple, ok := providers["apple-id"]
	if !ok || apple.Issuer != "https://apple.test" ||
		apple.Audience != "apple-aud" || apple.Secret != "apple-secret" {
		t.Fatalf("apple-id provider config = %+v", apple)
	}
}
