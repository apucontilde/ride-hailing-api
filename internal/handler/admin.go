package handler

import (
	"ride-hailing-api/internal/features"
	"ride-hailing-api/internal/repository"
	"ride-hailing-api/internal/service"
)

// AdminHandler exposes the scoped admin/support operations APIs: ride
// lookup/intervention, payment inspection, masked user support, feature-flag
// configuration, promotion catalog management and cancellation catalog
// management. Every route is policy-gated through internal/authz (support is
// read-only by construction; riders/drivers have no admin scopes) and every
// read/mutation is audited through the shared audit hooks.
type AdminHandler struct {
	rideRepo         repository.RideRepository
	rideService      *service.RideService
	userRepo         repository.UserRepository
	paymentDomain    repository.PaymentDomainRepository
	paymentAttempts  repository.PaymentAttemptRepository
	featureFlags     features.Resolver
	adminFeatures    repository.AdminFeatureRepository
	promotionService *service.PromotionService
	promotionRepo    repository.PromotionRepository
	cancellations    *service.CancellationService
	auditor          service.Auditor
}

func NewAdminHandler() *AdminHandler {
	return &AdminHandler{auditor: service.NoopAuditor{}}
}

func (h *AdminHandler) SetAuditor(auditor service.Auditor) {
	if auditor != nil {
		h.auditor = auditor
	}
}

func (h *AdminHandler) SetRideRepository(repo repository.RideRepository) {
	h.rideRepo = repo
}

func (h *AdminHandler) SetRideService(svc *service.RideService) {
	h.rideService = svc
}

func (h *AdminHandler) SetUserRepository(repo repository.UserRepository) {
	h.userRepo = repo
}

func (h *AdminHandler) SetPaymentDomainRepository(repo repository.PaymentDomainRepository) {
	h.paymentDomain = repo
}

func (h *AdminHandler) SetPaymentAttemptRepository(repo repository.PaymentAttemptRepository) {
	h.paymentAttempts = repo
}

func (h *AdminHandler) SetFeatureFlags(resolver features.Resolver) {
	h.featureFlags = resolver
}

func (h *AdminHandler) SetAdminFeatureRepository(repo repository.AdminFeatureRepository) {
	h.adminFeatures = repo
}

func (h *AdminHandler) SetPromotionService(svc *service.PromotionService) {
	h.promotionService = svc
}

func (h *AdminHandler) SetPromotionRepository(repo repository.PromotionRepository) {
	h.promotionRepo = repo
}

func (h *AdminHandler) SetCancellationService(svc *service.CancellationService) {
	h.cancellations = svc
}

func (h *AdminHandler) adminUsers() repository.AdminUserRepository {
	if h.userRepo == nil {
		return nil
	}
	repo, _ := h.userRepo.(repository.AdminUserRepository)
	return repo
}

func (h *AdminHandler) adminPromotions() repository.AdminPromotionRepository {
	if h.promotionRepo == nil {
		return nil
	}
	if repo, ok := h.promotionRepo.(repository.AdminPromotionRepository); ok {
		return repo
	}
	return nil
}
