package tests

import (
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/service"
	"ride-hailing-api/tests/testutil"
)

type verificationFixture struct {
	srv    *testutil.TestServer
	userID string
	token  string
	email  string
	phone  string
}

func newVerificationFixture(t *testing.T, email, phone string) *verificationFixture {
	t.Helper()
	srv, err := testutil.NewTestServerE()
	if err != nil {
		t.Fatalf("NewTestServerE: %v", err)
	}
	t.Cleanup(srv.Close)

	regResp := srv.PostJSON("/api/v1/auth/register", map[string]string{
		"email": email, "phone": phone, "password": "SecurePass1",
	})
	regResp.AssertStatus(t, http.StatusCreated)
	var reg struct {
		User struct {
			ID string `json:"id"`
		} `json:"user"`
	}
	testutil.ParseJSON(t, regResp.Body, &reg)

	loginResp := srv.PostJSON("/api/v1/auth/login", map[string]string{
		"email": email, "password": "SecurePass1",
	})
	loginResp.AssertStatus(t, http.StatusOK)
	var login struct {
		AccessToken string `json:"access_token"`
	}
	testutil.ParseJSON(t, loginResp.Body, &login)

	return &verificationFixture{
		srv:    srv,
		userID: reg.User.ID,
		token:  login.AccessToken,
		email:  email,
		phone:  phone,
	}
}

func (f *verificationFixture) issueCode(t *testing.T, channel string) string {
	t.Helper()
	svc := service.NewAuthService(f.srv.Config, f.srv.UserRepo)
	code, err := svc.IssueVerificationCode(f.userID, channel)
	if err != nil {
		t.Fatalf("IssueVerificationCode(%s): %v", channel, err)
	}
	if code == "" {
		t.Fatalf("IssueVerificationCode(%s) returned an empty code", channel)
	}
	return code
}

func (f *verificationFixture) postVerify(path, code string) *testutil.TestResponse {
	return f.srv.DoRequest("POST", path, f.token, map[string]string{"code": code})
}

func (f *verificationFixture) assertVerified(t *testing.T, channel string, want bool) {
	t.Helper()
	u, err := f.srv.UserRepo.FindByID(f.userID)
	if err != nil {
		t.Fatalf("FindByID: %v", err)
	}
	got := u.EmailVerified
	if channel == model.VerificationChannelPhone {
		got = u.PhoneVerified
	}
	if got != want {
		t.Fatalf("%s_verified = %v, want %v", channel, got, want)
	}
}

func TestVerificationCodesAreSingleUseAndRejectWrongCodes(t *testing.T) {
	cases := []struct {
		name    string
		channel string
		path    string
		email   string
		phone   string
	}{
		{"email", model.VerificationChannelEmail, "/api/v1/auth/verify-email", "verify.email@test.com", "+13000000001"},
		{"phone", model.VerificationChannelPhone, "/api/v1/auth/verify-phone", "verify.phone@test.com", "+13000000002"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newVerificationFixture(t, tc.email, tc.phone)
			code := f.issueCode(t, tc.channel)

			// Missing/empty code is a validation error (422), not an invalid-code 400.
			resp := f.postVerify(tc.path, "")
			resp.AssertStatus(t, http.StatusUnprocessableEntity)
			f.assertVerified(t, tc.channel, false)

			// Wrong code is 400, never marks verified, and does not consume the
			// real code (a later correct attempt still succeeds).
			wrong := "000000"
			if code == wrong {
				wrong = "111111"
			}
			resp = f.postVerify(tc.path, wrong)
			resp.AssertStatus(t, http.StatusBadRequest)
			resp.AssertJSONHas(t, "error.code", "BAD_REQUEST")
			if !strings.Contains(string(resp.Body), "invalid or expired verification code") {
				t.Fatalf("body = %s, want invalid verification code message", resp.Body)
			}
			f.assertVerified(t, tc.channel, false)

			// Correct code succeeds and flips only the matching flag.
			resp = f.postVerify(tc.path, code)
			resp.AssertStatus(t, http.StatusOK)
			f.assertVerified(t, tc.channel, true)

			// Reusing the consumed code is rejected; the flag stays true.
			resp = f.postVerify(tc.path, code)
			resp.AssertStatus(t, http.StatusBadRequest)
			resp.AssertJSONHas(t, "error.code", "BAD_REQUEST")
			f.assertVerified(t, tc.channel, true)
		})
	}
}

func TestVerificationCodeMissingBodyFieldReturns422(t *testing.T) {
	f := newVerificationFixture(t, "verify.missing@test.com", "+13000000003")
	resp := f.srv.DoRequest("POST", "/api/v1/auth/verify-email", f.token, map[string]string{})
	resp.AssertStatus(t, http.StatusUnprocessableEntity)
	resp.AssertJSONHas(t, "error.code", "VALIDATION_ERROR")
	f.assertVerified(t, model.VerificationChannelEmail, false)
}

func TestVerificationCodeRejectsExpiredAndAbsentCodes(t *testing.T) {
	cases := []struct {
		name    string
		channel string
		path    string
		email   string
		phone   string
	}{
		{"email", model.VerificationChannelEmail, "/api/v1/auth/verify-email", "expired.email@test.com", "+13000000004"},
		{"phone", model.VerificationChannelPhone, "/api/v1/auth/verify-phone", "expired.phone@test.com", "+13000000005"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newVerificationFixture(t, tc.email, tc.phone)

			// No code has ever been issued for this user/channel.
			f.postVerify(tc.path, "123456").AssertStatus(t, http.StatusBadRequest)
			f.assertVerified(t, tc.channel, false)

			// A matching hash whose expiry is in the past is still rejected.
			const expiredCode = "654321"
			err := f.srv.UserRepo.CreateVerificationCode(&model.VerificationCode{
				UserID:    f.userID,
				Channel:   tc.channel,
				CodeHash:  service.HashVerificationCode(expiredCode),
				ExpiresAt: time.Now().Add(-time.Minute),
			})
			if err != nil {
				t.Fatalf("CreateVerificationCode: %v", err)
			}
			resp := f.postVerify(tc.path, expiredCode)
			resp.AssertStatus(t, http.StatusBadRequest)
			resp.AssertJSONHas(t, "error.code", "BAD_REQUEST")
			f.assertVerified(t, tc.channel, false)
		})
	}
}

func TestVerificationCodeAttemptLimitThrottlesWrongGuesses(t *testing.T) {
	cases := []struct {
		name    string
		channel string
		path    string
		email   string
		phone   string
	}{
		{"email", model.VerificationChannelEmail, "/api/v1/auth/verify-email", "throttle.email@test.com", "+13000000008"},
		{"phone", model.VerificationChannelPhone, "/api/v1/auth/verify-phone", "throttle.phone@test.com", "+13000000009"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newVerificationFixture(t, tc.email, tc.phone)
			code := f.issueCode(t, tc.channel)
			wrong := "000000"
			if code == wrong {
				wrong = "111111"
			}

			maxAttempts := f.srv.Config.Auth.VerificationMaxAttempts
			if maxAttempts <= 0 {
				maxAttempts = 5
			}
			for i := 0; i < maxAttempts; i++ {
				resp := f.postVerify(tc.path, wrong)
				resp.AssertStatus(t, http.StatusBadRequest)
				resp.AssertJSONHas(t, "error.code", "BAD_REQUEST")
				f.assertVerified(t, tc.channel, false)
			}

			// Reaching the cap consumes the code; the correct value is rejected.
			resp := f.postVerify(tc.path, code)
			resp.AssertStatus(t, http.StatusBadRequest)
			resp.AssertJSONHas(t, "error.code", "BAD_REQUEST")
			f.assertVerified(t, tc.channel, false)

			// A newly issued code resets the challenge and works.
			fresh := f.issueCode(t, tc.channel)
			f.postVerify(tc.path, fresh).AssertStatus(t, http.StatusOK)
			f.assertVerified(t, tc.channel, true)
		})
	}
}

func TestVerificationWriteFailureReturns500WithoutMarkingVerified(t *testing.T) {
	cases := []struct {
		name    string
		channel string
		path    string
		email   string
		phone   string
	}{
		{"email", model.VerificationChannelEmail, "/api/v1/auth/verify-email", "writefail.email@test.com", "+13000000006"},
		{"phone", model.VerificationChannelPhone, "/api/v1/auth/verify-phone", "writefail.phone@test.com", "+13000000007"},
	}

	for _, tc := range cases {
		t.Run(tc.name+" consume failure", func(t *testing.T) {
			f := newVerificationFixture(t, tc.email, tc.phone)
			code := f.issueCode(t, tc.channel)

			f.srv.UserRepo.SetFailNextConsumeVerificationCode(errors.New("pq: connection reset by peer"))
			resp := f.postVerify(tc.path, code)
			resp.AssertStatus(t, http.StatusInternalServerError)
			if !strings.Contains(string(resp.Body), "failed to verify "+tc.channel) {
				t.Fatalf("body = %s, want operation sentence", resp.Body)
			}
			if strings.Contains(string(resp.Body), "pq:") || strings.Contains(string(resp.Body), "connection reset") {
				t.Fatalf("body leaks driver error: %s", resp.Body)
			}
			f.assertVerified(t, tc.channel, false)

			// Consume failed, so the code was not consumed and a retry works.
			f.postVerify(tc.path, code).AssertStatus(t, http.StatusOK)
			f.assertVerified(t, tc.channel, true)
		})

		t.Run(tc.name+" update failure", func(t *testing.T) {
			f := newVerificationFixture(t, tc.email, tc.phone)
			code := f.issueCode(t, tc.channel)

			f.srv.UserRepo.SetFailNextUpdateUser(errors.New("pq: connection reset by peer"))
			resp := f.postVerify(tc.path, code)
			resp.AssertStatus(t, http.StatusInternalServerError)
			if !strings.Contains(string(resp.Body), "failed to verify "+tc.channel) {
				t.Fatalf("body = %s, want operation sentence", resp.Body)
			}
			if strings.Contains(string(resp.Body), "pq:") || strings.Contains(string(resp.Body), "connection reset") {
				t.Fatalf("body leaks driver error: %s", resp.Body)
			}
			f.assertVerified(t, tc.channel, false)

			// Fail-closed recovery: the consume succeeded before the failed
			// user update, so the spent code cannot be replayed and the user
			// must request a fresh code to become verified.
			f.postVerify(tc.path, code).AssertStatus(t, http.StatusBadRequest)
			f.assertVerified(t, tc.channel, false)
			fresh := f.issueCode(t, tc.channel)
			f.postVerify(tc.path, fresh).AssertStatus(t, http.StatusOK)
			f.assertVerified(t, tc.channel, true)
		})
	}
}
