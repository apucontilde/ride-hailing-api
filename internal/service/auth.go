package service

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"math/big"
	"strings"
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
	ErrInvalidVerificationCode    = errors.New("invalid or expired verification code")
	ErrVerificationIssuanceOff    = errors.New("verification code issuance is disabled")
	ErrInvalidVerificationChannel = errors.New("invalid verification channel")
)

// Social-login sentinels.
var (
	ErrSocialProviderNotConfigured = errors.New("social provider is not configured")
	ErrInvalidSocialProvider       = errors.New("invalid social provider")
	ErrInvalidSocialToken          = errors.New("invalid social token")
	ErrSocialRoleEscalation        = errors.New("social login is only available for rider accounts")
	ErrAccountDisabled             = errors.New("account is disabled")
)

func NewAuthService(cfg *config.Config, userRepo repository.UserRepository) *AuthService {
	return &AuthService{cfg: cfg, userRepo: userRepo}
}

// SetSocialTokenVerifier installs the social provider-verification seam. It is
// primarily for tests and embedded integrations; production uses the built-in
// env-configured JWT verifier when this is nil.
func (s *AuthService) SetSocialTokenVerifier(verifier SocialTokenVerifier) {
	if s.cfg != nil {
		s.cfg.Auth.SocialVerifier = verifier
	}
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
// fresh random code here. It is disabled unless DEBUG_LOGGING=true or the
// env-gated AUTH_DEV_ISSUE_CODES=true is set, and no HTTP route exposes the
// raw code. Production responses never include or log it.
func (s *AuthService) IssueVerificationCode(userID, channel string) (string, error) {
	if s.cfg == nil || (!s.cfg.DebugLogging && !s.cfg.Auth.DevIssueCodes) {
		return "", ErrVerificationIssuanceOff
	}
	if channel != model.VerificationChannelEmail && channel != model.VerificationChannelPhone {
		return "", ErrInvalidVerificationChannel
	}
	if _, err := s.userRepo.FindByID(userID); err != nil {
		return "", err
	}
	code, err := generateVerificationCode()
	if err != nil {
		return "", fmt.Errorf("failed to generate verification code: %w", err)
	}
	ttl := s.cfg.Auth.VerificationCodeTTL
	if ttl <= 0 {
		ttl = 10 * time.Minute
	}
	record := &model.VerificationCode{
		UserID:    userID,
		Channel:   channel,
		CodeHash:  hashToken(code),
		ExpiresAt: time.Now().Add(ttl),
	}
	if err := s.userRepo.CreateVerificationCode(record); err != nil {
		return "", fmt.Errorf("failed to store verification code: %w", err)
	}
	return code, nil
}

func (s *AuthService) VerifyEmail(userID, code string) error {
	return s.verifyCode(userID, model.VerificationChannelEmail, code)
}

func (s *AuthService) VerifyPhone(userID, code string) error {
	return s.verifyCode(userID, model.VerificationChannelPhone, code)
}

func (s *AuthService) verifyCode(userID, channel, code string) error {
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
		return ErrInvalidVerificationCode
	}

	// Consume before mutating the user: a failed consume (including a lost
	// single-use race) must never mark the user verified.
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

// SocialLogin verifies a provider token through the configured seam, finds or
// creates the rider account linked to the provider subject/email, and returns
// the same token pair shape as Login. Non-rider accounts are rejected rather
// than promoted or silently merged.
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

	email := strings.ToLower(strings.TrimSpace(identity.Email))
	var user *model.User

	if linked, findErr := s.userRepo.FindSocialIdentity(provider, identity.Subject); findErr == nil {
		user, err = s.userRepo.FindByID(linked.UserID)
		if err != nil {
			return nil, nil, fmt.Errorf("failed to load user: %w", err)
		}
	} else if !errors.Is(findErr, repository.ErrNotFound) {
		return nil, nil, fmt.Errorf("failed to load social identity: %w", findErr)
	}

	if user == nil && email != "" {
		existing, findErr := s.userRepo.FindByEmail(email)
		switch {
		case findErr == nil:
			if existing.Role != "rider" {
				return nil, nil, ErrSocialRoleEscalation
			}
			if linkErr := s.linkSocialIdentity(provider, identity.Subject, existing.ID, email); linkErr != nil {
				return nil, nil, linkErr
			}
			user = existing
		case errors.Is(findErr, repository.ErrNotFound):
		default:
			return nil, nil, fmt.Errorf("failed to load user by email: %w", findErr)
		}
	}

	if user == nil {
		user, err = s.createSocialRider(provider, identity, email)
		if err != nil {
			return nil, nil, err
		}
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

func (s *AuthService) createSocialRider(provider string, identity *SocialIdentity, email string) (*model.User, error) {
	if email == "" {
		email = syntheticSocialEmail(provider, identity.Subject)
	}
	phone := strings.TrimSpace(identity.Phone)
	if phone == "" {
		phone = syntheticSocialPhone(provider, identity.Subject)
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
		return nil, fmt.Errorf("failed to create user: %w", err)
	}
	if err := s.userRepo.CreateRider(&model.Rider{UserID: user.ID, Status: "idle"}); err != nil {
		return nil, fmt.Errorf("failed to create rider profile: %w", err)
	}
	if err := s.linkSocialIdentity(provider, identity.Subject, user.ID, email); err != nil {
		return nil, err
	}
	return user, nil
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
			if findErr == nil && existing.UserID == userID {
				return nil
			}
		}
		return fmt.Errorf("failed to link social identity: %w", err)
	}
	return nil
}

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
	if !ok || strings.TrimSpace(providerCfg.Issuer) == "" || strings.TrimSpace(providerCfg.Secret) == "" {
		return nil, ErrSocialProviderNotConfigured
	}
	return verifySocialJWT(provider, token, providerCfg)
}

type socialJWTClaims struct {
	jwt.RegisteredClaims
	Email         string `json:"email"`
	EmailVerified bool   `json:"email_verified"`
	Phone         string `json:"phone"`
	PhoneVerified bool   `json:"phone_verified"`
}

func verifySocialJWT(provider, token string, providerCfg config.SocialProviderConfig) (*SocialIdentity, error) {
	claims := &socialJWTClaims{}
	options := []jwt.ParserOption{
		jwt.WithValidMethods([]string{
			jwt.SigningMethodHS256.Alg(),
			jwt.SigningMethodHS384.Alg(),
			jwt.SigningMethodHS512.Alg(),
		}),
		jwt.WithIssuer(providerCfg.Issuer),
		jwt.WithExpirationRequired(),
	}
	if strings.TrimSpace(providerCfg.Audience) != "" {
		options = append(options, jwt.WithAudience(providerCfg.Audience))
	}

	parsed, err := jwt.ParseWithClaims(token, claims, func(t *jwt.Token) (interface{}, error) {
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("unexpected signing method: %v", t.Header["alg"])
		}
		return []byte(providerCfg.Secret), nil
	}, options...)
	if err != nil || !parsed.Valid || strings.TrimSpace(claims.Subject) == "" {
		return nil, ErrInvalidSocialToken
	}
	return &SocialIdentity{
		Provider:      provider,
		Subject:       claims.Subject,
		Email:         claims.Email,
		EmailVerified: claims.EmailVerified,
		Phone:         claims.Phone,
		PhoneVerified: claims.PhoneVerified,
	}, nil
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
