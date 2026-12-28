package tests

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"testing"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
	"ride-hailing-api/tests/testutil"
)

// fakeSocialVerifier is a test provider-verification seam: it accepts only
// well-known tokens and lets tests simulate provider failures.
type fakeSocialVerifier struct {
	identities map[string]*config.SocialIdentity
	errFor     map[string]error
	calls      int
}

func (f *fakeSocialVerifier) Verify(_ context.Context, provider, token string) (*config.SocialIdentity, error) {
	f.calls++
	if err, ok := f.errFor[token]; ok {
		return nil, err
	}
	identity, ok := f.identities[token]
	if !ok {
		return nil, service.ErrInvalidSocialToken
	}
	cp := *identity
	if cp.Provider == "" {
		cp.Provider = provider
	}
	return &cp, nil
}

func newSocialTestServer(t *testing.T, verifier service.SocialTokenVerifier) *testutil.TestServer {
	t.Helper()
	srv, err := testutil.NewTestServerE()
	if err != nil {
		t.Fatalf("NewTestServerE: %v", err)
	}
	t.Cleanup(srv.Close)
	srv.Config.Auth.SocialVerifier = verifier
	return srv
}

func socialLogin(srv *testutil.TestServer, provider, token string) *testutil.TestResponse {
	return srv.DoRequest("POST", "/api/v1/auth/social", "", map[string]string{
		"provider": provider,
		"token":    token,
	})
}

type socialLoginResult struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	User         struct {
		ID    string `json:"id"`
		Email string `json:"email"`
		Role  string `json:"role"`
	} `json:"user"`
}

func TestSocialLoginMissingProviderConfigurationFails(t *testing.T) {
	// No verifier and no SOCIAL_PROVIDERS config: this must never fake a 200.
	srv, err := testutil.NewTestServerE()
	if err != nil {
		t.Fatalf("NewTestServerE: %v", err)
	}
	t.Cleanup(srv.Close)

	resp := socialLogin(srv, "google", "arbitrary-token")
	resp.AssertStatus(t, http.StatusServiceUnavailable)
	resp.AssertJSONHas(t, "error.code", "INTERNAL")
	if !strings.Contains(string(resp.Body), "social login is not configured") {
		t.Fatalf("body = %s, want configuration error", resp.Body)
	}

	// A provider entry without a secret is also configuration failure, not a
	// successful login.
	srv.Config.Auth.SocialProviders = map[string]config.SocialProviderConfig{
		"google": {Issuer: "https://accounts.google.example"},
	}
	resp = socialLogin(srv, "google", "arbitrary-token")
	resp.AssertStatus(t, http.StatusServiceUnavailable)

	// A production provider configured with an HMAC secret / symmetric
	// algorithm is invalid configuration and stays fail-closed 503.
	srv.Config.Auth.SocialProviders = map[string]config.SocialProviderConfig{
		"google": {
			Issuer:     "https://accounts.google.example",
			Audience:   "rider-client",
			Algorithms: []string{"HS256"},
			HMACSecret: "not-allowed",
		},
	}
	resp = socialLogin(srv, "google", "arbitrary-token")
	resp.AssertStatus(t, http.StatusServiceUnavailable)
}

func TestSocialLoginRejectsInvalidTokenAndMissingFields(t *testing.T) {
	verifier := &fakeSocialVerifier{
		identities: map[string]*config.SocialIdentity{},
		errFor: map[string]error{
			"provider-down": errors.New("provider introspection failed"),
		},
	}
	srv := newSocialTestServer(t, verifier)

	socialLogin(srv, "google", "unknown-token").AssertStatus(t, http.StatusUnauthorized)
	socialLogin(srv, "google", "provider-down").AssertStatus(t, http.StatusUnauthorized)

	// Missing required fields are 422 validation errors.
	resp := srv.DoRequest("POST", "/api/v1/auth/social", "", map[string]string{"provider": "google"})
	resp.AssertStatus(t, http.StatusUnprocessableEntity)
	resp.AssertJSONHas(t, "error.code", "VALIDATION_ERROR")
}

func TestSocialLoginCreatesAndFindsRider(t *testing.T) {
	verifier := &fakeSocialVerifier{
		identities: map[string]*config.SocialIdentity{
			"new-rider-token": {
				Provider:      "google",
				Subject:       "google-subject-1",
				Email:         "social.new@test.com",
				EmailVerified: true,
			},
		},
	}
	srv := newSocialTestServer(t, verifier)

	first := socialLogin(srv, "google", "new-rider-token")
	first.AssertStatus(t, http.StatusOK)
	first.AssertJSONHas(t, "access_token")
	first.AssertJSONHas(t, "refresh_token")
	first.AssertJSONHas(t, "user.role", "rider")
	first.AssertJSONHas(t, "user.email", "social.new@test.com")
	first.AssertJSONMissing(t, "user.password")

	var created socialLoginResult
	testutil.ParseJSON(t, first.Body, &created)
	if created.User.ID == "" {
		t.Fatal("social login returned empty user.id")
	}

	user, err := srv.UserRepo.FindByEmail("social.new@test.com")
	if err != nil {
		t.Fatalf("FindByEmail: %v", err)
	}
	if user.ID != created.User.ID || user.Role != "rider" {
		t.Fatalf("created user = %+v, want rider id %s", user, created.User.ID)
	}
	if !user.EmailVerified {
		t.Fatal("provider-verified email should be marked verified")
	}
	if _, riderErr := srv.UserRepo.FindRiderByID(user.ID); riderErr != nil {
		t.Fatalf("rider profile was not created: %v", riderErr)
	}
	identity, err := srv.UserRepo.FindSocialIdentity("google", "google-subject-1")
	if err != nil {
		t.Fatalf("FindSocialIdentity: %v", err)
	}
	if identity.UserID != user.ID || identity.Email != "social.new@test.com" {
		t.Fatalf("stored social identity = %+v", identity)
	}

	// Same provider subject with a different email still resolves to the same
	// user instead of creating a duplicate account.
	verifier.identities["existing-rider-token"] = &config.SocialIdentity{
		Provider: "google",
		Subject:  "google-subject-1",
		Email:    "changed.email@test.com",
	}
	second := socialLogin(srv, "google", "existing-rider-token")
	second.AssertStatus(t, http.StatusOK)
	var found socialLoginResult
	testutil.ParseJSON(t, second.Body, &found)
	if found.User.ID != created.User.ID {
		t.Fatalf("second social login user.id = %s, want %s", found.User.ID, created.User.ID)
	}
	if _, err := srv.UserRepo.FindByEmail("changed.email@test.com"); !errors.Is(err, repository.ErrNotFound) {
		t.Fatalf("alternate email lookup error = %v, want ErrNotFound (no duplicate user)", err)
	}

	// The returned refresh token is a real token pair member.
	refreshResp := srv.DoRequest("POST", "/api/v1/auth/refresh", "", map[string]string{
		"refresh_token": created.RefreshToken,
	})
	refreshResp.AssertStatus(t, http.StatusOK)
}

func TestSocialLoginLinksExistingRiderByEmail(t *testing.T) {
	verifier := &fakeSocialVerifier{
		identities: map[string]*config.SocialIdentity{
			"link-token": {
				Provider:      "apple",
				Subject:       "apple-subject-1",
				Email:         "existing.social@test.com",
				EmailVerified: true,
			},
		},
	}
	srv := newSocialTestServer(t, verifier)

	regResp := srv.DoRequest("POST", "/api/v1/auth/register", "", map[string]string{
		"email": "existing.social@test.com", "phone": "+13000000010", "password": "SecurePass1",
	})
	regResp.AssertStatus(t, http.StatusCreated)
	var reg struct {
		User struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	testutil.ParseJSON(t, regResp.Body, &reg)

	resp := socialLogin(srv, "apple", "link-token")
	resp.AssertStatus(t, http.StatusOK)
	var result socialLoginResult
	testutil.ParseJSON(t, resp.Body, &result)
	if result.User.ID != reg.User.ID {
		t.Fatalf("social login user.id = %s, want existing rider %s", result.User.ID, reg.User.ID)
	}
	identity, err := srv.UserRepo.FindSocialIdentity("apple", "apple-subject-1")
	if err != nil {
		t.Fatalf("FindSocialIdentity: %v", err)
	}
	if identity.UserID != reg.User.ID {
		t.Fatalf("linked identity user_id = %s, want %s", identity.UserID, reg.User.ID)
	}
}

func TestSocialLoginRejectsNonRiderRoleEscalation(t *testing.T) {
	verifier := &fakeSocialVerifier{
		identities: map[string]*config.SocialIdentity{
			"driver-token": {
				Provider:      "google",
				Subject:       "google-driver-subject",
				Email:         "driver.social@test.com",
				EmailVerified: true,
			},
		},
	}
	srv := newSocialTestServer(t, verifier)

	regResp := srv.DoRequest("POST", "/api/v1/auth/register", "", map[string]string{
		"email": "driver.social@test.com", "phone": "+13000000011", "password": "SecurePass1",
	})
	regResp.AssertStatus(t, http.StatusCreated)
	existing, err := srv.UserRepo.FindByEmail("driver.social@test.com")
	if err != nil {
		t.Fatalf("FindByEmail: %v", err)
	}
	existing.Role = "driver"
	if err := srv.UserRepo.UpdateUser(existing); err != nil {
		t.Fatalf("UpdateUser: %v", err)
	}

	resp := socialLogin(srv, "google", "driver-token")
	resp.AssertStatus(t, http.StatusForbidden)
	resp.AssertJSONHas(t, "error.code", "FORBIDDEN")
	if _, err := srv.UserRepo.FindSocialIdentity("google", "google-driver-subject"); err == nil {
		t.Fatal("non-rider social login must not link the identity")
	}
}

func TestSocialLoginRejectsUnverifiedEmailAccountLinking(t *testing.T) {
	verifier := &fakeSocialVerifier{
		identities: map[string]*config.SocialIdentity{
			"unverified-link-token": {
				Provider:      "apple",
				Subject:       "apple-unverified-subject",
				Email:         "victim.social@test.com",
				EmailVerified: false,
			},
		},
	}
	srv := newSocialTestServer(t, verifier)

	regResp := srv.DoRequest("POST", "/api/v1/auth/register", "", map[string]string{
		"email": "victim.social@test.com", "phone": "+13000000012", "password": "SecurePass1",
	})
	regResp.AssertStatus(t, http.StatusCreated)
	existing, err := srv.UserRepo.FindByEmail("victim.social@test.com")
	if err != nil {
		t.Fatalf("FindByEmail: %v", err)
	}

	resp := socialLogin(srv, "apple", "unverified-link-token")
	resp.AssertStatus(t, http.StatusForbidden)
	resp.AssertJSONHas(t, "error.code", "FORBIDDEN")
	if !strings.Contains(string(resp.Body), "social email is not verified") {
		t.Fatalf("body = %s, want unverified email message", resp.Body)
	}
	resp.AssertJSONMissing(t, "access_token")
	resp.AssertJSONMissing(t, "refresh_token")
	if _, findErr := srv.UserRepo.FindSocialIdentity("apple", "apple-unverified-subject"); !errors.Is(findErr, repository.ErrNotFound) {
		t.Fatalf("unverified social email must not link identity; lookup error = %v", findErr)
	}
	after, err := srv.UserRepo.FindByID(existing.ID)
	if err != nil {
		t.Fatalf("FindByID: %v", err)
	}
	if after.EmailVerified {
		t.Fatal("unverified provider email must not mark the victim account verified")
	}
}

func TestSocialLoginUnverifiedEmailCreatesNewUnverifiedRider(t *testing.T) {
	verifier := &fakeSocialVerifier{
		identities: map[string]*config.SocialIdentity{
			"unverified-new-token": {
				Provider:      "google",
				Subject:       "google-unverified-new",
				Email:         "new.unverified@test.com",
				EmailVerified: false,
			},
		},
	}
	srv := newSocialTestServer(t, verifier)

	resp := socialLogin(srv, "google", "unverified-new-token")
	resp.AssertStatus(t, http.StatusOK)
	resp.AssertJSONHas(t, "user.role", "rider")
	user, err := srv.UserRepo.FindByEmail("new.unverified@test.com")
	if err != nil {
		t.Fatalf("FindByEmail: %v", err)
	}
	if user.EmailVerified {
		t.Fatal("new social rider must not be marked email-verified when provider claim is false")
	}
	identity, err := srv.UserRepo.FindSocialIdentity("google", "google-unverified-new")
	if err != nil {
		t.Fatalf("FindSocialIdentity: %v", err)
	}
	if identity.UserID != user.ID {
		t.Fatalf("linked identity user_id = %s, want %s", identity.UserID, user.ID)
	}
}

func TestSocialLoginConcurrentSameSubjectConvergesOnOneRider(t *testing.T) {
	verifier := &fakeSocialVerifier{
		identities: map[string]*config.SocialIdentity{
			"race-token": {
				Provider:      "google",
				Subject:       "google-race-subject",
				Email:         "race.social@test.com",
				EmailVerified: true,
			},
		},
	}
	srv := newSocialTestServer(t, verifier)

	const goroutines = 8
	type outcome struct {
		status int
		body   []byte
	}
	results := make(chan outcome, goroutines)
	var wg sync.WaitGroup
	for i := 0; i < goroutines; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			resp := socialLogin(srv, "google", "race-token")
			results <- outcome{status: resp.StatusCode, body: append([]byte(nil), resp.Body...)}
		}()
	}
	wg.Wait()
	close(results)

	userIDs := make(map[string]bool)
	for res := range results {
		if res.status != http.StatusOK {
			t.Fatalf("concurrent social login status = %d body = %s", res.status, res.body)
		}
		var parsed socialLoginResult
		testutil.ParseJSON(t, res.body, &parsed)
		if parsed.User.ID == "" {
			t.Fatalf("concurrent social login returned empty user id: %s", res.body)
		}
		userIDs[parsed.User.ID] = true
	}
	if len(userIDs) != 1 {
		t.Fatalf("concurrent social login created/resolved %d users, want 1: %v", len(userIDs), userIDs)
	}
	user, err := srv.UserRepo.FindByEmail("race.social@test.com")
	if err != nil {
		t.Fatalf("FindByEmail: %v", err)
	}
	identity, err := srv.UserRepo.FindSocialIdentity("google", "google-race-subject")
	if err != nil {
		t.Fatalf("FindSocialIdentity: %v", err)
	}
	if identity.UserID != user.ID {
		t.Fatalf("identity user_id = %s, want %s", identity.UserID, user.ID)
	}
}
