package repository

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"ride-hailing-api/internal/model"
)

// AdminRideFilter bounds the admin ride lookup/list query. All fields are
// optional and AND-combined; Cursor is the opaque next_cursor from the prior
// page (created_at DESC, id DESC keyset).
type AdminRideFilter struct {
	Status   string
	RegionID string
	RiderID  string
	DriverID string
	From     time.Time
	To       time.Time
	Cursor   string
	Limit    int
}

// AdminRidePage is one cursor-paginated admin ride page, newest first.
type AdminRidePage struct {
	Rides      []model.Ride `json:"rides"`
	NextCursor string       `json:"next_cursor,omitempty"`
}

// AdminRideLister is the optional admin read surface implemented by the ride
// repository (Postgres and in-memory test harnesses). Bounded filters and keyset
// cursor pagination keep operator lookups from scanning the whole rides table.
type AdminRideLister interface {
	ListRidesForAdmin(ctx context.Context, filter AdminRideFilter) (AdminRidePage, error)
}

var _ AdminRideLister = (*RideRepo)(nil)

func (r *RideRepo) ListRidesForAdmin(ctx context.Context, filter AdminRideFilter) (AdminRidePage, error) {
	page := AdminRidePage{Rides: []model.Ride{}}
	if r == nil || r.db == nil {
		return page, errors.New("list rides for admin: ride repository is not configured")
	}
	limit := normalizeAdminLimit(filter.Limit)
	conditions := make([]string, 0, 8)
	args := make([]any, 0, 10)
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if status := strings.TrimSpace(filter.Status); status != "" {
		conditions = append(conditions, "status = "+addArg(status))
	}
	if region := strings.TrimSpace(filter.RegionID); region != "" {
		conditions = append(conditions, "fare_region_id = "+addArg(region))
	}
	if rider := strings.TrimSpace(filter.RiderID); rider != "" {
		conditions = append(conditions, "rider_id = "+addArg(rider)+"::uuid")
	}
	if driver := strings.TrimSpace(filter.DriverID); driver != "" {
		conditions = append(conditions, "driver_id = "+addArg(driver)+"::uuid")
	}
	if !filter.From.IsZero() {
		conditions = append(conditions, "created_at >= "+addArg(filter.From.UTC()))
	}
	if !filter.To.IsZero() {
		conditions = append(conditions, "created_at < "+addArg(filter.To.UTC()))
	}
	if strings.TrimSpace(filter.Cursor) != "" {
		createdAt, id, err := DecodeAdminCursor(filter.Cursor)
		if err != nil {
			return page, fmt.Errorf("list rides for admin: %w", err)
		}
		conditions = append(conditions, fmt.Sprintf("(created_at, id) < (%s, %s::uuid)", addArg(createdAt), addArg(id)))
	}
	query := `SELECT ` + rideColumns + ` FROM rides`
	if len(conditions) > 0 {
		query += ` WHERE ` + strings.Join(conditions, " AND ")
	}
	query += fmt.Sprintf(` ORDER BY created_at DESC, id DESC LIMIT $%d`, len(args)+1)
	args = append(args, limit+1)

	rides := []model.Ride{}
	if err := r.db.SelectContext(ctx, &rides, query, args...); err != nil {
		return page, wrapDB("list rides for admin", err)
	}
	if len(rides) > limit {
		rides = rides[:limit]
		last := rides[len(rides)-1]
		page.NextCursor = EncodeAdminCursor(last.CreatedAt, last.ID)
	}
	page.Rides = rides
	return page, nil
}
