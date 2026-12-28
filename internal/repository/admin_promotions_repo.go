package repository

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"ride-hailing-api/internal/model"
)

// AdminPromotionFilter bounds the admin promotion catalog list query.
type AdminPromotionFilter struct {
	RegionID string
	Code     string
	Active   *bool
	Cursor   string
	Limit    int
}

// AdminPromotionPage is one cursor-paginated admin promotion catalog page.
type AdminPromotionPage struct {
	Promotions []model.Promotion `json:"promotions"`
	NextCursor string            `json:"next_cursor,omitempty"`
}

// AdminPromotionRepository is the policy-neutral admin promotion read surface;
// writes continue through service.PromotionService's validated admin hooks.
type AdminPromotionRepository interface {
	ListPromotionsForAdmin(ctx context.Context, filter AdminPromotionFilter) (AdminPromotionPage, error)
	FindPromotionByID(ctx context.Context, id string) (*model.Promotion, error)
}

var _ AdminPromotionRepository = (*PromotionRepo)(nil)

func (r *PromotionRepo) ListPromotionsForAdmin(ctx context.Context, filter AdminPromotionFilter) (AdminPromotionPage, error) {
	page := AdminPromotionPage{Promotions: []model.Promotion{}}
	if r == nil || r.db == nil {
		return page, errors.New("list promotions for admin: promotion repository is not configured")
	}
	limit := normalizeAdminLimit(filter.Limit)
	conditions := make([]string, 0, 5)
	args := make([]any, 0, 7)
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if region := strings.TrimSpace(filter.RegionID); region != "" {
		conditions = append(conditions, "p.region_id = "+addArg(region))
	}
	if code := strings.TrimSpace(filter.Code); code != "" {
		conditions = append(conditions, "upper(p.code) = upper("+addArg(code)+")")
	}
	if filter.Active != nil {
		conditions = append(conditions, "p.is_active = "+addArg(*filter.Active))
	}
	if strings.TrimSpace(filter.Cursor) != "" {
		createdAt, id, err := DecodeAdminCursor(filter.Cursor)
		if err != nil {
			return page, fmt.Errorf("list promotions for admin: %w", err)
		}
		conditions = append(conditions, fmt.Sprintf("(p.created_at, p.id) < (%s, %s::uuid)", addArg(createdAt), addArg(id)))
	}
	query := `SELECT ` + promotionColumns + ` FROM promotions p`
	if len(conditions) > 0 {
		query += ` WHERE ` + strings.Join(conditions, " AND ")
	}
	query += fmt.Sprintf(` ORDER BY p.created_at DESC, p.id DESC LIMIT $%d`, len(args)+1)
	args = append(args, limit+1)

	promotions := []model.Promotion{}
	if err := r.db.SelectContext(ctx, &promotions, query, args...); err != nil {
		return page, wrapDB("list promotions for admin", err)
	}
	if len(promotions) > limit {
		promotions = promotions[:limit]
		last := promotions[len(promotions)-1]
		page.NextCursor = EncodeAdminCursor(last.CreatedAt, last.ID)
	}
	page.Promotions = promotions
	return page, nil
}
