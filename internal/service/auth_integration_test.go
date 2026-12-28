//go:build integration

package service_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

type integrationSocialVerifier struct {
	identities map[string]*config.SocialIdentity
}

func (v *integrationSocialVerifier) Verify(_ context.Context, _ string, token string) (*config.SocialIdentity, error) {
	identity, ok := v.identities[token]
	if !ok {
		return nil, service.ErrInvalidSocialToken
	}
	copied := *identity
	return &copied, nil
}

func connectAuthTestPG(t *testing.T) *sqlx.DB {
	t.Helper()
	db, err := sqlx.Connect("postgres", config.Load().DatabaseURL())
	if err != nil {
		t.Skipf("skipping DB-backed auth integration test (no database): %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	db.SetMaxOpenConns(1)
	return db
}

func createAuthTempTables(t *testing.T, db *sqlx.DB) {
	t.Helper()
	for _, ddl := range []string{
		`CREATE TEMP TABLE users (
			id              UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
			email           TEXT        UNIQUE NOT NULL,
			phone           TEXT        UNIQUE NOT NULL,
			password_hash   TEXT        NOT NULL,
			role            TEXT        NOT NULL DEFAULT 'rider',
			email_verified  BOOLEAN     NOT NULL DEFAULT FALSE,
			phone_verified  BOOLEAN     NOT NULL DEFAULT FALSE,
			status          TEXT        NOT NULL DEFAULT 'active',
			created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TEMP TABLE riders (
			user_id    UUID PRIMARY KEY,
			first_name TEXT NOT NULL DEFAULT '',
			last_name  TEXT NOT NULL DEFAULT '',
			photo_url  TEXT NOT NULL DEFAULT '',
			status     TEXT NOT NULL DEFAULT 'idle',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TEMP TABLE refresh_tokens (
			id         UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
			user_id    UUID        NOT NULL,
			token_hash TEXT        NOT NULL,
			expires_at TIMESTAMPTZ NOT NULL,
			revoked    BOOLEAN     NOT NULL DEFAULT FALSE,
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TEMP TABLE verification_codes (
			id              UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
			user_id         UUID        NOT NULL,
			channel         TEXT        NOT NULL,
			code_hash       TEXT        NOT NULL,
			failed_attempts INTEGER     NOT NULL DEFAULT 0,
			expires_at      TIMESTAMPTZ NOT NULL,
			consumed_at     TIMESTAMPTZ,
			created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
		)`,
		`CREATE TEMP TABLE social_identities (
			id         UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
			provider   TEXT        NOT NULL,
			subject    TEXT        NOT NULL,
			user_id    UUID        NOT NULL,
			email      TEXT        NOT NULL DEFAULT '',
			created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
			UNIQUE (provider, subject)
		)`,
	} {
		if _, err := db.Exec(ddl); err != nil {
			t.Fatalf("create temp table: %v", err)
		}
	}
	for _, table := range []string{"social_identities", "verification_codes", "refresh_tokens", "riders", "users"} {
		tableName := table
		t.Cleanup(func() { _, _ = db.Exec("DROP TABLE IF EXISTS " + tableName) })
	}
}

func TestAuthServiceIntegration(t *testing.T) {
	db := connectAuthTestPG(t)
	createAuthTempTables(t, db)
	repo := repository.NewUserRepo(db)

	verifier := &integrationSocialVerifier{identities: map[string]*config.SocialIdentity{
		"verify-token": {
			Provider:      "dev",
			Subject:       "existing-subject",
			Email:         "existing.link@test.com",
			EmailVerified: true,
		},
		"unverified-token": {
			Provider:      "dev",
			Subject:       "unverified-subject",
			Email:         "existing.link@test.com",
			EmailVerified: false,
		},
		"driver-token": {
			Provider:      "dev",
			Subject:       "driver-subject",
			Email:         "driver.link@test.com",
			EmailVerified: true,
		},
		"new-token": {
			Provider:      "dev",
			Subject:       "new-subject",
			Email:         "new.social@test.com",
			EmailVerified: true,
		},
	}}
	cfg := &config.Config{
		JWTSecret:     "integration-secret",
		JWTAccessTTL:  time.Minute,
		JWTRefreshTTL: time.Hour,
		DebugLogging:  true,
		Auth: config.AuthConfig{
			VerificationCodeTTL:     10 * time.Minute,
			VerificationMaxAttempts: 2,
			SocialVerifier:          verifier,
		},
	}
	svc := service.NewAuthService(cfg, repo)

	// DEBUG_LOGGING alone never enables raw dev-code issuance, even with a
	// real repository.
	user, err := svc.Register("verify.int@test.com", "+13000000300", "SecurePass1")
	if err != nil {
		t.Fatalf("Register: %v", err)
	}
	if user.ID == "" {
		t.Fatal("Register returned empty id")
	}
	if _, issueErr := svc.IssueVerificationCode(user.ID, model.VerificationChannelEmail); !errors.Is(issueErr, service.ErrVerificationIssuanceOff) {
		t.Fatalf("IssueVerificationCode with DEBUG_LOGGING only = %v, want ErrVerificationIssuanceOff", issueErr)
	}
	cfg.Auth.DevIssueCodes = true

	// Verification code expiry against the real query.
	expiredCode := "654321"
	if createErr := repo.CreateVerificationCode(&model.VerificationCode{
		UserID:    user.ID,
		Channel:   model.VerificationChannelPhone,
		CodeHash:  service.HashVerificationCode(expiredCode),
		ExpiresAt: time.Now().Add(-time.Minute),
	}); createErr != nil {
		t.Fatalf("CreateVerificationCode expired: %v", createErr)
	}
	if verifyErr := svc.VerifyPhone(user.ID, expiredCode); !errors.Is(verifyErr, service.ErrInvalidVerificationCode) {
		t.Fatalf("expired code error = %v, want ErrInvalidVerificationCode", verifyErr)
	}

	// Wrong-guess cap consumes the code; the correct value is then rejected.
	code, err := svc.IssueVerificationCode(user.ID, model.VerificationChannelEmail)
	if err != nil {
		t.Fatalf("IssueVerificationCode: %v", err)
	}
	wrong := "000000"
	if code == wrong {
		wrong = "111111"
	}
	for i := 0; i < 2; i++ {
		if verifyErr := svc.VerifyEmail(user.ID, wrong); !errors.Is(verifyErr, service.ErrInvalidVerificationCode) {
			t.Fatalf("wrong attempt %d error = %v, want ErrInvalidVerificationCode", i+1, verifyErr)
		}
	}
	if verifyErr := svc.VerifyEmail(user.ID, code); !errors.Is(verifyErr, service.ErrInvalidVerificationCode) {
		t.Fatalf("correct code after attempt cap error = %v, want ErrInvalidVerificationCode", verifyErr)
	}
	unverified, err := repo.FindByID(user.ID)
	if err != nil {
		t.Fatalf("FindByID: %v", err)
	}
	if unverified.EmailVerified {
		t.Fatal("user verified after throttled code")
	}

	// Fresh code supersedes prior pending codes, verifies once, and rejects
	// reuse/supersession.
	code1, err := svc.IssueVerificationCode(user.ID, model.VerificationChannelEmail)
	if err != nil {
		t.Fatalf("IssueVerificationCode code1: %v", err)
	}
	code2, err := svc.IssueVerificationCode(user.ID, model.VerificationChannelEmail)
	if err != nil {
		t.Fatalf("IssueVerificationCode code2: %v", err)
	}
	if verifyErr := svc.VerifyEmail(user.ID, code1); !errors.Is(verifyErr, service.ErrInvalidVerificationCode) {
		t.Fatalf("superseded code error = %v, want ErrInvalidVerificationCode", verifyErr)
	}
	if verifyErr := svc.VerifyEmail(user.ID, code2); verifyErr != nil {
		t.Fatalf("VerifyEmail code2: %v", verifyErr)
	}
	if verifyErr := svc.VerifyEmail(user.ID, code2); !errors.Is(verifyErr, service.ErrInvalidVerificationCode) {
		t.Fatalf("reused code error = %v, want ErrInvalidVerificationCode", verifyErr)
	}
	verified, err := repo.FindByID(user.ID)
	if err != nil {
		t.Fatalf("FindByID verified: %v", err)
	}
	if !verified.EmailVerified {
		t.Fatal("fresh code did not mark email verified")
	}

	// Social login: unverified provider email cannot link an existing rider.
	existing, err := svc.Register("existing.link@test.com", "+13000000301", "SecurePass1")
	if err != nil {
		t.Fatalf("Register existing: %v", err)
	}
	if _, _, socialErr := svc.SocialLogin("dev", "unverified-token"); !errors.Is(socialErr, service.ErrSocialEmailNotVerified) {
		t.Fatalf("unverified-email link error = %v, want ErrSocialEmailNotVerified", socialErr)
	}
	if _, findErr := repo.FindSocialIdentity("dev", "unverified-subject"); !errors.Is(findErr, repository.ErrNotFound) {
		t.Fatalf("unverified email linked identity; FindSocialIdentity error = %v", findErr)
	}

	// Verified provider email links the existing rider and issues a real pair.
	tokens, linkedUser, socialErr := svc.SocialLogin("dev", "verify-token")
	if socialErr != nil {
		t.Fatalf("verified SocialLogin: %v", socialErr)
	}
	if tokens == nil || tokens.AccessToken == "" || tokens.RefreshToken == "" {
		t.Fatal("SocialLogin returned incomplete token pair")
	}
	if linkedUser.ID != existing.ID {
		t.Fatalf("linked user = %s, want existing %s", linkedUser.ID, existing.ID)
	}
	identity, err := repo.FindSocialIdentity("dev", "existing-subject")
	if err != nil {
		t.Fatalf("FindSocialIdentity: %v", err)
	}
	if identity.UserID != existing.ID {
		t.Fatalf("stored identity user = %s, want %s", identity.UserID, existing.ID)
	}

	// Existing non-rider account cannot be promoted or linked.
	driverUser, err := svc.Register("driver.link@test.com", "+13000000302", "SecurePass1")
	if err != nil {
		t.Fatalf("Register driver: %v", err)
	}
	driverUser.Role = "driver"
	if updateErr := repo.UpdateUser(driverUser); updateErr != nil {
		t.Fatalf("UpdateUser driver: %v", updateErr)
	}
	if _, _, socialErr = svc.SocialLogin("dev", "driver-token"); !errors.Is(socialErr, service.ErrSocialRoleEscalation) {
		t.Fatalf("non-rider SocialLogin error = %v, want ErrSocialRoleEscalation", socialErr)
	}
	if _, findErr := repo.FindSocialIdentity("dev", "driver-subject"); !errors.Is(findErr, repository.ErrNotFound) {
		t.Fatalf("non-rider social login linked identity; error = %v", findErr)
	}
	reloadedDriver, err := repo.FindByID(driverUser.ID)
	if err != nil {
		t.Fatalf("FindByID driver: %v", err)
	}
	if reloadedDriver.Role != "driver" {
		t.Fatalf("driver role changed to %q", reloadedDriver.Role)
	}

	// New social rider creation persists user + rider + identity + refresh token.
	newTokens, newUser, socialErr := svc.SocialLogin("dev", "new-token")
	if socialErr != nil {
		t.Fatalf("new SocialLogin: %v", socialErr)
	}
	if newTokens == nil || newUser == nil || newUser.Role != "rider" || !newUser.EmailVerified {
		t.Fatalf("new social user/tokens = %+v / %+v", newUser, newTokens)
	}
	if _, riderErr := repo.FindRiderByID(newUser.ID); riderErr != nil {
		t.Fatalf("new social rider profile missing: %v", riderErr)
	}
}
