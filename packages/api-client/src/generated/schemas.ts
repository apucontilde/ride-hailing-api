// GENERATED FILE — DO NOT EDIT.
// Source: docs/swagger.json (sha256 cf37be7968d0e1e3…).
// Regenerate with: npm run api:generate. Verified by: npm run api:check.

import { z } from 'zod';


export const FeaturesFeatureStateSchema = z.object({
  "enabled": z.boolean().optional(),
  "region_enabled": z.boolean().optional(),
  "region_id": z.string().optional(),
  "regions": z.record(z.string(), z.boolean()).optional(),
}).catchall(z.unknown());


export const HandlerPromotionViewSchema = z.object({
  "active": z.boolean().optional(),
  "code": z.string().optional(),
  "currency": z.string().optional(),
  "description": z.string().optional(),
  "discount_bps": z.number().int().optional(),
  "discount_cents": z.number().int().optional(),
  "discount_type": z.enum(["fixed_cents", "percentage_bps"]).optional(),
  "effective_from": z.string().optional(),
  "effective_to": z.string().nullable().optional(),
  "eligible_vehicle_types": z.array(z.string()).optional(),
  "id": z.string().optional(),
  "max_discount_cents": z.number().int().optional(),
  "max_redemptions": z.number().int().optional(),
  "min_fare_cents": z.number().int().optional(),
  "name": z.string().optional(),
  "new_riders_only": z.boolean().optional(),
  "per_rider_limit": z.number().int().optional(),
  "region_id": z.string().optional(),
  "slug": z.string().optional(),
}).catchall(z.unknown());


export const HandlerPromotionRedemptionViewSchema = z.object({
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "discount_cents": z.number().int().optional(),
  "id": z.string().optional(),
  "promotion_id": z.string().optional(),
  "ride_id": z.string().nullable().optional(),
  "status": z.string().optional(),
}).catchall(z.unknown());


export const HandlerApplyPromotionResponseSchema = z.object({
  "base_fare_cents": z.number().int(),
  "currency": z.string(),
  "discount_cents": z.number().int(),
  "final_fare_cents": z.number().int(),
  "message": z.string(),
  "promotion": HandlerPromotionViewSchema,
  "redeemed": z.boolean(),
  "redemption": HandlerPromotionRedemptionViewSchema.nullable().optional(),
}).catchall(z.unknown());


export const HandlerAuditLogEntrySchema = z.object({
  "action": z.string(),
  "actor_id": z.string().nullable(),
  "actor_role": z.string(),
  "actor_scope": z.string(),
  "created_at": z.string(),
  "id": z.string(),
  "metadata": z.record(z.string(), z.unknown()),
  "outcome": z.enum(["success", "denied", "failure", "system"]),
  "request_id": z.string(),
  "resource_id": z.string(),
  "resource_type": z.string(),
}).catchall(z.unknown());


export const HandlerAuditLogListResponseSchema = z.object({
  "entries": z.array(HandlerAuditLogEntrySchema),
  "next_cursor": z.string().optional(),
}).catchall(z.unknown());


export const ModelDeviceTokenSchema = z.object({
  "created_at": z.string().optional(),
  "id": z.string().optional(),
  "is_active": z.boolean().optional(),
  "platform": z.string().optional(),
  "token": z.string().optional(),
  "updated_at": z.string().optional(),
  "user_id": z.string().optional(),
}).catchall(z.unknown());


export const HandlerDeviceResponseSchema = z.object({
  "device": ModelDeviceTokenSchema.optional(),
  "message": z.string().optional(),
}).catchall(z.unknown());


export const HandlerDriverLocationResponseSchema = z.object({
  "driver_id": z.string().optional(),
  "heading": z.number().optional(),
  "lat": z.number().optional(),
  "lng": z.number().optional(),
  "speed": z.number().optional(),
  "status": z.string().optional(),
  "updated_at": z.string().optional(),
}).catchall(z.unknown());


export const ModelDriverSchema = z.object({
  "created_at": z.string().optional(),
  "first_name": z.string().optional(),
  "last_name": z.string().optional(),
  "onboarding_status": z.string().optional(),
  "photo_url": z.string().optional(),
  "rating_summary": z.string().optional(),
  "status": z.string().optional(),
  "updated_at": z.string().optional(),
  "user_id": z.string().optional(),
  "version": z.number().int().optional(),
}).catchall(z.unknown());


export const HandlerDriverResponseSchema = z.object({
  "driver": ModelDriverSchema.optional(),
}).catchall(z.unknown());


export const HandlerDriverRiderInfoResponseSchema = z.object({
  "rider": z.object({
  "name": z.string().optional(),
  "rating": z.number().optional(),
}).catchall(z.unknown()).optional(),
}).catchall(z.unknown());


export const HandlerErrorDetailSchema = z.object({
  "code": z.string(),
  "message": z.string(),
}).catchall(z.unknown());


export const HandlerErrorResponseSchema = z.object({
  "error": HandlerErrorDetailSchema,
}).catchall(z.unknown());


export const HandlerEstimateLegSchema = z.object({
  "distance_fare": z.number().optional(),
  "distance_m": z.number().int().optional(),
  "duration_s": z.number().int().optional(),
  "time_fare": z.number().optional(),
}).catchall(z.unknown());


export const HandlerEstimateSchema = z.object({
  "base_fare": z.number().optional(),
  "currency": z.string().optional(),
  "demand_multiplier": z.number().optional(),
  "distance_fare": z.number().optional(),
  "distance_rate": z.number().optional(),
  "grade_uplift_pct": z.number().optional(),
  "is_estimate": z.boolean().optional(),
  "legs": z.array(HandlerEstimateLegSchema).optional(),
  "region_id": z.string().optional(),
  "supply_multiplier": z.number().optional(),
  "surge_multiplier": z.number().optional(),
  "time_fare": z.number().optional(),
  "time_rate": z.number().optional(),
  "total": z.number().optional(),
  "vehicle_type": z.string().optional(),
}).catchall(z.unknown());


export const HandlerEstimatesETAResponseSchema = z.object({
  "distance_meters": z.number().int().optional(),
  "eta_seconds": z.number().int().optional(),
  "is_estimate": z.boolean().optional(),
}).catchall(z.unknown());


export const HandlerEstimatesPriceResponseSchema = z.object({
  "estimates": z.array(HandlerEstimateSchema).optional(),
}).catchall(z.unknown());


export const ModelFavoriteSchema = z.object({
  "address": z.string(),
  "created_at": z.string(),
  "id": z.string(),
  "lat": z.number(),
  "lng": z.number(),
  "name": z.string(),
  "place_id": z.string().nullable(),
  "provider": z.string(),
  "updated_at": z.string(),
}).catchall(z.unknown());


export const HandlerFavoriteListResponseSchema = z.object({
  "favorites": z.array(ModelFavoriteSchema),
}).catchall(z.unknown());


export const HandlerFavoriteResponseSchema = z.object({
  "favorite": ModelFavoriteSchema,
  "message": z.string(),
}).catchall(z.unknown());


export const ModelFeedbackSchema = z.object({
  "created_at": z.string().optional(),
  "id": z.string().optional(),
  "message": z.string().optional(),
  "ride_id": z.string().optional(),
  "type": z.string().optional(),
  "user_id": z.string().optional(),
}).catchall(z.unknown());


export const HandlerFeedbackResponseSchema = z.object({
  "feedback": ModelFeedbackSchema.optional(),
  "message": z.string().optional(),
}).catchall(z.unknown());


export const HandlerGeocodeResponseSchema = z.object({
  "place": z.unknown().optional(),
}).catchall(z.unknown());


export const HandlerHealthResponseSchema = z.object({
  "status": z.string().optional(),
}).catchall(z.unknown());


export const HandlerHeatmapResponseSchema = z.object({
  "tiles": z.string().optional(),
}).catchall(z.unknown());


export const HandlerUserSummarySchema = z.object({
  "email": z.string().optional(),
  "id": z.string().optional(),
  "phone": z.string().optional(),
  "role": z.string().optional(),
  "status": z.string().optional(),
}).catchall(z.unknown());


export const HandlerLoginResponseSchema = z.object({
  "access_token": z.string().optional(),
  "refresh_token": z.string().optional(),
  "user": HandlerUserSummarySchema.optional(),
}).catchall(z.unknown());


export const HandlerMessageResponseSchema = z.object({
  "message": z.string(),
}).catchall(z.unknown());


export const HandlerPolylinePointSchema = z.object({
  "lat": z.number().optional(),
  "lng": z.number().optional(),
}).catchall(z.unknown());


export const HandlerNavigationRouteResponseSchema = z.object({
  "elevation_aware": z.boolean().optional(),
  "is_estimate": z.boolean().optional(),
  "polyline": z.array(HandlerPolylinePointSchema).optional(),
  "total_ascent_m": z.number().optional(),
  "total_descent_m": z.number().optional(),
  "total_distance_m": z.number().optional(),
  "total_duration_s": z.number().optional(),
}).catchall(z.unknown());


export const HandlerNearbyDriversResponseSchema = z.object({
  "drivers": z.unknown().optional(),
}).catchall(z.unknown());


export const HandlerPaymentMethodSnapshotViewSchema = z.object({
  "brand": z.string().optional(),
  "last4": z.string().optional(),
  "method_type": z.string().optional(),
}).catchall(z.unknown());


export const HandlerPaymentAttemptPublicViewSchema = z.object({
  "amount_cents": z.number().int().optional(),
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "failure_code": z.string().optional(),
  "finished_at": z.string().nullable().optional(),
  "id": z.string().optional(),
  "method": HandlerPaymentMethodSnapshotViewSchema.nullable().optional(),
  "started_at": z.string().optional(),
  "status": z.string().optional(),
}).catchall(z.unknown());


export const ModelRideSchema = z.object({
  "accepted_at": z.string().nullable().optional(),
  "actual_distance_m": z.number().nullable().optional(),
  "actual_duration_s": z.number().int().nullable().optional(),
  "base_fare": z.number().optional(),
  "cancellation_fee": z.number().optional(),
  "cancelled_at": z.string().nullable().optional(),
  "completed_at": z.string().nullable().optional(),
  "created_at": z.string().optional(),
  "distance_fare": z.number().optional(),
  "driver_arrived_at": z.string().nullable().optional(),
  "driver_id": z.string().nullable().optional(),
  "dropoff_address": z.string().optional(),
  "dropoff_lat": z.number().optional(),
  "dropoff_lng": z.number().optional(),
  "fare_currency": z.string().nullable().optional(),
  "fare_rate_id": z.string().nullable().optional(),
  "fare_region_id": z.string().nullable().optional(),
  "grade_ascent_m": z.number().nullable().optional(),
  "grade_uplift_pct": z.number().nullable().optional(),
  "id": z.string().optional(),
  "payment_failed_at": z.string().nullable().optional(),
  "payment_failure_reason": z.string().optional(),
  "payment_method_id": z.string().nullable().optional(),
  "payment_paid_at": z.string().nullable().optional(),
  "payment_status": z.enum(["pending", "paid", "failed"]).optional(),
  "pickup_address": z.string().optional(),
  "pickup_lat": z.number().optional(),
  "pickup_lng": z.number().optional(),
  "requested_at": z.string().nullable().optional(),
  "rider_id": z.string().optional(),
  "started_at": z.string().nullable().optional(),
  "status": z.string().optional(),
  "surge_multiplier": z.number().optional(),
  "time_fare": z.number().optional(),
  "total_fare": z.number().optional(),
  "updated_at": z.string().optional(),
  "vehicle_type": z.string().optional(),
  "version": z.number().int().optional(),
}).catchall(z.unknown());


export const HandlerPaymentAttemptResponseSchema = z.object({
  "ride": ModelRideSchema,
}).catchall(z.unknown());


export const HandlerPaymentDisputePublicViewSchema = z.object({
  "amount_cents": z.number().int().optional(),
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "id": z.string().optional(),
  "kind": z.string().optional(),
  "reason": z.string().optional(),
  "resolved_at": z.string().nullable().optional(),
  "status": z.string().optional(),
  "updated_at": z.string().optional(),
}).catchall(z.unknown());


export const HandlerPaymentLedgerPublicViewSchema = z.object({
  "amount_cents": z.number().int().optional(),
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "entry_type": z.string().optional(),
  "id": z.string().optional(),
}).catchall(z.unknown());


export const HandlerPaymentPublicViewSchema = z.object({
  "amount_cents": z.number().int().optional(),
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "failed_at": z.string().nullable().optional(),
  "failure_reason": z.string().optional(),
  "id": z.string().optional(),
  "kind": z.string().optional(),
  "method": HandlerPaymentMethodSnapshotViewSchema.nullable().optional(),
  "paid_at": z.string().nullable().optional(),
  "ride_id": z.string().optional(),
  "status": z.string().optional(),
  "updated_at": z.string().optional(),
}).catchall(z.unknown());


export const HandlerPaymentRefundPublicViewSchema = z.object({
  "amount_cents": z.number().int().optional(),
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "id": z.string().optional(),
  "reason": z.string().optional(),
  "status": z.string().optional(),
  "updated_at": z.string().optional(),
}).catchall(z.unknown());


export const ModelPaymentTotalsSchema = z.object({
  "adjustment_cents": z.number().int().optional(),
  "amount_cents": z.number().int().optional(),
  "captured_cents": z.number().int().optional(),
  "chargeback_cents": z.number().int().optional(),
  "currency": z.string().optional(),
  "fee_cents": z.number().int().optional(),
  "net_cents": z.number().int().optional(),
  "payment_id": z.string().optional(),
  "refunded_cents": z.number().int().optional(),
  "tip_cents": z.number().int().optional(),
}).catchall(z.unknown());


export const HandlerPaymentDetailResponseSchema = z.object({
  "attempts": z.array(HandlerPaymentAttemptPublicViewSchema).optional(),
  "disputes": z.array(HandlerPaymentDisputePublicViewSchema).optional(),
  "ledger": z.array(HandlerPaymentLedgerPublicViewSchema).optional(),
  "payment": HandlerPaymentPublicViewSchema.optional(),
  "refunds": z.array(HandlerPaymentRefundPublicViewSchema).optional(),
  "totals": ModelPaymentTotalsSchema.optional(),
}).catchall(z.unknown());


export const HandlerPaymentDisputeRequestSchema = z.object({
  "amount_cents": z.number().int(),
  "idempotency_key": z.string().optional(),
  "kind": z.string(),
  "provider_dispute_id": z.string().optional(),
  "provider_event_id": z.string().optional(),
  "reason": z.string().optional(),
}).catchall(z.unknown());


export const ModelPaymentDisputeSchema = z.object({
  "amount_cents": z.number().int().optional(),
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "id": z.string().optional(),
  "kind": z.string().optional(),
  "payment_id": z.string().optional(),
  "reason": z.string().optional(),
  "resolved_at": z.string().nullable().optional(),
  "status": z.string().optional(),
  "updated_at": z.string().optional(),
}).catchall(z.unknown());


export const HandlerPaymentDisputeResponseSchema = z.object({
  "dispute": ModelPaymentDisputeSchema.optional(),
}).catchall(z.unknown());


export const ModelPaymentMethodSchema = z.object({
  "brand": z.string(),
  "created_at": z.string(),
  "exp_month": z.number().int().nullable(),
  "exp_year": z.number().int().nullable(),
  "id": z.string(),
  "last4": z.string(),
  "method_type": z.string(),
}).catchall(z.unknown());


export const HandlerPaymentMethodListResponseSchema = z.object({
  "payment_methods": z.array(ModelPaymentMethodSchema),
}).catchall(z.unknown());


export const HandlerPaymentMethodResponseSchema = z.object({
  "message": z.string(),
  "payment_method": ModelPaymentMethodSchema,
}).catchall(z.unknown());


export const ModelPaymentOpsReportSchema = z.object({
  "failed_payments": z.number().int().optional(),
  "failed_webhooks": z.number().int().optional(),
  "mismatched_settlements": z.number().int().optional(),
  "open_disputes": z.number().int().optional(),
  "pending_payments": z.number().int().optional(),
  "received_webhooks": z.number().int().optional(),
  "unmatched_settlements": z.number().int().optional(),
  "unresolved_processing_attempts": z.number().int().optional(),
}).catchall(z.unknown());


export const HandlerPaymentOpsReportResponseSchema = z.object({
  "report": ModelPaymentOpsReportSchema.optional(),
}).catchall(z.unknown());


export const HandlerPaymentReconcileLineRequestSchema = z.object({
  "amount_cents": z.number().int(),
  "currency": z.string(),
  "line_id": z.string(),
  "provider_charge_id": z.string(),
}).catchall(z.unknown());


export const HandlerPaymentReconcileRequestSchema = z.object({
  "batch_id": z.string(),
  "lines": z.array(HandlerPaymentReconcileLineRequestSchema),
  "provider": z.string(),
}).catchall(z.unknown());


export const ModelPaymentReconciliationRecordSchema = z.object({
  "amount_cents": z.number().int().optional(),
  "attempt_id": z.string().nullable().optional(),
  "batch_id": z.string().optional(),
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "detail": z.string().optional(),
  "expected_amount_cents": z.number().int().optional(),
  "id": z.string().optional(),
  "line_id": z.string().optional(),
  "outcome": z.string().optional(),
  "payment_id": z.string().nullable().optional(),
  "provider": z.string().optional(),
  "provider_charge_id": z.string().optional(),
}).catchall(z.unknown());


export const HandlerPaymentReconcileResponseSchema = z.object({
  "batch_id": z.string().optional(),
  "matched": z.number().int().optional(),
  "mismatched": z.number().int().optional(),
  "provider": z.string().optional(),
  "records": z.array(ModelPaymentReconciliationRecordSchema).optional(),
  "unmatched": z.number().int().optional(),
}).catchall(z.unknown());


export const HandlerPaymentRefundRequestSchema = z.object({
  "amount_cents": z.number().int(),
  "idempotency_key": z.string().optional(),
  "provider_refund_id": z.string().optional(),
  "reason": z.string().optional(),
}).catchall(z.unknown());


export const ModelPaymentRefundSchema = z.object({
  "amount_cents": z.number().int().optional(),
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "id": z.string().optional(),
  "payment_id": z.string().optional(),
  "reason": z.string().optional(),
  "status": z.string().optional(),
  "updated_at": z.string().optional(),
}).catchall(z.unknown());


export const HandlerPaymentRefundResponseSchema = z.object({
  "refund": ModelPaymentRefundSchema.optional(),
}).catchall(z.unknown());


export const HandlerPaymentWebhookResponseSchema = z.object({
  "status": z.string().optional(),
}).catchall(z.unknown());


export const HandlerPlacesResponseSchema = z.object({
  "places": z.unknown().optional(),
}).catchall(z.unknown());


export const HandlerPreferencesResponseSchema = z.object({
  "preferences": z.record(z.string(), z.unknown()),
  "version": z.number().int().optional(),
}).catchall(z.unknown());


export const HandlerPromotionsResponseSchema = z.object({
  "next_cursor": z.string().optional(),
  "promotions": z.array(HandlerPromotionViewSchema),
}).catchall(z.unknown());


export const HandlerQueueResponseSchema = z.object({
  "queue": z.unknown().optional(),
}).catchall(z.unknown());


export const HandlerRatingItemSchema = z.object({
  "comment": z.string().optional(),
  "created_at": z.string().optional(),
  "id": z.string().optional(),
  "rater_role": z.string().optional(),
  "ride_id": z.string().optional(),
  "score": z.number().int().optional(),
}).catchall(z.unknown());


export const HandlerRatingListResponseSchema = z.object({
  "page": z.number().int().optional(),
  "per_page": z.number().int().optional(),
  "ratings": z.array(HandlerRatingItemSchema).optional(),
  "total": z.number().int().optional(),
  "total_pages": z.number().int().optional(),
}).catchall(z.unknown());


export const HandlerReadinessResponseSchema = z.object({
  "checks": z.record(z.string(), z.string()).optional(),
  "status": z.string().optional(),
}).catchall(z.unknown());


export const HandlerRegisterResponseSchema = z.object({
  "user": HandlerUserSummarySchema.optional(),
}).catchall(z.unknown());


export const HandlerResolvePaymentDisputeRequestSchema = z.object({
  "status": z.string(),
}).catchall(z.unknown());


export const ModelRideStopSchema = z.object({
  "address": z.string().optional(),
  "created_at": z.string().optional(),
  "id": z.string().optional(),
  "kind": z.string().optional(),
  "lat": z.number().optional(),
  "lng": z.number().optional(),
  "ride_id": z.string().optional(),
  "sequence": z.number().int().optional(),
  "updated_at": z.string().optional(),
}).catchall(z.unknown());


export const HandlerRideListResponseSchema = z.object({
  "page": z.number().int().optional(),
  "per_page": z.number().int().optional(),
  "rides": z.unknown().optional(),
  "stops": z.record(z.string(), z.array(ModelRideStopSchema)).optional(),
  "total": z.number().int().optional(),
  "total_pages": z.number().int().optional(),
}).catchall(z.unknown());


export const HandlerRideReceiptChargeLineSchema = z.object({
  "amount_minor": z.number().int(),
  "code": z.string(),
  "currency": z.string(),
  "fixed_minor": z.number().int(),
  "inclusive": z.boolean(),
  "jurisdiction": z.string().optional(),
  "kind": z.string(),
  "name": z.string().optional(),
  "rate_bps": z.number().int(),
  "rate_type": z.string(),
  "rounding_mode": z.string(),
  "rule_id": z.string().optional(),
  "taxable_base": z.string(),
}).catchall(z.unknown());


export const HandlerRideReceiptBreakdownSchema = z.object({
  "base_fare_minor": z.number().int(),
  "currency": z.string(),
  "discount_minor": z.number().int(),
  "distance_fare_minor": z.number().int(),
  "fees_minor": z.number().int(),
  "grand_total_minor": z.number().int(),
  "lines": z.array(HandlerRideReceiptChargeLineSchema),
  "minor_unit_exponent": z.number().int(),
  "subtotal_minor": z.number().int(),
  "tax_added_minor": z.number().int(),
  "tax_included_minor": z.number().int(),
  "tax_minor": z.number().int(),
  "time_fare_minor": z.number().int(),
  "tip_minor": z.number().int(),
  "total_minor": z.number().int(),
}).catchall(z.unknown());


export const HandlerRideReceiptPaymentSchema = z.object({
  "adjustment_cents": z.number().int().optional(),
  "amount_cents": z.number().int().optional(),
  "captured_cents": z.number().int().optional(),
  "chargeback_cents": z.number().int().optional(),
  "currency": z.string().optional(),
  "net_cents": z.number().int().optional(),
  "payment_id": z.string().optional(),
  "refunded_cents": z.number().int().optional(),
  "status": z.string().optional(),
}).catchall(z.unknown());


export const HandlerRideReceiptResponseSchema = z.object({
  "receipt": z.object({
  "base_fare": z.number().optional(),
  "breakdown": HandlerRideReceiptBreakdownSchema.optional(),
  "currency": z.string().optional(),
  "distance_fare": z.number().optional(),
  "grade_uplift_pct": z.number().optional(),
  "payment": HandlerRideReceiptPaymentSchema.optional(),
  "region_id": z.string().optional(),
  "surge_multiplier": z.number().optional(),
  "time_fare": z.number().optional(),
  "tip_amount": z.number().nullable().optional(),
  "total": z.number().optional(),
}).catchall(z.unknown()).optional(),
}).catchall(z.unknown());


export const HandlerRideResponseSchema = z.object({
  "ride": ModelRideSchema.optional(),
}).catchall(z.unknown());


export const HandlerRideWithStopsResponseSchema = z.object({
  "ride": ModelRideSchema.nullable().optional(),
  "stops": z.array(ModelRideStopSchema).optional(),
}).catchall(z.unknown());


export const ModelRiderSchema = z.object({
  "created_at": z.string().optional(),
  "first_name": z.string().optional(),
  "last_name": z.string().optional(),
  "photo_url": z.string().optional(),
  "status": z.string().optional(),
  "updated_at": z.string().optional(),
  "user_id": z.string().optional(),
  "version": z.number().int().optional(),
}).catchall(z.unknown());


export const HandlerRiderProfileResponseSchema = z.object({
  "rider": ModelRiderSchema.optional(),
  "user": HandlerUserSummarySchema.optional(),
}).catchall(z.unknown());


export const HandlerRiderResponseSchema = z.object({
  "rider": ModelRiderSchema.optional(),
}).catchall(z.unknown());


export const HandlerSOSResponseSchema = z.object({
  "alert": z.object({
  "lat": z.number().optional(),
  "lng": z.number().optional(),
  "status": z.string().optional(),
  "user_id": z.string().optional(),
}).catchall(z.unknown()).optional(),
  "message": z.string().optional(),
}).catchall(z.unknown());


export const ModelRideTipSchema = z.object({
  "amount": z.number(),
  "amount_cents": z.number().int().optional(),
  "created_at": z.string(),
  "currency": z.string(),
  "id": z.string(),
  "payment_id": z.string().nullable().optional(),
  "ride_id": z.string(),
}).catchall(z.unknown());


export const HandlerTipResponseSchema = z.object({
  "tip": ModelRideTipSchema,
}).catchall(z.unknown());


export const HandlerTokenPairSchema = z.object({
  "access_token": z.string().optional(),
  "refresh_token": z.string().optional(),
}).catchall(z.unknown());


export const HandlerVersionResponseSchema = z.object({
  "commit": z.string().optional(),
  "features": z.record(z.string(), FeaturesFeatureStateSchema).optional(),
  "version": z.string().optional(),
}).catchall(z.unknown());


export const HandlerApplyPromotionRequestSchema = z.object({
  "code": z.string(),
  "currency": z.string().optional(),
  "fare_cents": z.number().int().optional(),
  "region_id": z.string().optional(),
  "ride_id": z.string().optional(),
  "vehicle_type": z.string().optional(),
}).catchall(z.unknown());


export const HandlerChangeDestinationRequestSchema = z.object({
  "address": z.string().optional(),
  "expected_version": z.number().int().nullable().optional(),
  "lat": z.number(),
  "lng": z.number(),
}).catchall(z.unknown());


export const HandlerDeviceRegisterRequestSchema = z.object({
  "platform": z.enum(["ios", "android", "web"]),
  "token": z.string(),
}).catchall(z.unknown());


export const HandlerStopRequestSchema = z.object({
  "address": z.string().optional(),
  "kind": z.string().optional(),
  "lat": z.number().optional(),
  "lng": z.number().optional(),
}).catchall(z.unknown());


export const HandlerEstimatePriceRequestSchema = z.object({
  "dropoff_lat": z.number(),
  "dropoff_lng": z.number(),
  "pickup_lat": z.number(),
  "pickup_lng": z.number(),
  "stops": z.array(HandlerStopRequestSchema).optional(),
  "vehicle_type": z.string().optional(),
}).catchall(z.unknown());


export const HandlerFavoriteRequestSchema = z.object({
  "address": z.string().optional(),
  "lat": z.number(),
  "lng": z.number(),
  "name": z.string(),
  "place_id": z.string().nullable().optional(),
  "provider": z.string().optional(),
}).catchall(z.unknown());


export const HandlerFeedbackRequestSchema = z.object({
  "message": z.string(),
  "ride_id": z.string().optional(),
  "type": z.string().optional(),
}).catchall(z.unknown());


export const HandlerForgotPasswordRequestSchema = z.object({
  "email": z.string(),
}).catchall(z.unknown());


export const HandlerLocationUpdateSchema = z.object({
  "heading": z.number().optional(),
  "lat": z.number(),
  "lng": z.number(),
  "speed": z.number().optional(),
}).catchall(z.unknown());


export const HandlerLoginRequestSchema = z.object({
  "email": z.string(),
  "password": z.string(),
}).catchall(z.unknown());


export const HandlerLogoutRequestSchema = z.object({
  "refresh_token": z.string(),
}).catchall(z.unknown());


export const HandlerPaymentMethodRequestSchema = z.object({
  "brand": z.string().optional(),
  "exp_month": z.number().int().optional(),
  "exp_year": z.number().int().optional(),
  "last4": z.string().optional(),
  "method_type": z.string(),
}).catchall(z.unknown());


export const HandlerRateRideRequestSchema = z.object({
  "comment": z.string().optional(),
  "score": z.number().int(),
}).catchall(z.unknown());


export const HandlerRefreshRequestSchema = z.object({
  "refresh_token": z.string(),
}).catchall(z.unknown());


export const HandlerRegisterRequestSchema = z.object({
  "email": z.string(),
  "password": z.string().min(8),
  "phone": z.string(),
}).catchall(z.unknown());


export const HandlerResetPasswordRequestSchema = z.object({
  "new_password": z.string().min(8),
  "token": z.string(),
}).catchall(z.unknown());


export const HandlerRideRequestSchema = z.object({
  "dropoff_address": z.string().optional(),
  "dropoff_lat": z.number(),
  "dropoff_lng": z.number(),
  "payment_method_id": z.string().nullable().optional(),
  "pickup_address": z.string().optional(),
  "pickup_lat": z.number(),
  "pickup_lng": z.number(),
  "stops": z.array(HandlerStopRequestSchema).optional(),
  "vehicle_type": z.string().optional(),
}).catchall(z.unknown());


export const HandlerSocialLoginRequestSchema = z.object({
  "provider": z.string(),
  "token": z.string(),
}).catchall(z.unknown());


export const HandlerSosRequestSchema = z.object({
  "lat": z.number(),
  "lng": z.number(),
}).catchall(z.unknown());


export const HandlerTipRequestSchema = z.object({
  "amount": z.number(),
  "payment_method_id": z.string().nullable().optional(),
}).catchall(z.unknown());


export const HandlerUpdateDriverRequestSchema = z.object({
  "expected_version": z.number().int().nullable().optional(),
  "first_name": z.string().optional(),
  "last_name": z.string().optional(),
  "photo_url": z.string().optional(),
}).catchall(z.unknown());


export const HandlerUpdateRidePaymentMethodRequestSchema = z.object({
  "expected_version": z.number().int().nullable().optional(),
  "payment_method_id": z.string().nullable(),
}).catchall(z.unknown());


export const HandlerUpdateRideStatusRequestSchema = z.object({
  "status": z.string(),
}).catchall(z.unknown());


export const HandlerUpdateRiderRequestSchema = z.object({
  "expected_version": z.number().int().nullable().optional(),
  "first_name": z.string().optional(),
  "last_name": z.string().optional(),
  "phone": z.string().optional(),
  "photo_url": z.string().optional(),
}).catchall(z.unknown());


export const HandlerUpdateStatusRequestSchema = z.object({
  "expected_version": z.number().int().nullable().optional(),
  "status": z.string(),
}).catchall(z.unknown());


export const HandlerVerifyCodeRequestSchema = z.object({
  "code": z.string(),
}).catchall(z.unknown());

/**
 * Ledger-derived earnings. MONEY IS INTEGER CENTS here (1250 = 12.50), unlike ride/estimate/receipt amounts which are major units.
 */

export const ClientEarningsSchema = z.object({
  "available_cents": z.number().int(),
  "pending_cents": z.number().int(),
  "withdrawn_cents": z.number().int(),
  "lifetime_cents": z.number().int(),
  "currency": z.string(),
  "month_total_cents": z.number().int(),
  "month_trips": z.number().int(),
  "completed_trips": z.number().int(),
  "months": z.array(z.object({
  "month": z.string(),
  "total_cents": z.number().int(),
  "trips": z.number().int(),
}).catchall(z.unknown())),
}).catchall(z.unknown());


export const ClientEarningsSummarySchema = z.object({
  "earnings": ClientEarningsSchema,
}).catchall(z.unknown());


export const ClientWithdrawalResponseSchema = z.object({
  "withdrawal": z.object({
  "id": z.string(),
  "kind": z.string(),
  "amount_cents": z.number().int(),
  "status": z.string(),
  "currency": z.string(),
  "created_at": z.string(),
}).catchall(z.unknown()),
  "earnings": ClientEarningsSchema,
}).catchall(z.unknown());

export const featuresFeatureStateSchema = FeaturesFeatureStateSchema;
export const handlerPromotionViewSchema = HandlerPromotionViewSchema;
export const handlerPromotionRedemptionViewSchema = HandlerPromotionRedemptionViewSchema;
export const handlerApplyPromotionResponseSchema = HandlerApplyPromotionResponseSchema;
export const handlerAuditLogEntrySchema = HandlerAuditLogEntrySchema;
export const handlerAuditLogListResponseSchema = HandlerAuditLogListResponseSchema;
export const modelDeviceTokenSchema = ModelDeviceTokenSchema;
export const handlerDeviceResponseSchema = HandlerDeviceResponseSchema;
export const handlerDriverLocationResponseSchema = HandlerDriverLocationResponseSchema;
export const modelDriverSchema = ModelDriverSchema;
export const handlerDriverResponseSchema = HandlerDriverResponseSchema;
export const handlerDriverRiderInfoResponseSchema = HandlerDriverRiderInfoResponseSchema;
export const handlerErrorDetailSchema = HandlerErrorDetailSchema;
export const handlerErrorResponseSchema = HandlerErrorResponseSchema;
export const handlerEstimateLegSchema = HandlerEstimateLegSchema;
export const handlerEstimateSchema = HandlerEstimateSchema;
export const handlerEstimatesETAResponseSchema = HandlerEstimatesETAResponseSchema;
export const handlerEstimatesPriceResponseSchema = HandlerEstimatesPriceResponseSchema;
export const modelFavoriteSchema = ModelFavoriteSchema;
export const handlerFavoriteListResponseSchema = HandlerFavoriteListResponseSchema;
export const handlerFavoriteResponseSchema = HandlerFavoriteResponseSchema;
export const modelFeedbackSchema = ModelFeedbackSchema;
export const handlerFeedbackResponseSchema = HandlerFeedbackResponseSchema;
export const handlerGeocodeResponseSchema = HandlerGeocodeResponseSchema;
export const handlerHealthResponseSchema = HandlerHealthResponseSchema;
export const handlerHeatmapResponseSchema = HandlerHeatmapResponseSchema;
export const handlerUserSummarySchema = HandlerUserSummarySchema;
export const handlerLoginResponseSchema = HandlerLoginResponseSchema;
export const handlerMessageResponseSchema = HandlerMessageResponseSchema;
export const handlerPolylinePointSchema = HandlerPolylinePointSchema;
export const handlerNavigationRouteResponseSchema = HandlerNavigationRouteResponseSchema;
export const handlerNearbyDriversResponseSchema = HandlerNearbyDriversResponseSchema;
export const handlerPaymentMethodSnapshotViewSchema = HandlerPaymentMethodSnapshotViewSchema;
export const handlerPaymentAttemptPublicViewSchema = HandlerPaymentAttemptPublicViewSchema;
export const modelRideSchema = ModelRideSchema;
export const handlerPaymentAttemptResponseSchema = HandlerPaymentAttemptResponseSchema;
export const handlerPaymentDisputePublicViewSchema = HandlerPaymentDisputePublicViewSchema;
export const handlerPaymentLedgerPublicViewSchema = HandlerPaymentLedgerPublicViewSchema;
export const handlerPaymentPublicViewSchema = HandlerPaymentPublicViewSchema;
export const handlerPaymentRefundPublicViewSchema = HandlerPaymentRefundPublicViewSchema;
export const modelPaymentTotalsSchema = ModelPaymentTotalsSchema;
export const handlerPaymentDetailResponseSchema = HandlerPaymentDetailResponseSchema;
export const handlerPaymentDisputeRequestSchema = HandlerPaymentDisputeRequestSchema;
export const modelPaymentDisputeSchema = ModelPaymentDisputeSchema;
export const handlerPaymentDisputeResponseSchema = HandlerPaymentDisputeResponseSchema;
export const modelPaymentMethodSchema = ModelPaymentMethodSchema;
export const handlerPaymentMethodListResponseSchema = HandlerPaymentMethodListResponseSchema;
export const handlerPaymentMethodResponseSchema = HandlerPaymentMethodResponseSchema;
export const modelPaymentOpsReportSchema = ModelPaymentOpsReportSchema;
export const handlerPaymentOpsReportResponseSchema = HandlerPaymentOpsReportResponseSchema;
export const handlerPaymentReconcileLineRequestSchema = HandlerPaymentReconcileLineRequestSchema;
export const handlerPaymentReconcileRequestSchema = HandlerPaymentReconcileRequestSchema;
export const modelPaymentReconciliationRecordSchema = ModelPaymentReconciliationRecordSchema;
export const handlerPaymentReconcileResponseSchema = HandlerPaymentReconcileResponseSchema;
export const handlerPaymentRefundRequestSchema = HandlerPaymentRefundRequestSchema;
export const modelPaymentRefundSchema = ModelPaymentRefundSchema;
export const handlerPaymentRefundResponseSchema = HandlerPaymentRefundResponseSchema;
export const handlerPaymentWebhookResponseSchema = HandlerPaymentWebhookResponseSchema;
export const handlerPlacesResponseSchema = HandlerPlacesResponseSchema;
export const handlerPreferencesResponseSchema = HandlerPreferencesResponseSchema;
export const handlerPromotionsResponseSchema = HandlerPromotionsResponseSchema;
export const handlerQueueResponseSchema = HandlerQueueResponseSchema;
export const handlerRatingItemSchema = HandlerRatingItemSchema;
export const handlerRatingListResponseSchema = HandlerRatingListResponseSchema;
export const handlerReadinessResponseSchema = HandlerReadinessResponseSchema;
export const handlerRegisterResponseSchema = HandlerRegisterResponseSchema;
export const handlerResolvePaymentDisputeRequestSchema = HandlerResolvePaymentDisputeRequestSchema;
export const modelRideStopSchema = ModelRideStopSchema;
export const handlerRideListResponseSchema = HandlerRideListResponseSchema;
export const handlerRideReceiptChargeLineSchema = HandlerRideReceiptChargeLineSchema;
export const handlerRideReceiptBreakdownSchema = HandlerRideReceiptBreakdownSchema;
export const handlerRideReceiptPaymentSchema = HandlerRideReceiptPaymentSchema;
export const handlerRideReceiptResponseSchema = HandlerRideReceiptResponseSchema;
export const handlerRideResponseSchema = HandlerRideResponseSchema;
export const handlerRideWithStopsResponseSchema = HandlerRideWithStopsResponseSchema;
export const modelRiderSchema = ModelRiderSchema;
export const handlerRiderProfileResponseSchema = HandlerRiderProfileResponseSchema;
export const handlerRiderResponseSchema = HandlerRiderResponseSchema;
export const handlerSOSResponseSchema = HandlerSOSResponseSchema;
export const modelRideTipSchema = ModelRideTipSchema;
export const handlerTipResponseSchema = HandlerTipResponseSchema;
export const handlerTokenPairSchema = HandlerTokenPairSchema;
export const handlerVersionResponseSchema = HandlerVersionResponseSchema;
export const handlerApplyPromotionRequestSchema = HandlerApplyPromotionRequestSchema;
export const handlerChangeDestinationRequestSchema = HandlerChangeDestinationRequestSchema;
export const handlerDeviceRegisterRequestSchema = HandlerDeviceRegisterRequestSchema;
export const handlerStopRequestSchema = HandlerStopRequestSchema;
export const handlerEstimatePriceRequestSchema = HandlerEstimatePriceRequestSchema;
export const handlerFavoriteRequestSchema = HandlerFavoriteRequestSchema;
export const handlerFeedbackRequestSchema = HandlerFeedbackRequestSchema;
export const handlerForgotPasswordRequestSchema = HandlerForgotPasswordRequestSchema;
export const handlerLocationUpdateSchema = HandlerLocationUpdateSchema;
export const handlerLoginRequestSchema = HandlerLoginRequestSchema;
export const handlerLogoutRequestSchema = HandlerLogoutRequestSchema;
export const handlerPaymentMethodRequestSchema = HandlerPaymentMethodRequestSchema;
export const handlerRateRideRequestSchema = HandlerRateRideRequestSchema;
export const handlerRefreshRequestSchema = HandlerRefreshRequestSchema;
export const handlerRegisterRequestSchema = HandlerRegisterRequestSchema;
export const handlerResetPasswordRequestSchema = HandlerResetPasswordRequestSchema;
export const handlerRideRequestSchema = HandlerRideRequestSchema;
export const handlerSocialLoginRequestSchema = HandlerSocialLoginRequestSchema;
export const handlerSosRequestSchema = HandlerSosRequestSchema;
export const handlerTipRequestSchema = HandlerTipRequestSchema;
export const handlerUpdateDriverRequestSchema = HandlerUpdateDriverRequestSchema;
export const handlerUpdateRidePaymentMethodRequestSchema = HandlerUpdateRidePaymentMethodRequestSchema;
export const handlerUpdateRideStatusRequestSchema = HandlerUpdateRideStatusRequestSchema;
export const handlerUpdateRiderRequestSchema = HandlerUpdateRiderRequestSchema;
export const handlerUpdateStatusRequestSchema = HandlerUpdateStatusRequestSchema;
export const handlerVerifyCodeRequestSchema = HandlerVerifyCodeRequestSchema;
export const clientEarningsSchema = ClientEarningsSchema;
export const clientEarningsSummarySchema = ClientEarningsSummarySchema;
export const clientWithdrawalResponseSchema = ClientWithdrawalResponseSchema;

// Stable alias used by the transport error parser.
export const errorResponseSchema = HandlerErrorResponseSchema;
