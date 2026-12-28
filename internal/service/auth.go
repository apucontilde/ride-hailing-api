package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"math/big"
	"strings"
	"sync"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"

	"ride-hailing-api/internal/config"
	"ride-hailing-api/internal/model"
	"ride-hailing-api/internal/repository"
)

type AuthService struct {
	cfg      *config.Config
	userRepo repository.UserRepository

	verificationSender VerificationCodeSender

	socialMu        sync.Mutex
	socialVerifiers map[string]*cachedSocialVerifier
}

// VerificationCodeSender is the delivery seam for a future email/SMS worker.
// Production code must never log or return raw verification codes; the sender
// is the only component that learns the raw code besides the dev/test issuance
// hook. It is intentionally not implemented by an external provider yet.
type VerificationCodeSender interface {
	SendVerificationCode(ctx context.Context, userID, channel, code string) error
}

// VerificationCodeSenderFunc adapts a function to VerificationCodeSender.
type VerificationCodeSenderFunc func(ctx context.Context, userID, channel, code string) error

func (f VerificationCodeSenderFunc) SendVerificationCode(ctx context.Context, userID, channel, code string) error {
	return f(ctx, userID, channel, code)
}

// SocialIdentity and SocialTokenVerifier are aliases for the config seam so
// tests and embedding code can inject a verifier without importing config
// internals. The built-in verifier checks provider JWTs against the
// env-configured issuer/audience/secret (SOCIAL_PROVIDERS).
type SocialIdentity = config.SocialIdentity
type SocialTokenVerifier = config.SocialTokenVerifier

// ErrTokenRevoke marks a repository failure while revoking a token. Every
// other error in this file is a client mistake and is answered 4xx; a failure
// here is a backend outage and must be answered 5xx without echoing the driver
// error back to the caller. api_plans [errors] stage 01 replaces this ad-hoc
// sentinel with the full taxonomy.
var ErrTokenRevoke = errors.New("token revocation failed")

// ErrInvalidCredentials marks a login attempt with wrong credentials (unknown
// email or wrong password, deliberately indistinguishable). The handler maps
// only this sentinel to 401; every other Login error is an internal failure
// (e.g. a database outage) and becomes a 500, so an outage can no longer
// masquerade as "invalid credentials".
var ErrInvalidCredentials = errors.New("invalid credentials")

// ErrInvalidRefreshToken marks a refresh attempt whose token is not usable:
// unknown, expired, or already revoked. Only this sentinel maps to 401; any
// wrapped repository failure (e.g. the fail-closed RevokeRefreshToken) falls
// through to a 500 with the driver error in the log, not the body.
var ErrInvalidRefreshToken = errors.New("invalid or expired refresh token")

// ErrInvalidResetToken marks a reset attempt whose token is not usable:
// unknown, expired, or already consumed. Only this sentinel maps to 400; any
// wrapped repository failure (e.g. the fail-closed RevokePasswordResetToken)
// falls through to a 500 with the driver error in the log, not the body.
var ErrInvalidResetToken = errors.New("invalid or expired reset token")

// Verification-code sentinels. ErrInvalidVerificationCode covers unknown,
// wrong, expired, already-consumed, and replayed codes; only it maps to 400.
// Any repository failure (including a failed consume/update write) falls
// through to a 500.
var (
	ErrInvalidVerificationCode         = errors.New("invalid or expired verification code")
	ErrVerificationIssuanceOff         = errors.New("verification code issuance is disabled")
	ErrVerificationDeliveryUnavailable = errors.New("verification code delivery is not configured")
	ErrInvalidVerificationChannel      = errors.New("invalid verification channel")
)

// Social-login sentinels.
var (
	ErrSocialProviderNotConfigured = errors.New("social provider is not configured")
	ErrInvalidSocialProvider       = errors.New("invalid social provider")
	ErrInvalidSocialToken          = errors.New("invalid social token")
	ErrSocialRoleEscalation        = errors.New("social login is only available for rider accounts")
	ErrSocialEmailNotVerified      = errors.New("social provider email is not verified")
	ErrAccountDisabled             = errors.New("account is disabled")
)

func NewAuthService(cfg *config.Config, userRepo repository.UserRepository) *AuthService {
	if cfg != nil {
		if err := cfg.Auth.Validate(); err != nil {
			// Surface misconfiguration at service construction (startup) without
			// logging secret values; invalid providers still fail closed in
			// verifySocialToken. Load() also logs parse errors for SOCIAL_* env.
			log.Printf("auth: social provider configuration invalid: %v", err)
		}
	}
	return &AuthService{
		cfg:             cfg,
		userRepo:        userRepo,
		socialVerifiers: make(map[string]*cachedSocialVerifier),
	}
}

// SetSocialTokenVerifier installs the social provider-verification seam. It is
// primarily for tests and embedded integrations; production uses the built-in
// env-configured JWT/JWKS verifier when this is nil.
func (s *AuthService) SetSocialTokenVerifier(verifier SocialTokenVerifier) {
	if s.cfg != nil {
		s.cfg.Auth.SocialVerifier = verifier
	}
}

// SetVerificationCodeSender installs the delivery seam for a future email/SMS
// worker. When configured, RequestVerificationCode sends the raw code to it and
// never returns or logs the code.
func (s *AuthService) SetVerificationCodeSender(sender VerificationCodeSender) {
	s.verificationSender = sender
}

type TokenClaims struct {
	UserID string `json:"sub"`
	Role   string `json:"role"`
	jwt.RegisteredClaims
}

type TokenPair struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
}

func (s *AuthService) Register(email, phone, password string) (*model.User, error) {
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return nil, fmt.Errorf("failed to hash password: %w", err)
	}

	user := &model.User{
		Email:        email,
		Phone:        phone,
		PasswordHash: string(hash),
		Role:         "rider",
		Status:       "active",
	}

	if err := s.userRepo.CreateUser(user); err != nil {
		return nil, fmt.Errorf("failed to create user: %w", err)
	}

	rider := &model.Rider{UserID: user.ID, Status: "idle"}
	if err := s.userRepo.CreateRider(rider); err != nil {
		return nil, fmt.Errorf("failed to create rider profile: %w", err)
	}

	return user, nil
}

func (s *AuthService) Login(email, password string) (*TokenPair, *model.User, error) {
	user, err := s.userRepo.FindByEmail(email)
	if err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return nil, nil, ErrInvalidCredentials
		}
		return nil, nil, fmt.Errorf("failed to load user: %w", err)
	}

	if user.Status == "deleted" || user.Status == "suspended" {
		return nil, nil, errors.New("account is disabled")
	}

	if bcrypt.CompareHashAndPassword([]byte(user.PasswordHash), []byte(password)) != nil {
		return nil, nil, ErrInvalidCredentials
	}

	tokens, refreshModel, err := s.generateTokenPair(user.ID, user.Role)
	if err != nil {
		return nil, nil, err
	}

	if err := s.userRepo.CreateRefreshToken(refreshModel); err != nil {
		return nil, nil, fmt.Errorf("failed to store refresh token: %w", err)
	}

	return tokens, user, nil
}

func (s *AuthService) RefreshAccessToken(refreshTokenStr string) (*TokenPair, error) {
	hash := hashToken(refreshTokenStr)
	stored, err := s.userRepo.FindRefreshTokenByHash(hash)
	if err != nil {
		return nil, ErrInvalidRefreshToken
	}

	if time.Now().After(stored.ExpiresAt) {
		return nil, ErrInvalidRefreshToken
	}

	if stored.Revoked {
		return nil, ErrInvalidRefreshToken
	}

	user, err := s.userRepo.FindByID(stored.UserID)
	if err != nil {
		return nil, errors.New("user not found")
	}

	if revokeErr := s.userRepo.RevokeRefreshToken(stored.ID); revokeErr != nil {
		return nil, fmt.Errorf("%w: failed to revoke refresh token: %w", ErrTokenRevoke, revokeErr)
	}

	tokens, refreshModel, err := s.generateTokenPair(user.ID, user.Role)
	if err != nil {
		return nil, err
	}

	if err := s.userRepo.CreateRefreshToken(refreshModel); err != nil {
		return nil, fmt.Errorf("failed to store refresh token: %w", err)
	}

	return tokens, nil
}

func (s *AuthService) Logout(refreshTokenStr string) error {
	hash := hashToken(refreshTokenStr)
	stored, err := s.userRepo.FindRefreshTokenByHash(hash)
	if err != nil {
		return nil
	}

	return s.userRepo.RevokeRefreshToken(stored.ID)
}

func (s *AuthService) ValidateAccessToken(tokenStr string) (*TokenClaims, error) {
	token, err := jwt.ParseWithClaims(tokenStr, &TokenClaims{}, func(token *jwt.Token) (interface{}, error) {
		if _, ok := token.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("unexpected signing method: %v", token.Header["alg"])
		}
		return []byte(s.cfg.JWTSecret), nil
	})
	if err != nil {
		return nil, err
	}

	claims, ok := token.Claims.(*TokenClaims)
	if !ok || !token.Valid {
		return nil, errors.New("invalid token")
	}

	return claims, nil
}

func (s *AuthService) generateTokenPair(userID, role string) (*TokenPair, *model.RefreshToken, error) {
	now := time.Now()

	// `jti` is random rather than a timestamp. The rest of the claims have
	// only second granularity, so a timestamp-derived `jti` made every token
	// minted inside the same clock tick byte-identical: a login immediately
	// followed by a refresh returned the *same* access token, and any
	// `jti`-keyed revocation or replay tracking would treat them as one
	// token. Windows' coarse clock (~0.5-15ms) made that an intermittent test
	// failure; it is a latent identity collision in production too.
	jti, err := generateRandomToken(16)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to generate token id: %w", err)
	}

	accessClaims := &TokenClaims{
		UserID: userID,
		Role:   role,
		RegisteredClaims: jwt.RegisteredClaims{
			ID:        jti,
			ExpiresAt: jwt.NewNumericDate(now.Add(s.cfg.JWTAccessTTL)),
			IssuedAt:  jwt.NewNumericDate(now),
		},
	}

	accessToken, err := jwt.NewWithClaims(jwt.SigningMethodHS256, accessClaims).SignedString([]byte(s.cfg.JWTSecret))
	if err != nil {
		return nil, nil, fmt.Errorf("failed to sign access token: %w", err)
	}

	refreshToken, err := generateRandomToken(32)
	if err != nil {
		return nil, nil, fmt.Errorf("failed to generate refresh token: %w", err)
	}

	refreshModel := &model.RefreshToken{
		UserID:    userID,
		TokenHash: hashToken(refreshToken),
		ExpiresAt: now.Add(s.cfg.JWTRefreshTTL),
	}

	return &TokenPair{
		AccessToken:  accessToken,
		RefreshToken: refreshToken,
	}, refreshModel, nil
}

func generateRandomToken(length int) (string, error) {
	bytes := make([]byte, length)
	if _, err := rand.Read(bytes); err != nil {
		return "", err
	}
	return hex.EncodeToString(bytes), nil
}

func (s *AuthService) ForgotPassword(email string) (string, error) {
	user, err := s.userRepo.FindByEmail(email)
	if err != nil {
		return "", nil
	}

	token, err := generateRandomToken(32)
	if err != nil {
		return "", fmt.Errorf("failed to generate reset token: %w", err)
	}

	if err := s.userRepo.RevokeUserPasswordResetTokens(user.ID); err != nil {
		return "", fmt.Errorf("%w: failed to revoke previous reset tokens: %w", ErrTokenRevoke, err)
	}

	resetModel := &model.PasswordResetToken{
		UserID:    user.ID,
		TokenHash: hashToken(token),
		ExpiresAt: time.Now().Add(15 * time.Minute),
	}

	if err := s.userRepo.CreatePasswordResetToken(resetModel); err != nil {
		return "", fmt.Errorf("failed to store reset token: %w", err)
	}

	return token, nil
}

func (s *AuthService) ResetPassword(tokenStr, newPassword string) error {
	hash := hashToken(tokenStr)
	stored, err := s.userRepo.FindPasswordResetTokenByHash(hash)
	if err != nil {
		return ErrInvalidResetToken
	}

	if time.Now().After(stored.ExpiresAt) {
		return ErrInvalidResetToken
	}

	passwordHash, err := bcrypt.GenerateFromPassword([]byte(newPassword), bcrypt.DefaultCost)
	if err != nil {
		return fmt.Errorf("failed to hash password: %w", err)
	}

	// Fail closed: if the consumed token cannot be revoked it would stay
	// reusable, so abort before the password is changed.
	if revokeErr := s.userRepo.RevokePasswordResetToken(stored.ID); revokeErr != nil {
		return fmt.Errorf("%w: failed to revoke reset token: %w", ErrTokenRevoke, revokeErr)
	}

	user, err := s.userRepo.FindByID(stored.UserID)
	if err != nil {
		return errors.New("user not found")
	}

	user.PasswordHash = string(passwordHash)
	return s.userRepo.UpdateUser(user)
}

// IssueVerificationCode is the explicit dev/test issuance hook: there is no
// email/SMS delivery worker in this repo, so development and tests obtain a
// fresh random code here. It is disabled unless the env-gated
// AUTH_DEV_ISSUE_CODES=true is set (DEBUG_LOGGING is deliberately irrelevant),
// and no HTTP route exposes the raw code. Production responses never include or
// log it. Use RequestVerificationCode with a configured sender for production
// delivery; this hook is never reachable from an HTTP handler.
func (s *AuthService) IssueVerificationCode(userID, channel string) (string, error) {
	if s.cfg == nil || !s.cfg.Auth.DevIssueCodes {
		return "", ErrVerificationIssuanceOff
	}
	_, code, err := s.createVerificationCode(userID, channel)
	if err != nil {
		return "", err
	}
	return code, nil
}

// RequestVerificationCode generates and stores a fresh single-use code and
// delivers it through the configured VerificationCodeSender seam. It never
// returns the raw code. Production without a sender fails closed with
// ErrVerificationDeliveryUnavailable instead of fabricating a delivery.
func (s *AuthService) RequestVerificationCode(ctx context.Context, userID, channel string) error {
	if s.verificationSender == nil {
		return ErrVerificationDeliveryUnavailable
	}
	record, code, err := s.createVerificationCode(userID, channel)
	if err != nil {
		return err
	}
	if err := s.verificationSender.SendVerificationCode(ctx, userID, channel, code); err != nil {
		// The code was never delivered; invalidate it fail-closed so it cannot
		// be replayed if it leaked.
		if consumeErr := s.userRepo.ConsumeVerificationCode(record.ID); consumeErr != nil {
			return fmt.Errorf("failed to send verification code: %w (and failed to revoke undelivered code: %v)", err, consumeErr)
		}
		return fmt.Errorf("failed to send verification code: %w", err)
	}
	return nil
}

func (s *AuthService) createVerificationCode(userID, channel string) (*model.VerificationCode, string, error) {
	if channel != model.VerificationChannelEmail && channel != model.VerificationChannelPhone {
		return nil, "", ErrInvalidVerificationChannel
	}
	if _, err := s.userRepo.FindByID(userID); err != nil {
		return nil, "", err
	}
	code, err := generateVerificationCode()
	if err != nil {
		return nil, "", fmt.Errorf("failed to generate verification code: %w", err)
	}
	ttl := config.DefaultVerificationCodeTTL
	if s.cfg != nil && s.cfg.Auth.VerificationCodeTTL > 0 {
		ttl = s.cfg.Auth.VerificationCodeTTL
	}
	// Only the newest issued code is valid: revoke any earlier unconsumed code
	// for this user/channel so issuing a fresh code cannot leave an old code
	// replayable.
	if err := s.userRepo.InvalidateUserVerificationCodes(userID, channel); err != nil {
		return nil, "", fmt.Errorf("failed to invalidate previous verification codes: %w", err)
	}
	record := &model.VerificationCode{
		UserID:    userID,
		Channel:   channel,
		CodeHash:  hashToken(code),
		ExpiresAt: time.Now().Add(ttl),
	}
	if err := s.userRepo.CreateVerificationCode(record); err != nil {
		return nil, "", fmt.Errorf("failed to store verification code: %w", err)
	}
	return record, code, nil
}

func (s *AuthService) verificationMaxAttempts() int {
	if s.cfg != nil && s.cfg.Auth.VerificationMaxAttempts > 0 {
		return s.cfg.Auth.VerificationMaxAttempts
	}
	return config.DefaultVerificationMaxAttempts
}

func (s *AuthService) VerifyEmail(userID, code string) error {
	return s.verifyCode(userID, model.VerificationChannelEmail, code)
}

func (s *AuthService) VerifyPhone(userID, code string) error {
	return s.verifyCode(userID, model.VerificationChannelPhone, code)
}

func (s *AuthService) verifyCode(userID, channel, code string) error {
	if strings.TrimSpace(code) == "" {
		return ErrInvalidVerificationCode
	}
	user, err := s.userRepo.FindByID(userID)
	if err != nil {
		return err
	}

	stored, err := s.userRepo.FindLatestVerificationCode(userID, channel)
	if err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return ErrInvalidVerificationCode
		}
		return fmt.Errorf("failed to load verification code: %w", err)
	}

	if !time.Now().Before(stored.ExpiresAt) {
		return ErrInvalidVerificationCode
	}
	if subtle.ConstantTimeCompare([]byte(hashToken(code)), []byte(stored.CodeHash)) != 1 {
		// Count the wrong guess atomically; reaching the cap consumes the code
		// so brute-forcing six digits within the TTL fails closed. A repository
		// failure is a 500, never a silent success path.
		if _, attemptErr := s.userRepo.RecordFailedVerificationAttempt(stored.ID, s.verificationMaxAttempts()); attemptErr != nil {
			if errors.Is(attemptErr, repository.ErrNotFound) {
				return ErrInvalidVerificationCode
			}
			return fmt.Errorf("failed to record verification attempt: %w", attemptErr)
		}
		return ErrInvalidVerificationCode
	}

	// Consume before mutating the user: a failed consume (including a lost
	// single-use race) must never mark the user verified. The consume and user
	// update are two writes; fail-closed recovery is that if the user update
	// fails after consume, the code is already spent and the user stays
	// unverified, so a fresh code must be requested (never a second success).
	if err := s.userRepo.ConsumeVerificationCode(stored.ID); err != nil {
		if errors.Is(err, repository.ErrNotFound) {
			return ErrInvalidVerificationCode
		}
		return fmt.Errorf("failed to consume verification code: %w", err)
	}

	switch channel {
	case model.VerificationChannelEmail:
		user.EmailVerified = true
	case model.VerificationChannelPhone:
		user.PhoneVerified = true
	default:
		return ErrInvalidVerificationChannel
	}
	if err := s.userRepo.UpdateUser(user); err != nil {
		return fmt.Errorf("failed to update user verification: %w", err)
	}
	return nil
}

// SocialLogin verifies a provider token through the configured verifier, finds
// or creates the rider account linked to the provider subject/email, and
// returns the same token pair shape as Login. Non-rider accounts are rejected
// rather than promoted or silently merged, and an existing rider is only linked
// by email when the provider asserts EmailVerified.
func (s *AuthService) SocialLogin(provider, token string) (*TokenPair, *model.User, error) {
	provider = strings.ToLower(strings.TrimSpace(provider))
	if provider == "" {
		return nil, nil, ErrInvalidSocialProvider
	}
	if strings.TrimSpace(token) == "" {
		return nil, nil, ErrInvalidSocialToken
	}

	identity, err := s.verifySocialToken(provider, token)
	if err != nil {
		return nil, nil, err
	}
	if identity == nil || strings.TrimSpace(identity.Subject) == "" {
		return nil, nil, ErrInvalidSocialToken
	}
	if identity.Provider != "" && strings.ToLower(strings.TrimSpace(identity.Provider)) != provider {
		return nil, nil, ErrInvalidSocialToken
	}

	subject := strings.TrimSpace(identity.Subject)
	email := strings.ToLower(strings.TrimSpace(identity.Email))

	user, err := s.resolveSocialUser(provider, subject, identity, email)
	if err != nil {
		return nil, nil, err
	}

	if user.Role != "rider" {
		return nil, nil, ErrSocialRoleEscalation
	}
	if user.Status == "deleted" || user.Status == "suspended" {
		return nil, nil, ErrAccountDisabled
	}

	tokens, refreshModel, err := s.generateTokenPair(user.ID, user.Role)
	if err != nil {
		return nil, nil, err
	}
	if err := s.userRepo.CreateRefreshToken(refreshModel); err != nil {
		return nil, nil, fmt.Errorf("failed to store refresh token: %w", err)
	}
	return tokens, user, nil
}

func (s *AuthService) resolveSocialUser(provider, subject string, identity *SocialIdentity, email string) (*model.User, error) {
	if linked, findErr := s.userRepo.FindSocialIdentity(provider, subject); findErr == nil {
		user, err := s.userRepo.FindByID(linked.UserID)
		if err != nil {
			return nil, fmt.Errorf("failed to load user: %w", err)
		}
		return user, nil
	} else if !errors.Is(findErr, repository.ErrNotFound) {
		return nil, fmt.Errorf("failed to load social identity: %w", findErr)
	}

	if email != "" {
		existing, findErr := s.userRepo.FindByEmail(email)
		switch {
		case findErr == nil:
			if existing.Role != "rider" {
				return nil, ErrSocialRoleEscalation
			}
			if !identity.EmailVerified {
				// Never attach an unverified provider email claim to another
				// rider's account; the real owner must verify that email.
				return nil, ErrSocialEmailNotVerified
			}
			if existing.Status == "deleted" || existing.Status == "suspended" {
				return nil, ErrAccountDisabled
			}
			if linkErr := s.linkSocialIdentity(provider, subject, existing.ID, email); linkErr != nil {
				return nil, linkErr
			}
			return existing, nil
		case errors.Is(findErr, repository.ErrNotFound):
		default:
			return nil, fmt.Errorf("failed to load user by email: %w", findErr)
		}
	}

	return s.createSocialRider(provider, subject, identity, email)
}

func (s *AuthService) createSocialRider(provider, subject string, identity *SocialIdentity, email string) (*model.User, error) {
	if email == "" {
		email = syntheticSocialEmail(provider, subject)
	}
	phone := strings.TrimSpace(identity.Phone)
	if phone == "" {
		phone = syntheticSocialPhone(provider, subject)
	}

	randomPassword, err := generateRandomToken(32)
	if err != nil {
		return nil, fmt.Errorf("failed to generate social password: %w", err)
	}
	passwordHash, err := bcrypt.GenerateFromPassword([]byte(randomPassword), bcrypt.DefaultCost)
	if err != nil {
		return nil, fmt.Errorf("failed to hash password: %w", err)
	}

	user := &model.User{
		Email:         email,
		Phone:         phone,
		PasswordHash:  string(passwordHash),
		Role:          "rider",
		Status:        "active",
		EmailVerified: identity.EmailVerified && email != "",
		PhoneVerified: identity.PhoneVerified && phone != "",
	}
	if err := s.userRepo.CreateUser(user); err != nil {
		if errors.Is(err, repository.ErrConflict) {
			resolved, ok, resolveErr := s.resolveSocialCreateConflict(provider, subject, identity, email)
			if resolveErr != nil {
				return nil, resolveErr
			}
			if ok {
				return resolved, nil
			}
		}
		return nil, fmt.Errorf("failed to create user: %w", err)
	}
	if err := s.userRepo.CreateRider(&model.Rider{UserID: user.ID, Status: "idle"}); err != nil {
		return nil, fmt.Errorf("failed to create rider profile: %w", err)
	}
	if err := s.linkSocialIdentity(provider, subject, user.ID, email); err != nil {
		// A concurrent request may have linked the same provider subject to an
		// account between our CreateUser and CreateSocialIdentity; resolve to
		// that account instead of creating/using a duplicate identity.
		if errors.Is(err, ErrInvalidSocialToken) {
			if linked, findErr := s.userRepo.FindSocialIdentity(provider, subject); findErr == nil {
				if linkedUser, userErr := s.userRepo.FindByID(linked.UserID); userErr == nil {
					return linkedUser, nil
				}
			}
		}
		return nil, err
	}
	return user, nil
}

// resolveSocialCreateConflict handles a unique-constraint race on CreateUser:
// concurrent logins for the same provider subject (or the same verified email)
// converge on the existing rider and link the social identity rather than
// creating duplicate accounts. An unverified email still never links.
func (s *AuthService) resolveSocialCreateConflict(provider, subject string, identity *SocialIdentity, email string) (*model.User, bool, error) {
	if email != "" {
		existing, findErr := s.userRepo.FindByEmail(email)
		switch {
		case findErr == nil:
			if existing.Role != "rider" {
				return nil, false, ErrSocialRoleEscalation
			}
			if !identity.EmailVerified {
				return nil, false, ErrSocialEmailNotVerified
			}
			if existing.Status == "deleted" || existing.Status == "suspended" {
				return nil, false, ErrAccountDisabled
			}
			if linkErr := s.linkSocialIdentity(provider, subject, existing.ID, email); linkErr != nil {
				return nil, false, linkErr
			}
			return existing, true, nil
		case errors.Is(findErr, repository.ErrNotFound):
		default:
			return nil, false, fmt.Errorf("failed to load user by email: %w", findErr)
		}
	}
	if linked, findErr := s.userRepo.FindSocialIdentity(provider, subject); findErr == nil {
		user, err := s.userRepo.FindByID(linked.UserID)
		if err != nil {
			return nil, false, fmt.Errorf("failed to load user: %w", err)
		}
		return user, true, nil
	} else if !errors.Is(findErr, repository.ErrNotFound) {
		return nil, false, fmt.Errorf("failed to load social identity: %w", findErr)
	}
	return nil, false, nil
}

func (s *AuthService) linkSocialIdentity(provider, subject, userID, email string) error {
	identity := &model.SocialIdentity{
		Provider: provider,
		Subject:  subject,
		UserID:   userID,
		Email:    email,
	}
	if err := s.userRepo.CreateSocialIdentity(identity); err != nil {
		if errors.Is(err, repository.ErrConflict) {
			existing, findErr := s.userRepo.FindSocialIdentity(provider, subject)
			if findErr == nil {
				if existing.UserID == userID {
					return nil
				}
				// The provider subject is already bound to a different account;
				// never silently merge two local accounts.
				return ErrInvalidSocialToken
			}
		}
		return fmt.Errorf("failed to link social identity: %w", err)
	}
	return nil
}

func generateVerificationCode() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", n.Int64()), nil
}

func syntheticSocialEmail(provider, subject string) string {
	sum := sha256.Sum256([]byte(provider + ":" + subject))
	return "social-" + hex.EncodeToString(sum[:8]) + "@social.invalid"
}

func syntheticSocialPhone(provider, subject string) string {
	sum := sha256.Sum256([]byte(provider + ":" + subject))
	return "social-" + hex.EncodeToString(sum[:8])
}

// HashVerificationCode exposes the storage hash for tests and dev tooling; the
// raw code itself is never stored.
func HashVerificationCode(code string) string {
	return hashToken(code)
}

func hashToken(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}
