package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/jmoiron/sqlx"

	"ride-hailing-api/internal/model"
)

type UserRepository interface {
	CreateUser(u *model.User) error
	FindByEmail(email string) (*model.User, error)
	FindByID(id string) (*model.User, error)
	UpdateUser(u *model.User) error
	CreateRider(rider *model.Rider) error
	FindRiderByID(userID string) (*model.Rider, error)
	UpdateRider(rider *model.Rider) error
	CreateDriver(driver *model.Driver) error
	FindDriverByID(userID string) (*model.Driver, error)
	UpdateDriver(driver *model.Driver) error
	SoftDeleteUser(userID string) error
	CreateRefreshToken(token *model.RefreshToken) error
	FindRefreshTokenByHash(hash string) (*model.RefreshToken, error)
	RevokeRefreshToken(id string) error
	CreatePasswordResetToken(token *model.PasswordResetToken) error
	FindPasswordResetTokenByHash(hash string) (*model.PasswordResetToken, error)
	RevokePasswordResetToken(id string) error
	RevokeUserPasswordResetTokens(userID string) error

	CreateVerificationCode(code *model.VerificationCode) error
	InvalidateUserVerificationCodes(userID, channel string) error
	FindLatestVerificationCode(userID, channel string) (*model.VerificationCode, error)
	ConsumeVerificationCode(id string) error
	RecordFailedVerificationAttempt(id string, maxAttempts int) (int, error)

	FindSocialIdentity(provider, subject string) (*model.SocialIdentity, error)
	CreateSocialIdentity(identity *model.SocialIdentity) error
}

var _ UserRepository = (*UserRepo)(nil)

type UserRepo struct {
	db *sqlx.DB
}

func NewUserRepo(db *sqlx.DB) *UserRepo {
	return &UserRepo{db: db}
}

func (r *UserRepo) CreateUser(u *model.User) error {
	query := `
		INSERT INTO users (email, phone, password_hash, role, email_verified, phone_verified, status)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		RETURNING id, created_at, updated_at`
	err := r.db.QueryRow(query, u.Email, u.Phone, u.PasswordHash, u.Role,
		u.EmailVerified, u.PhoneVerified, u.Status).
		Scan(&u.ID, &u.CreatedAt, &u.UpdatedAt)
	return wrapDB("create user", err)
}

func (r *UserRepo) FindByEmail(email string) (*model.User, error) {
	u := &model.User{}
	err := r.db.Get(u, "SELECT * FROM users WHERE email = $1", email)
	if err != nil {
		return nil, wrapDB("load user by email", err)
	}
	return u, nil
}

func (r *UserRepo) FindByID(id string) (*model.User, error) {
	u := &model.User{}
	err := r.db.Get(u, "SELECT * FROM users WHERE id = $1", id)
	if err != nil {
		return nil, wrapDB("load user by id", err)
	}
	return u, nil
}

func (r *UserRepo) UpdateUser(u *model.User) error {
	_, err := r.db.Exec(`
		UPDATE users SET email=$1, phone=$2, password_hash=$3, email_verified=$4,
		phone_verified=$5, status=$6, role=$7, updated_at=NOW() WHERE id=$8`,
		u.Email, u.Phone, u.PasswordHash, u.EmailVerified,
		u.PhoneVerified, u.Status, u.Role, u.ID)
	return wrapDB("update user", err)
}

// UpdateUserVersioned is the optimistic-concurrency profile/contact write
// (migration 044). ExpectedVersion nil uses the version already loaded on u when
// non-zero, so a read-modify-write race is still caught; a zero-row guard is a
// typed stale-version conflict (409).
func (r *UserRepo) UpdateUserVersioned(u *model.User, expectedVersion *int64) (*model.User, error) {
	expected := expectedVersion
	if expected == nil && u.Version > 0 {
		v := u.Version
		expected = &v
	}
	query := `
		UPDATE users SET email=$1, phone=$2, password_hash=$3, email_verified=$4,
		phone_verified=$5, status=$6, role=$7, updated_at=NOW(), version=version+1
		WHERE id=$8`
	args := []any{u.Email, u.Phone, u.PasswordHash, u.EmailVerified,
		u.PhoneVerified, u.Status, u.Role, u.ID}
	if expected != nil {
		query += ` AND version=$9`
		args = append(args, *expected)
	}
	query += ` RETURNING *`
	updated := &model.User{}
	if err := r.db.GetContext(context.Background(), updated, query, args...); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			if expected != nil {
				if exists, eerr := r.rowExists("users", "id", u.ID); eerr != nil {
					return nil, wrapDB("inspect user update", eerr)
				} else if exists {
					return nil, staleVersionError("update user")
				}
			}
			return nil, wrapDB("update user", sql.ErrNoRows)
		}
		return nil, wrapDB("update user", err)
	}
	return updated, nil
}

func (r *UserRepo) rowExists(table, column, id string) (bool, error) {
	var exists bool
	err := r.db.Get(&exists, fmt.Sprintf(`SELECT EXISTS(SELECT 1 FROM %s WHERE %s = $1)`, table, column), id)
	return exists, err
}

func (r *UserRepo) CreateRider(rider *model.Rider) error {
	_, err := r.db.Exec(`
		INSERT INTO riders (user_id, first_name, last_name, status)
		VALUES ($1, $2, $3, $4)`,
		rider.UserID, rider.FirstName, rider.LastName, rider.Status)
	return wrapDB("create rider", err)
}

func (r *UserRepo) FindRiderByID(userID string) (*model.Rider, error) {
	rd := &model.Rider{}
	err := r.db.Get(rd, "SELECT * FROM riders WHERE user_id = $1", userID)
	if err != nil {
		return nil, wrapDB("load rider", err)
	}
	return rd, nil
}

func (r *UserRepo) UpdateRider(rider *model.Rider) error {
	_, err := r.db.Exec(`
		UPDATE riders SET first_name=$1, last_name=$2, photo_url=$3,
		status=$4, updated_at=NOW() WHERE user_id=$5`,
		rider.FirstName, rider.LastName, rider.PhotoURL, rider.Status, rider.UserID)
	return wrapDB("update rider", err)
}

// UpdateRiderVersioned updates the rider profile/status with the optimistic
// version guard (migration 044). ExpectedVersion nil falls back to the loaded
// rider.Version when non-zero; a stale write returns ErrStaleVersion+ErrConflict.
func (r *UserRepo) UpdateRiderVersioned(rider *model.Rider, expectedVersion *int64) (*model.Rider, error) {
	expected := expectedVersion
	if expected == nil && rider.Version > 0 {
		v := rider.Version
		expected = &v
	}
	query := `
		UPDATE riders SET first_name=$1, last_name=$2, photo_url=$3,
		status=$4, updated_at=NOW(), version=version+1
		WHERE user_id=$5`
	args := []any{rider.FirstName, rider.LastName, rider.PhotoURL, rider.Status, rider.UserID}
	if expected != nil {
		query += ` AND version=$6`
		args = append(args, *expected)
	}
	query += ` RETURNING *`
	updated := &model.Rider{}
	if err := r.db.GetContext(context.Background(), updated, query, args...); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			if expected != nil {
				if exists, eerr := r.rowExists("riders", "user_id", rider.UserID); eerr != nil {
					return nil, wrapDB("inspect rider update", eerr)
				} else if exists {
					return nil, staleVersionError("update rider")
				}
			}
			return nil, wrapDB("update rider", sql.ErrNoRows)
		}
		return nil, wrapDB("update rider", err)
	}
	return updated, nil
}

func (r *UserRepo) CreateDriver(driver *model.Driver) error {
	_, err := r.db.Exec(`
		INSERT INTO drivers (user_id, first_name, last_name, status, onboarding_status)
		VALUES ($1, $2, $3, $4, $5)`,
		driver.UserID, driver.FirstName, driver.LastName, driver.Status, driver.OnboardingStatus)
	return wrapDB("create driver", err)
}

func (r *UserRepo) FindDriverByID(userID string) (*model.Driver, error) {
	d := &model.Driver{}
	err := r.db.Get(d, "SELECT * FROM drivers WHERE user_id = $1", userID)
	if err != nil {
		return nil, wrapDB("load driver", err)
	}
	return d, nil
}

func (r *UserRepo) UpdateDriver(driver *model.Driver) error {
	_, err := r.db.Exec(`
		UPDATE drivers SET first_name=$1, last_name=$2, photo_url=$3,
		status=$4, updated_at=NOW() WHERE user_id=$5`,
		driver.FirstName, driver.LastName, driver.PhotoURL, driver.Status, driver.UserID)
	return wrapDB("update driver", err)
}

// UpdateDriverVersioned updates the driver profile/status with the optimistic
// version guard (migration 044).
func (r *UserRepo) UpdateDriverVersioned(driver *model.Driver, expectedVersion *int64) (*model.Driver, error) {
	expected := expectedVersion
	if expected == nil && driver.Version > 0 {
		v := driver.Version
		expected = &v
	}
	query := `
		UPDATE drivers SET first_name=$1, last_name=$2, photo_url=$3,
		status=$4, updated_at=NOW(), version=version+1
		WHERE user_id=$5`
	args := []any{driver.FirstName, driver.LastName, driver.PhotoURL, driver.Status, driver.UserID}
	if expected != nil {
		query += ` AND version=$6`
		args = append(args, *expected)
	}
	query += ` RETURNING *`
	updated := &model.Driver{}
	if err := r.db.GetContext(context.Background(), updated, query, args...); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			if expected != nil {
				if exists, eerr := r.rowExists("drivers", "user_id", driver.UserID); eerr != nil {
					return nil, wrapDB("inspect driver update", eerr)
				} else if exists {
					return nil, staleVersionError("update driver")
				}
			}
			return nil, wrapDB("update driver", sql.ErrNoRows)
		}
		return nil, wrapDB("update driver", err)
	}
	return updated, nil
}

func (r *UserRepo) SoftDeleteUser(userID string) error {
	_, err := r.db.Exec("UPDATE users SET status='deleted', updated_at=NOW() WHERE id=$1", userID)
	return wrapDB("soft delete user", err)
}

func (r *UserRepo) CreateRefreshToken(token *model.RefreshToken) error {
	_, err := r.db.Exec(`
		INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
		VALUES ($1, $2, $3)`,
		token.UserID, token.TokenHash, token.ExpiresAt)
	return wrapDB("create refresh token", err)
}

func (r *UserRepo) FindRefreshTokenByHash(hash string) (*model.RefreshToken, error) {
	t := &model.RefreshToken{}
	err := r.db.Get(t, "SELECT * FROM refresh_tokens WHERE token_hash = $1 AND revoked = FALSE LIMIT 1", hash)
	if err != nil {
		return nil, wrapDB("load refresh token", err)
	}
	return t, nil
}

func (r *UserRepo) RevokeRefreshToken(id string) error {
	_, err := r.db.Exec("UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1", id)
	return wrapDB("revoke refresh token", err)
}

func (r *UserRepo) CreatePasswordResetToken(token *model.PasswordResetToken) error {
	_, err := r.db.Exec(`
		INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
		VALUES ($1, $2, $3)`,
		token.UserID, token.TokenHash, token.ExpiresAt)
	return wrapDB("create password reset token", err)
}

func (r *UserRepo) FindPasswordResetTokenByHash(hash string) (*model.PasswordResetToken, error) {
	t := &model.PasswordResetToken{}
	err := r.db.Get(t, "SELECT * FROM password_reset_tokens WHERE token_hash = $1 AND used = FALSE LIMIT 1", hash)
	if err != nil {
		return nil, wrapDB("load password reset token", err)
	}
	return t, nil
}

func (r *UserRepo) RevokePasswordResetToken(id string) error {
	_, err := r.db.Exec("UPDATE password_reset_tokens SET used = TRUE WHERE id = $1", id)
	return wrapDB("revoke password reset token", err)
}

func (r *UserRepo) RevokeUserPasswordResetTokens(userID string) error {
	_, err := r.db.Exec("UPDATE password_reset_tokens SET used = TRUE WHERE user_id = $1 AND used = FALSE", userID)
	return wrapDB("revoke user password reset tokens", err)
}

func (r *UserRepo) CreateVerificationCode(code *model.VerificationCode) error {
	err := r.db.QueryRow(`
		INSERT INTO verification_codes (user_id, channel, code_hash, expires_at)
		VALUES ($1, $2, $3, $4)
		RETURNING id, created_at`,
		code.UserID, code.Channel, code.CodeHash, code.ExpiresAt).
		Scan(&code.ID, &code.CreatedAt)
	return wrapDB("create verification code", err)
}

func (r *UserRepo) InvalidateUserVerificationCodes(userID, channel string) error {
	_, err := r.db.Exec(`
		UPDATE verification_codes
		SET consumed_at = NOW()
		WHERE user_id = $1 AND channel = $2 AND consumed_at IS NULL`,
		userID, channel)
	return wrapDB("invalidate verification codes", err)
}

func (r *UserRepo) FindLatestVerificationCode(userID, channel string) (*model.VerificationCode, error) {
	vc := &model.VerificationCode{}
	err := r.db.Get(vc, `
		SELECT * FROM verification_codes
		WHERE user_id = $1 AND channel = $2
		  AND consumed_at IS NULL AND expires_at > NOW()
		ORDER BY created_at DESC, id DESC
		LIMIT 1`, userID, channel)
	if err != nil {
		return nil, wrapDB("load verification code", err)
	}
	return vc, nil
}

func (r *UserRepo) ConsumeVerificationCode(id string) error {
	res, err := r.db.Exec(
		"UPDATE verification_codes SET consumed_at = NOW() WHERE id = $1 AND consumed_at IS NULL", id)
	if err != nil {
		return wrapDB("consume verification code", err)
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return wrapDB("consume verification code", err)
	}
	if affected == 0 {
		return wrapDB("consume verification code", sql.ErrNoRows)
	}
	return nil
}

// RecordFailedVerificationAttempt atomically increments the code's wrong-code
// counter and consumes it once the cap is reached. The WHERE clause makes the
// increment and the exhaustion consume a single write so concurrent guesses
// cannot exceed the limit.
func (r *UserRepo) RecordFailedVerificationAttempt(id string, maxAttempts int) (int, error) {
	if maxAttempts <= 0 {
		maxAttempts = 1
	}
	var attempts int
	err := r.db.QueryRow(`
		UPDATE verification_codes
		SET failed_attempts = failed_attempts + 1,
		    consumed_at = CASE
		        WHEN failed_attempts + 1 >= $2 THEN NOW()
		        ELSE consumed_at
		    END
		WHERE id = $1 AND consumed_at IS NULL
		RETURNING failed_attempts`, id, maxAttempts).Scan(&attempts)
	if err != nil {
		return 0, wrapDB("record verification attempt", err)
	}
	return attempts, nil
}

func (r *UserRepo) FindSocialIdentity(provider, subject string) (*model.SocialIdentity, error) {
	identity := &model.SocialIdentity{}
	err := r.db.Get(identity, `
		SELECT * FROM social_identities
		WHERE provider = $1 AND subject = $2`, provider, subject)
	if err != nil {
		return nil, wrapDB("load social identity", err)
	}
	return identity, nil
}

func (r *UserRepo) CreateSocialIdentity(identity *model.SocialIdentity) error {
	err := r.db.QueryRow(`
		INSERT INTO social_identities (provider, subject, user_id, email)
		VALUES ($1, $2, $3, $4)
		RETURNING id, created_at, updated_at`,
		identity.Provider, identity.Subject, identity.UserID, identity.Email).
		Scan(&identity.ID, &identity.CreatedAt, &identity.UpdatedAt)
	return wrapDB("create social identity", err)
}
