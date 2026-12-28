//go:build integration

package repository

import (
	"errors"
	"testing"
	"time"

	"ride-hailing-api/internal/model"
)

// TestUserAuthRepoIntegration exercises the real UserRepo SQL for verification
// codes (expiry, single-use consume, wrong-attempt cap/invalidation) and social
// identities (find/create + unique conflict) against a live DB, using TEMP
// tables shaped like migrations 002, 026 and 034.
func TestUserAuthRepoIntegration(t *testing.T) {
	db := connectPG(t)
	db.SetMaxOpenConns(1)
	t.Cleanup(func() {
		_, _ = db.Exec("DROP TABLE IF EXISTS social_identities")
		_, _ = db.Exec("DROP TABLE IF EXISTS verification_codes")
		_, _ = db.Exec("DROP TABLE IF EXISTS users")
	})

	mustExec(t, db, `CREATE TEMP TABLE users (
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
	)`)
	mustExec(t, db, `CREATE TEMP TABLE verification_codes (
		id              UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
		user_id         UUID        NOT NULL,
		channel         TEXT        NOT NULL,
		code_hash       TEXT        NOT NULL,
		failed_attempts INTEGER     NOT NULL DEFAULT 0,
		expires_at      TIMESTAMPTZ NOT NULL,
		consumed_at     TIMESTAMPTZ,
		created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
	)`)
	mustExec(t, db, `CREATE TEMP TABLE social_identities (
		id         UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
		provider   TEXT        NOT NULL,
		subject    TEXT        NOT NULL,
		user_id    UUID        NOT NULL,
		email      TEXT        NOT NULL DEFAULT '',
		created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
		UNIQUE (provider, subject)
	)`)

	repo := NewUserRepo(db)

	user := &model.User{
		Email:        "repo.auth@example.com",
		Phone:        "+13000000200",
		PasswordHash: "hash",
		Role:         "rider",
		Status:       "active",
	}
	if err := repo.CreateUser(user); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	if user.ID == "" {
		t.Fatal("CreateUser returned empty id")
	}
	// Duplicate email is a conflict (duplicate prevention).
	dup := &model.User{
		Email:        "repo.auth@example.com",
		Phone:        "+13000000201",
		PasswordHash: "hash",
		Role:         "rider",
		Status:       "active",
	}
	if err := repo.CreateUser(dup); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate CreateUser error = %v, want ErrConflict", err)
	}

	// Expired codes are invisible to FindLatestVerificationCode.
	expired := &model.VerificationCode{
		UserID:    user.ID,
		Channel:   model.VerificationChannelEmail,
		CodeHash:  "expired-hash",
		ExpiresAt: time.Now().Add(-time.Minute),
	}
	if err := repo.CreateVerificationCode(expired); err != nil {
		t.Fatalf("CreateVerificationCode expired: %v", err)
	}
	if _, err := repo.FindLatestVerificationCode(user.ID, model.VerificationChannelEmail); !errors.Is(err, ErrNotFound) {
		t.Fatalf("FindLatest expired error = %v, want ErrNotFound", err)
	}

	// Live code: wrong attempts increment and the cap atomically consumes it.
	live := &model.VerificationCode{
		UserID:    user.ID,
		Channel:   model.VerificationChannelEmail,
		CodeHash:  "live-hash",
		ExpiresAt: time.Now().Add(10 * time.Minute),
	}
	if err := repo.CreateVerificationCode(live); err != nil {
		t.Fatalf("CreateVerificationCode live: %v", err)
	}
	latest, err := repo.FindLatestVerificationCode(user.ID, model.VerificationChannelEmail)
	if err != nil {
		t.Fatalf("FindLatestVerificationCode live: %v", err)
	}
	if latest.ID != live.ID || latest.FailedAttempts != 0 {
		t.Fatalf("latest code = %+v, want live id %s attempts 0", latest, live.ID)
	}
	for wantAttempts := 1; wantAttempts <= 3; wantAttempts++ {
		attempts, err := repo.RecordFailedVerificationAttempt(latest.ID, 3)
		if err != nil {
			t.Fatalf("RecordFailedVerificationAttempt %d: %v", wantAttempts, err)
		}
		if attempts != wantAttempts {
			t.Fatalf("attempts = %d, want %d", attempts, wantAttempts)
		}
	}
	if _, err := repo.FindLatestVerificationCode(user.ID, model.VerificationChannelEmail); !errors.Is(err, ErrNotFound) {
		t.Fatalf("FindLatest after cap error = %v, want ErrNotFound (consumed)", err)
	}
	if _, err := repo.RecordFailedVerificationAttempt(latest.ID, 3); !errors.Is(err, ErrNotFound) {
		t.Fatalf("RecordFailedVerificationAttempt on consumed code error = %v, want ErrNotFound", err)
	}

	// Issuing a new code invalidates older unconsumed codes for the channel
	// (duplicate prevention), and ConsumeVerificationCode is single-use.
	first := &model.VerificationCode{
		UserID:    user.ID,
		Channel:   model.VerificationChannelPhone,
		CodeHash:  "first-hash",
		ExpiresAt: time.Now().Add(10 * time.Minute),
	}
	if err := repo.CreateVerificationCode(first); err != nil {
		t.Fatalf("CreateVerificationCode first: %v", err)
	}
	if err := repo.InvalidateUserVerificationCodes(user.ID, model.VerificationChannelPhone); err != nil {
		t.Fatalf("InvalidateUserVerificationCodes: %v", err)
	}
	if _, err := repo.FindLatestVerificationCode(user.ID, model.VerificationChannelPhone); !errors.Is(err, ErrNotFound) {
		t.Fatalf("FindLatest after invalidate error = %v, want ErrNotFound", err)
	}
	second := &model.VerificationCode{
		UserID:    user.ID,
		Channel:   model.VerificationChannelPhone,
		CodeHash:  "second-hash",
		ExpiresAt: time.Now().Add(10 * time.Minute),
	}
	if err := repo.CreateVerificationCode(second); err != nil {
		t.Fatalf("CreateVerificationCode second: %v", err)
	}
	if err := repo.ConsumeVerificationCode(second.ID); err != nil {
		t.Fatalf("ConsumeVerificationCode: %v", err)
	}
	if err := repo.ConsumeVerificationCode(second.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second ConsumeVerificationCode error = %v, want ErrNotFound (single-use)", err)
	}

	// Verified flag update persists.
	user.PhoneVerified = true
	if err := repo.UpdateUser(user); err != nil {
		t.Fatalf("UpdateUser: %v", err)
	}
	reloaded, err := repo.FindByID(user.ID)
	if err != nil {
		t.Fatalf("FindByID: %v", err)
	}
	if !reloaded.PhoneVerified || reloaded.EmailVerified {
		t.Fatalf("reloaded verified flags = email %v phone %v", reloaded.EmailVerified, reloaded.PhoneVerified)
	}

	// Social identities: create/find and unique conflict on (provider, subject).
	identity := &model.SocialIdentity{
		Provider: "google",
		Subject:  "repo-subject-1",
		UserID:   user.ID,
		Email:    user.Email,
	}
	if err := repo.CreateSocialIdentity(identity); err != nil {
		t.Fatalf("CreateSocialIdentity: %v", err)
	}
	found, err := repo.FindSocialIdentity("google", "repo-subject-1")
	if err != nil {
		t.Fatalf("FindSocialIdentity: %v", err)
	}
	if found.UserID != user.ID || found.Email != user.Email {
		t.Fatalf("found social identity = %+v", found)
	}
	duplicateIdentity := &model.SocialIdentity{
		Provider: "google",
		Subject:  "repo-subject-1",
		UserID:   user.ID,
		Email:    user.Email,
	}
	if err := repo.CreateSocialIdentity(duplicateIdentity); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate CreateSocialIdentity error = %v, want ErrConflict", err)
	}
}
