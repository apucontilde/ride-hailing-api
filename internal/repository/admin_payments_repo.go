package repository

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"ride-hailing-api/internal/model"
)

// AdminPaymentFilter bounds the admin payment obligation list query.
type AdminPaymentFilter struct {
	Status  string
	Kind    string
	RideID  string
	RiderID string
	From    time.Time
	To      time.Time
	Cursor  string
	Limit   int
}

// AdminPaymentPage is one cursor-paginated admin payment page, newest first.
type AdminPaymentPage struct {
	Payments   []model.Payment `json:"payments"`
	NextCursor string          `json:"next_cursor,omitempty"`
}

// AdminWebhookFilter bounds the admin payment webhook event list query.
type AdminWebhookFilter struct {
	Provider string
	Status   string
	From     time.Time
	To       time.Time
	Cursor   string
	Limit    int
}

// AdminWebhookPage is one cursor-paginated admin webhook event page.
type AdminWebhookPage struct {
	Events     []model.PaymentWebhookEvent `json:"events"`
	NextCursor string                      `json:"next_cursor,omitempty"`
}

// AdminReconciliationFilter bounds the admin settlement reconciliation list
// query.
type AdminReconciliationFilter struct {
	Provider string
	BatchID  string
	Outcome  string
	Cursor   string
	Limit    int
}

// AdminReconciliationPage is one cursor-paginated reconciliation record page.
type AdminReconciliationPage struct {
	Records    []model.PaymentReconciliationRecord `json:"records"`
	NextCursor string                              `json:"next_cursor,omitempty"`
}

// Optional admin read surfaces implemented by the payment domain repository.
type AdminPaymentLister interface {
	ListPaymentsForAdmin(ctx context.Context, filter AdminPaymentFilter) (AdminPaymentPage, error)
}

type AdminWebhookLister interface {
	ListPaymentWebhooksForAdmin(ctx context.Context, filter AdminWebhookFilter) (AdminWebhookPage, error)
}

type AdminReconciliationLister interface {
	ListReconciliationForAdmin(ctx context.Context, filter AdminReconciliationFilter) (AdminReconciliationPage, error)
}

var (
	_ AdminPaymentLister        = (*PaymentDomainRepo)(nil)
	_ AdminWebhookLister        = (*PaymentDomainRepo)(nil)
	_ AdminReconciliationLister = (*PaymentDomainRepo)(nil)
)

func (r *PaymentDomainRepo) ListPaymentsForAdmin(ctx context.Context, filter AdminPaymentFilter) (AdminPaymentPage, error) {
	page := AdminPaymentPage{Payments: []model.Payment{}}
	if r == nil || r.db == nil {
		return page, errors.New("list payments for admin: payment domain repository is not configured")
	}
	limit := normalizeAdminLimit(filter.Limit)
	conditions := make([]string, 0, 7)
	args := make([]any, 0, 9)
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if status := strings.TrimSpace(filter.Status); status != "" {
		conditions = append(conditions, "status = "+addArg(status))
	}
	if kind := strings.TrimSpace(filter.Kind); kind != "" {
		conditions = append(conditions, "kind = "+addArg(kind))
	}
	if rideID := strings.TrimSpace(filter.RideID); rideID != "" {
		conditions = append(conditions, "ride_id = "+addArg(rideID)+"::uuid")
	}
	if riderID := strings.TrimSpace(filter.RiderID); riderID != "" {
		conditions = append(conditions, "rider_id = "+addArg(riderID)+"::uuid")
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
			return page, fmt.Errorf("list payments for admin: %w", err)
		}
		conditions = append(conditions, fmt.Sprintf("(created_at, id) < (%s, %s::uuid)", addArg(createdAt), addArg(id)))
	}
	query := `SELECT ` + paymentColumns + ` FROM payments`
	if len(conditions) > 0 {
		query += ` WHERE ` + strings.Join(conditions, " AND ")
	}
	query += fmt.Sprintf(` ORDER BY created_at DESC, id DESC LIMIT $%d`, len(args)+1)
	args = append(args, limit+1)

	payments := []model.Payment{}
	if err := r.db.SelectContext(ctx, &payments, query, args...); err != nil {
		return page, wrapDB("list payments for admin", err)
	}
	if len(payments) > limit {
		payments = payments[:limit]
		last := payments[len(payments)-1]
		page.NextCursor = EncodeAdminCursor(last.CreatedAt, last.ID)
	}
	page.Payments = payments
	return page, nil
}

func (r *PaymentDomainRepo) ListPaymentWebhooksForAdmin(ctx context.Context, filter AdminWebhookFilter) (AdminWebhookPage, error) {
	page := AdminWebhookPage{Events: []model.PaymentWebhookEvent{}}
	if r == nil || r.db == nil {
		return page, errors.New("list payment webhooks for admin: payment domain repository is not configured")
	}
	limit := normalizeAdminLimit(filter.Limit)
	conditions := make([]string, 0, 5)
	args := make([]any, 0, 7)
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if provider := strings.TrimSpace(filter.Provider); provider != "" {
		conditions = append(conditions, "provider = "+addArg(provider))
	}
	if status := strings.TrimSpace(filter.Status); status != "" {
		conditions = append(conditions, "status = "+addArg(status))
	}
	if !filter.From.IsZero() {
		conditions = append(conditions, "received_at >= "+addArg(filter.From.UTC()))
	}
	if !filter.To.IsZero() {
		conditions = append(conditions, "received_at < "+addArg(filter.To.UTC()))
	}
	if strings.TrimSpace(filter.Cursor) != "" {
		createdAt, id, err := DecodeAdminCursor(filter.Cursor)
		if err != nil {
			return page, fmt.Errorf("list payment webhooks for admin: %w", err)
		}
		conditions = append(conditions, fmt.Sprintf("(received_at, id) < (%s, %s::uuid)", addArg(createdAt), addArg(id)))
	}
	query := `SELECT id, provider, provider_event_id, event_type, payload_hash, status, attempts, received_at, processed_at FROM payment_webhook_events`
	if len(conditions) > 0 {
		query += ` WHERE ` + strings.Join(conditions, " AND ")
	}
	query += fmt.Sprintf(` ORDER BY received_at DESC, id DESC LIMIT $%d`, len(args)+1)
	args = append(args, limit+1)

	events := []model.PaymentWebhookEvent{}
	if err := r.db.SelectContext(ctx, &events, query, args...); err != nil {
		return page, wrapDB("list payment webhooks for admin", err)
	}
	if len(events) > limit {
		events = events[:limit]
		last := events[len(events)-1]
		page.NextCursor = EncodeAdminCursor(last.ReceivedAt, last.ID)
	}
	page.Events = events
	return page, nil
}

func (r *PaymentDomainRepo) ListReconciliationForAdmin(ctx context.Context, filter AdminReconciliationFilter) (AdminReconciliationPage, error) {
	page := AdminReconciliationPage{Records: []model.PaymentReconciliationRecord{}}
	if r == nil || r.db == nil {
		return page, errors.New("list reconciliation for admin: payment domain repository is not configured")
	}
	limit := normalizeAdminLimit(filter.Limit)
	conditions := make([]string, 0, 5)
	args := make([]any, 0, 7)
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if provider := strings.TrimSpace(filter.Provider); provider != "" {
		conditions = append(conditions, "provider = "+addArg(provider))
	}
	if batchID := strings.TrimSpace(filter.BatchID); batchID != "" {
		conditions = append(conditions, "batch_id = "+addArg(batchID))
	}
	if outcome := strings.TrimSpace(filter.Outcome); outcome != "" {
		conditions = append(conditions, "outcome = "+addArg(outcome))
	}
	if strings.TrimSpace(filter.Cursor) != "" {
		createdAt, id, err := DecodeAdminCursor(filter.Cursor)
		if err != nil {
			return page, fmt.Errorf("list reconciliation for admin: %w", err)
		}
		conditions = append(conditions, fmt.Sprintf("(created_at, id) < (%s, %s::uuid)", addArg(createdAt), addArg(id)))
	}
	query := `SELECT id, provider, batch_id, line_id, payment_id, attempt_id, amount_cents, currency, expected_amount_cents, outcome, created_at FROM payment_reconciliation_records`
	if len(conditions) > 0 {
		query += ` WHERE ` + strings.Join(conditions, " AND ")
	}
	query += fmt.Sprintf(` ORDER BY created_at DESC, id DESC LIMIT $%d`, len(args)+1)
	args = append(args, limit+1)

	records := []model.PaymentReconciliationRecord{}
	if err := r.db.SelectContext(ctx, &records, query, args...); err != nil {
		return page, wrapDB("list reconciliation for admin", err)
	}
	if len(records) > limit {
		records = records[:limit]
		last := records[len(records)-1]
		page.NextCursor = EncodeAdminCursor(last.CreatedAt, last.ID)
	}
	page.Records = records
	return page, nil
}
