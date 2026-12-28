package repository

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"ride-hailing-api/internal/model"
)

// AdminUserFilter bounds the admin user list query. Exact-match filters are
// AND-combined; Cursor is the opaque next_cursor from the prior page
// (created_at DESC, id DESC keyset).
type AdminUserFilter struct {
	Role   string
	Status string
	Email  string
	Cursor string
	Limit  int
}

// AdminUserPage is one cursor-paginated masked-safe user projection page.
type AdminUserPage struct {
	Users      []model.User `json:"users"`
	NextCursor string       `json:"next_cursor,omitempty"`
}

// AdminUserRepository is the least-privilege admin read/write surface for
// users/accounts. Queries select explicit non-secret columns (never
// password_hash) and writes bump users.version with an optional CAS guard.
type AdminUserRepository interface {
	ListUsersForAdmin(ctx context.Context, filter AdminUserFilter) (AdminUserPage, error)
	FindAdminUserByID(ctx context.Context, id string) (*model.User, error)
	UpdateAdminUserStatus(ctx context.Context, id, status string, expectedVersion *int64) (*model.User, error)
	UpdateAdminUserVerification(ctx context.Context, id string, emailVerified, phoneVerified *bool, expectedVersion *int64) (*model.User, error)
}

var _ AdminUserRepository = (*UserRepo)(nil)

// adminUserColumns intentionally excludes password_hash.
const adminUserColumns = `id, email, phone, role, email_verified, phone_verified, status, created_at, updated_at, version`

func (r *UserRepo) ListUsersForAdmin(ctx context.Context, filter AdminUserFilter) (AdminUserPage, error) {
	page := AdminUserPage{Users: []model.User{}}
	if r == nil || r.db == nil {
		return page, errors.New("list users for admin: user repository is not configured")
	}
	limit := normalizeAdminLimit(filter.Limit)
	conditions := make([]string, 0, 4)
	args := make([]any, 0, 6)
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if role := strings.TrimSpace(filter.Role); role != "" {
		conditions = append(conditions, "role = "+addArg(role))
	}
	if status := strings.TrimSpace(filter.Status); status != "" {
		conditions = append(conditions, "status = "+addArg(status))
	}
	if email := strings.TrimSpace(filter.Email); email != "" {
		conditions = append(conditions, "lower(email) = lower("+addArg(email)+")")
	}
	if strings.TrimSpace(filter.Cursor) != "" {
		createdAt, id, err := DecodeAdminCursor(filter.Cursor)
		if err != nil {
			return page, fmt.Errorf("list users for admin: %w", err)
		}
		conditions = append(conditions, fmt.Sprintf("(created_at, id) < (%s, %s::uuid)", addArg(createdAt), addArg(id)))
	}
	query := `SELECT ` + adminUserColumns + ` FROM users`
	if len(conditions) > 0 {
		query += ` WHERE ` + strings.Join(conditions, " AND ")
	}
	query += fmt.Sprintf(` ORDER BY created_at DESC, id DESC LIMIT $%d`, len(args)+1)
	args = append(args, limit+1)

	users := []model.User{}
	if err := r.db.SelectContext(ctx, &users, query, args...); err != nil {
		return page, wrapDB("list users for admin", err)
	}
	if len(users) > limit {
		users = users[:limit]
		last := users[len(users)-1]
		page.NextCursor = EncodeAdminCursor(last.CreatedAt, last.ID)
	}
	page.Users = users
	return page, nil
}

func (r *UserRepo) FindAdminUserByID(ctx context.Context, id string) (*model.User, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("load user for admin: user repository is not configured")
	}
	u := &model.User{}
	if err := r.db.GetContext(ctx, u, `SELECT `+adminUserColumns+` FROM users WHERE id = $1`, id); err != nil {
		return nil, wrapDB("load user for admin", err)
	}
	return u, nil
}

func (r *UserRepo) UpdateAdminUserStatus(ctx context.Context, id, status string, expectedVersion *int64) (*model.User, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("update user status for admin: user repository is not configured")
	}
	query := `UPDATE users SET status = $2, updated_at = NOW(), version = version + 1 WHERE id = $1`
	args := []any{id, status}
	if expectedVersion != nil {
		args = append(args, *expectedVersion)
		query += fmt.Sprintf(" AND version = $%d", len(args))
	}
	query += ` RETURNING ` + adminUserColumns
	updated := &model.User{}
	if err := r.db.GetContext(ctx, updated, query, args...); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			if expectedVersion != nil {
				if exists, eerr := r.rowExists("users", "id", id); eerr != nil {
					return nil, wrapDB("inspect admin user status update", eerr)
				} else if exists {
					return nil, staleVersionError("update admin user status")
				}
			}
			return nil, wrapDB("update admin user status", sql.ErrNoRows)
		}
		return nil, wrapDB("update admin user status", err)
	}
	return updated, nil
}

func (r *UserRepo) UpdateAdminUserVerification(ctx context.Context, id string, emailVerified, phoneVerified *bool, expectedVersion *int64) (*model.User, error) {
	if r == nil || r.db == nil {
		return nil, errors.New("update user verification for admin: user repository is not configured")
	}
	query := `UPDATE users SET
		email_verified = COALESCE($2, email_verified),
		phone_verified = COALESCE($3, phone_verified),
		updated_at = NOW(), version = version + 1
		WHERE id = $1`
	args := []any{id, emailVerified, phoneVerified}
	if expectedVersion != nil {
		args = append(args, *expectedVersion)
		query += fmt.Sprintf(" AND version = $%d", len(args))
	}
	query += ` RETURNING ` + adminUserColumns
	updated := &model.User{}
	if err := r.db.GetContext(ctx, updated, query, args...); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			if expectedVersion != nil {
				if exists, eerr := r.rowExists("users", "id", id); eerr != nil {
					return nil, wrapDB("inspect admin user verification update", eerr)
				} else if exists {
					return nil, staleVersionError("update admin user verification")
				}
			}
			return nil, wrapDB("update admin user verification", sql.ErrNoRows)
		}
		return nil, wrapDB("update admin user verification", err)
	}
	return updated, nil
}
