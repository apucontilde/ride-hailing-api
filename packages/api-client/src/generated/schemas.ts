// GENERATED FILE — DO NOT EDIT.
// Source: docs/openapi.json (sha256 c15658c89a6253af…).
// Regenerate with: npm run api:generate. Verified by: npm run api:check.

import { z } from 'zod';


export const FeaturesFeatureStateSchema = z.object({
  "enabled": z.boolean().optional(),
}).catchall(z.unknown());


export const HandlerAdminArchiveRequestSchema = z.object({
  "idempotency_key": z.string().optional(),
  "reason": z.string().optional(),
}).catchall(z.unknown());


export const ModelCancellationFeePolicySchema = z.object({
  "charge_on_statuses": z.array(z.string()).optional(),
  "code": z.string().optional(),
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "driver_arrived_wait_s": z.number().int().optional(),
  "effective_from": z.string().optional(),
  "effective_to": z.string().optional(),
  "fee_type": z.string().optional(),
  "fixed_minor": z.number().int().optional(),
  "free_window_s": z.number().int().optional(),
  "id": z.string().optional(),
  "liable_party": z.string().optional(),
  "max_fee_minor": z.number().int().optional(),
  "min_fare_minor": z.number().int().optional(),
  "name": z.string().optional(),
  "rate_bps": z.number().int().optional(),
  "reason_code": z.string().optional(),
  "region_id": z.string().optional(),
  "updated_at": z.string().optional(),
}).catchall(z.unknown());


export const HandlerAdminCancellationFeePolicyListResponseSchema = z.object({
  "fee_policies": z.array(ModelCancellationFeePolicySchema).optional(),
}).catchall(z.unknown());


export const HandlerAdminCancellationFeePolicyRequestSchema = z.object({
  "charge_on_statuses": z.array(z.string()).optional(),
  "code": z.string().optional(),
  "currency": z.string().optional(),
  "driver_arrived_wait_s": z.number().int().optional(),
  "effective_from": z.string().optional(),
  "effective_to": z.string().optional(),
  "fee_type": z.string().optional(),
  "fixed_minor": z.number().int().optional(),
  "free_window_s": z.number().int().optional(),
  "idempotency_key": z.string().optional(),
  "liable_party": z.string().optional(),
  "max_fee_minor": z.number().int().optional(),
  "min_fare_minor": z.number().int().optional(),
  "name": z.string().optional(),
  "rate_bps": z.number().int().optional(),
  "reason": z.string().optional(),
  "reason_code": z.string().optional(),
  "region_id": z.string().optional(),
}).catchall(z.unknown());


export const HandlerAdminCancellationFeePolicyResponseSchema = z.object({
  "cancellation_fee_policy": ModelCancellationFeePolicySchema.optional(),
}).catchall(z.unknown());


export const ModelCancellationReasonSchema = z.object({
  "active": z.boolean().optional(),
  "actor": z.string().optional(),
  "applies_to_statuses": z.array(z.string()).optional(),
  "code": z.string().optional(),
  "created_at": z.string().optional(),
  "effective_from": z.string().optional(),
  "effective_to": z.string().optional(),
  "fault_party": z.string().optional(),
  "id": z.string().optional(),
  "label": z.string().optional(),
  "region_id": z.string().optional(),
  "updated_at": z.string().optional(),
}).catchall(z.unknown());


export const HandlerAdminCancellationReasonListResponseSchema = z.object({
  "reasons": z.array(ModelCancellationReasonSchema).optional(),
}).catchall(z.unknown());


export const HandlerAdminCancellationReasonRequestSchema = z.object({
  "active": z.boolean().optional(),
  "actor": z.string().optional(),
  "applies_to_statuses": z.array(z.string()).optional(),
  "code": z.string().optional(),
  "effective_from": z.string().optional(),
  "effective_to": z.string().optional(),
  "fault_party": z.string().optional(),
  "idempotency_key": z.string().optional(),
  "label": z.string().optional(),
  "reason": z.string().optional(),
  "region_id": z.string().optional(),
}).catchall(z.unknown());


export const HandlerAdminCancellationReasonResponseSchema = z.object({
  "cancellation_reason": ModelCancellationReasonSchema.optional(),
}).catchall(z.unknown());


export const HandlerAdminFeaturesResponseSchema = z.object({
  "features": z.record(z.string(), FeaturesFeatureStateSchema).optional(),
}).catchall(z.unknown());


export const HandlerAdminPartySummarySchema = z.object({
  "first_name": z.string().optional(),
  "last_name": z.string().optional(),
  "onboarding_status": z.string().optional(),
  "rating_summary": z.string().optional(),
  "role": z.string().optional(),
  "status": z.string().optional(),
  "user_id": z.string().optional(),
}).catchall(z.unknown());


export const HandlerPaymentMethodSnapshotViewSchema = z.object({
  "brand": z.string().optional(),
  "last4": z.string().optional(),
  "method_type": z.enum(["cash", "card", "wallet"]),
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


export const HandlerAdminPaymentListResponseSchema = z.object({
  "next_cursor": z.string().optional(),
  "payments": z.array(HandlerPaymentPublicViewSchema).optional(),
}).catchall(z.unknown());


export const HandlerAdminPromotionViewSchema = z.object({
  "active": z.boolean().optional(),
  "archived_at": z.string().optional(),
  "code": z.string().optional(),
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "current_uses": z.number().int().optional(),
  "description": z.string().optional(),
  "discount_bps": z.number().int().optional(),
  "discount_cents": z.number().int().optional(),
  "discount_type": z.enum(["fixed_cents", "percentage_bps"]).optional(),
  "effective_from": z.string().optional(),
  "effective_to": z.string().optional(),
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
  "updated_at": z.string().optional(),
}).catchall(z.unknown());


export const HandlerAdminPromotionListResponseSchema = z.object({
  "next_cursor": z.string().optional(),
  "promotions": z.array(HandlerAdminPromotionViewSchema).optional(),
}).catchall(z.unknown());


export const HandlerAdminPromotionRequestSchema = z.object({
  "active": z.boolean().optional(),
  "code": z.string().optional(),
  "currency": z.string().optional(),
  "description": z.string().optional(),
  "discount_bps": z.number().int().optional(),
  "discount_cents": z.number().int().optional(),
  "discount_type": z.string().optional(),
  "effective_from": z.string().optional(),
  "effective_to": z.string().optional(),
  "eligible_vehicle_types": z.array(z.string()).optional(),
  "idempotency_key": z.string().optional(),
  "max_discount_cents": z.number().int().optional(),
  "max_redemptions": z.number().int().optional(),
  "min_fare_cents": z.number().int().optional(),
  "name": z.string().optional(),
  "new_riders_only": z.boolean().optional(),
  "per_rider_limit": z.number().int().optional(),
  "reason": z.string().optional(),
  "region_id": z.string().optional(),
  "slug": z.string().optional(),
}).catchall(z.unknown());


export const HandlerAdminPromotionResponseSchema = z.object({
  "promotion": HandlerAdminPromotionViewSchema.optional(),
}).catchall(z.unknown());


export const HandlerAdminReconciliationViewSchema = z.object({
  "amount_cents": z.number().int().optional(),
  "attempt_id": z.string().optional(),
  "batch_id": z.string().optional(),
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "expected_amount_cents": z.number().int().optional(),
  "id": z.string().optional(),
  "line_id": z.string().optional(),
  "outcome": z.string().optional(),
  "payment_id": z.string().optional(),
  "provider": z.string().optional(),
}).catchall(z.unknown());


export const HandlerAdminReconciliationListResponseSchema = z.object({
  "next_cursor": z.string().optional(),
  "records": z.array(HandlerAdminReconciliationViewSchema).optional(),
}).catchall(z.unknown());


export const HandlerAdminRideCancelRequestSchema = z.object({
  "idempotency_key": z.string().optional(),
  "note": z.string().optional(),
  "reason": z.string().optional(),
  "reason_code": z.string().optional(),
}).catchall(z.unknown());


export const HandlerAdminRideListItemSchema = z.object({
  "accepted_at": z.string().optional(),
  "cancellation_fee_cents": z.number().int().optional(),
  "cancellation_reason_code": z.string().optional(),
  "cancellation_reason_label": z.string().optional(),
  "cancelled_at": z.string().optional(),
  "completed_at": z.string().optional(),
  "created_at": z.string().optional(),
  "currency": z.string().optional(),
  "driver_arrived_at": z.string().optional(),
  "driver_id": z.string().optional(),
  "dropoff_address": z.string().optional(),
  "id": z.string().optional(),
  "payment_method_type": z.enum(["cash", "card", "wallet"]).optional(),
  "payment_status": z.string().optional(),
  "pickup_address": z.string().optional(),
  "region_id": z.string().optional(),
  "requested_at": z.string().optional(),
  "rider_id": z.string().optional(),
  "started_at": z.string().optional(),
  "status": z.string().optional(),
  "total_fare": z.number().optional(),
  "updated_at": z.string().optional(),
  "vehicle_type": z.string().optional(),
  "version": z.number().int().optional(),
}).catchall(z.unknown());


export const HandlerAdminRideStopSchema = z.object({
  "address": z.string(),
  "created_at": z.string(),
  "id": z.string(),
  "kind": z.string(),
  "passed_at": z.string().nullable(),
  "ride_id": z.string(),
  "sequence": z.number().int(),
  "status": z.enum(["pending", "passed"]),
  "updated_at": z.string(),
}).catchall(z.unknown());


export const HandlerAdminRideDetailResponseSchema = z.object({
  "driver": HandlerAdminPartySummarySchema.optional(),
  "ride": HandlerAdminRideListItemSchema,
  "rider": HandlerAdminPartySummarySchema.optional(),
  "stops": z.array(HandlerAdminRideStopSchema),
}).catchall(z.unknown());


export const HandlerAdminRideListResponseSchema = z.object({
  "next_cursor": z.string().optional(),
  "rides": z.array(HandlerAdminRideListItemSchema).optional(),
}).catchall(z.unknown());


export const HandlerAdminRideResponseSchema = z.object({
  "ride": HandlerAdminRideListItemSchema.optional(),
}).catchall(z.unknown());


export const HandlerAdminRideStatusRequestSchema = z.object({
  "idempotency_key": z.string().optional(),
  "reason": z.string().optional(),
  "status": z.string().optional(),
}).catchall(z.unknown());


export const HandlerAdminUserViewSchema = z.object({
  "created_at": z.string().optional(),
  "email_masked": z.string().optional(),
  "email_verified": z.boolean().optional(),
  "id": z.string().optional(),
  "phone_masked": z.string().optional(),
  "phone_verified": z.boolean().optional(),
  "role": z.string().optional(),
  "status": z.string().optional(),
  "updated_at": z.string().optional(),
  "version": z.number().int().optional(),
}).catchall(z.unknown());


export const HandlerAdminUserListResponseSchema = z.object({
  "next_cursor": z.string().optional(),
  "users": z.array(HandlerAdminUserViewSchema).optional(),
}).catchall(z.unknown());


export const HandlerAdminUserResponseSchema = z.object({
  "user": HandlerAdminUserViewSchema.optional(),
}).catchall(z.unknown());


export const HandlerAdminUserStatusRequestSchema = z.object({
  "expected_version": z.number().int().optional(),
  "idempotency_key": z.string().optional(),
  "reason": z.string().optional(),
  "status": z.string().optional(),
}).catchall(z.unknown());


export const HandlerAdminUserVerificationRequestSchema = z.object({
  "email_verified": z.boolean().optional(),
  "expected_version": z.number().int().optional(),
  "idempotency_key": z.string().optional(),
  "phone_verified": z.boolean().optional(),
  "reason": z.string().optional(),
}).catchall(z.unknown());


export const HandlerAdminWebhookEventViewSchema = z.object({
  "attempts": z.number().int().optional(),
  "event_type": z.string().optional(),
  "id": z.string().optional(),
  "payload_hash": z.string().optional(),
  "processed_at": z.string().optional(),
  "provider": z.string().optional(),
  "provider_event_id": z.string().optional(),
  "received_at": z.string().optional(),
  "status": z.string().optional(),
}).catchall(z.unknown());


export const HandlerAdminWebhookListResponseSchema = z.object({
  "events": z.array(HandlerAdminWebhookEventViewSchema).optional(),
  "next_cursor": z.string().optional(),
}).catchall(z.unknown());


export const HandlerApplyPromotionRequestSchema = z.object({
  "code": z.string(),
  "currency": z.string().optional(),
  "fare_cents": z.number().int().optional(),
  "region_id": z.string().optional(),
  "ride_id": z.string().optional(),
  "vehicle_type": z.string().optional(),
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


export const HandlerCancelRideRequestSchema = z.object({
  "reason_code": z.string(),
  "note": z.string().optional(),
}).catchall(z.unknown());


export const HandlerRideReceiptPaymentSchema = z.object({
  "adjustment_cents": z.number().int().optional(),
  "amount_cents": z.number().int().optional(),
  "captured_cents": z.number().int().optional(),
  "chargeback_cents": z.number().int().optional(),
  "currency": z.string().optional(),
  "net_cents": z.number().int().optional(),
  "payment_id": z.string().optional(),
  "payment_method_type": z.enum(["cash", "card", "wallet"]).optional(),
  "refunded_cents": z.number().int().optional(),
  "status": z.string().optional(),
}).catchall(z.unknown());


export const HandlerRideReceiptCancellationSchema = z.object({
  "cancelled_by": z.string().optional(),
  "currency": z.string(),
  "fee_cents": z.number().int(),
  "note": z.string().optional(),
  "payment": HandlerRideReceiptPaymentSchema.optional(),
  "reason_code": z.string().optional(),
  "reason_label": z.string().optional(),
  "waiver_reason": z.string().optional(),
}).catchall(z.unknown());


export const HandlerCancellationFeeReceiptSchema = z.object({
  "cancellation": HandlerRideReceiptCancellationSchema.optional(),
}).catchall(z.unknown());


export const HandlerCancellationFeeAttemptResponseSchema = z.object({
  "receipt": HandlerCancellationFeeReceiptSchema.optional(),
}).catchall(z.unknown());


export const HandlerCancellationOptionViewSchema = z.object({
  "chargeable": z.boolean().optional(),
  "currency": z.string().optional(),
  "fault_party": z.string().optional(),
  "fee_cents": z.number().int().optional(),
  "free_cancel_until": z.string().optional(),
  "label": z.string().optional(),
  "policy_code": z.string().optional(),
  "reason_code": z.string().optional(),
  "wait_threshold_until": z.string().optional(),
  "waiver_reason": z.string().optional(),
}).catchall(z.unknown());


export const HandlerCancellationOptionsResponseSchema = z.object({
  "actor": z.string().optional(),
  "as_of": z.string().optional(),
  "cancellable": z.boolean().optional(),
  "currency": z.string().optional(),
  "options": z.array(HandlerCancellationOptionViewSchema).optional(),
  "ride_id": z.string().optional(),
  "status": z.string().optional(),
}).catchall(z.unknown());


export const HandlerChangeDestinationRequestSchema = z.object({
  "address": z.string().optional(),
  "expected_version": z.number().int().nullable().optional(),
  "lat": z.number(),
  "lng": z.number(),
}).catchall(z.unknown());


export const HandlerConfirmCashReceivedRequestSchema = z.object({
  "expected_version": z.number().int().nullable().optional(),
}).catchall(z.unknown());


export const HandlerDeviceRegisterRequestSchema = z.object({
  "platform": z.enum(["ios", "android", "web"]),
  "token": z.string(),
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


export const ModelDriverVehicleSchema = z.object({
  "color": z.string(),
  "created_at": z.string(),
  "driver_id": z.string(),
  "id": z.string(),
  "is_active": z.boolean(),
  "make": z.string(),
  "model": z.string(),
  "plate_number": z.string(),
  "updated_at": z.string(),
  "vehicle_type": z.string(),
  "version": z.number().int(),
  "year": z.number().int(),
}).catchall(z.unknown());


export const HandlerDriverVehicleResponseSchema = z.object({
  "vehicle": ModelDriverVehicleSchema.nullable(),
}).catchall(z.unknown());


export const HandlerErrorDetailSchema = z.object({
  "code": z.enum(["BAD_REQUEST", "CONFLICT", "FORBIDDEN", "IDEMPOTENCY_KEY_REUSED", "INTERNAL", "NOT_FOUND", "PAYMENT_UNAVAILABLE", "RATE_LIMITED", "RATE_LIMIT_UNAVAILABLE", "UNAUTHORIZED", "VALIDATION_ERROR"]),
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


export const HandlerFavoriteRequestSchema = z.object({
  "address": z.string().optional(),
  "lat": z.number(),
  "lng": z.number(),
  "name": z.string(),
  "place_id": z.string().nullable().optional(),
  "provider": z.string().optional(),
}).catchall(z.unknown());


export const HandlerFavoriteResponseSchema = z.object({
  "favorite": ModelFavoriteSchema,
  "message": z.string(),
}).catchall(z.unknown());


export const HandlerFeedbackRequestSchema = z.object({
  "message": z.string(),
  "ride_id": z.string().optional(),
  "type": z.string().optional(),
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


export const HandlerForgotPasswordRequestSchema = z.object({
  "email": z.string(),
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


export const HandlerLogoutRequestSchema = z.object({
  "refresh_token": z.string(),
}).catchall(z.unknown());


export const HandlerMessageResponseSchema = z.object({
  "message": z.string(),
}).catchall(z.unknown());


export const HandlerPolylinePointSchema = z.object({
  "lat": z.number().optional(),
  "lng": z.number().optional(),
}).catchall(z.unknown());


export const HandlerSnappedWaypointSchema = z.object({
  "raw_lat": z.number(),
  "raw_lng": z.number(),
  "snapped_lat": z.number().nullable().optional(),
  "snapped_lng": z.number().nullable().optional(),
}).catchall(z.unknown());


export const HandlerNavigationRouteResponseSchema = z.object({
  "elevation_aware": z.boolean().optional(),
  "is_estimate": z.boolean().optional(),
  "polyline": z.array(HandlerPolylinePointSchema).optional(),
  "snapped_waypoints": z.array(HandlerSnappedWaypointSchema),
  "total_ascent_m": z.number().optional(),
  "total_descent_m": z.number().optional(),
  "total_distance_m": z.number().optional(),
  "total_duration_s": z.number().optional(),
}).catchall(z.unknown());


export const HandlerNearbyDriversResponseSchema = z.object({
  "drivers": z.unknown().optional(),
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
  "cancellation_assessed_at": z.string().nullable().optional(),
  "cancellation_currency": z.string().optional(),
  "cancellation_fee_cents": z.number().int().optional(),
  "cancellation_fee_policy_id": z.string().nullable().optional(),
  "cancellation_fee_waiver_reason": z.string().optional(),
  "cancellation_note": z.string().optional(),
  "cancellation_reason_code": z.string().optional(),
  "cancellation_reason_label": z.string().optional(),
  "cancelled_at": z.string().nullable().optional(),
  "cancelled_by": z.string().optional(),
  "cash_payment_reported_at": z.string().nullable().optional(),
  "completed_at": z.string().nullable().optional(),
  "created_at": z.string().optional(),
  "distance_fare": z.number().optional(),
  "driver_arrived_at": z.string().nullable().optional(),
  "driver_id": z.string().nullable().optional(),
  "dropoff_address": z.string().optional(),
  "dropoff_lat": z.number().optional(),
  "dropoff_lng": z.number().optional(),
  "dropoff_snapped_lat": z.number().nullable().optional(),
  "dropoff_snapped_lng": z.number().nullable().optional(),
  "fare_currency": z.string().nullable().optional(),
  "fare_rate_id": z.string().nullable().optional(),
  "fare_region_id": z.string().nullable().optional(),
  "grade_ascent_m": z.number().nullable().optional(),
  "grade_uplift_pct": z.number().nullable().optional(),
  "id": z.string().optional(),
  "payment_failed_at": z.string().nullable().optional(),
  "payment_failure_reason": z.string().optional(),
  "payment_method_id": z.string().nullable().optional(),
  "payment_method_type": z.enum(["cash", "card", "wallet"]).optional(),
  "payment_paid_at": z.string().nullable().optional(),
  "payment_status": z.enum(["pending", "paid", "failed"]).optional(),
  "pickup_address": z.string().optional(),
  "pickup_lat": z.number().optional(),
  "pickup_lng": z.number().optional(),
  "pickup_snapped_lat": z.number().nullable().optional(),
  "pickup_snapped_lng": z.number().nullable().optional(),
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
  "is_default": z.boolean(),
  "last4": z.string(),
  "method_type": z.string(),
}).catchall(z.unknown());


export const HandlerPaymentMethodListResponseSchema = z.object({
  "payment_methods": z.array(ModelPaymentMethodSchema),
}).catchall(z.unknown());


export const HandlerPaymentMethodRequestSchema = z.object({
  "brand": z.string().optional(),
  "exp_month": z.number().int().optional(),
  "exp_year": z.number().int().optional(),
  "last4": z.string().optional(),
  "method_type": z.string(),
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


export const HandlerPutDriverVehicleRequestSchema = z.object({
  "color": z.string(),
  "expected_version": z.number().int().nullable().optional(),
  "make": z.string(),
  "model": z.string(),
  "plate_number": z.string(),
  "vehicle_type": z.enum(["sedan", "suv", "hatchback", "van", "premium", "motorcycle", "bicycle"]),
  "year": z.number().int(),
}).catchall(z.unknown());


export const HandlerQueueResponseSchema = z.object({
  "queue": z.unknown().optional(),
}).catchall(z.unknown());


export const HandlerRateRideRequestSchema = z.object({
  "comment": z.string().optional(),
  "score": z.number().int(),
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
  "has_more": z.boolean(),
  "next_cursor": z.string().optional(),
  "ratings": z.array(HandlerRatingItemSchema),
}).catchall(z.unknown());


export const HandlerReadinessResponseSchema = z.object({
  "checks": z.record(z.string(), z.string()).optional(),
  "status": z.string().optional(),
}).catchall(z.unknown());


export const HandlerRefreshRequestSchema = z.object({
  "refresh_token": z.string(),
}).catchall(z.unknown());


export const HandlerRegisterRequestSchema = z.object({
  "email": z.string(),
  "password": z.string().min(8),
  "phone": z.string(),
}).catchall(z.unknown());


export const HandlerRegisterResponseSchema = z.object({
  "user": HandlerUserSummarySchema.optional(),
}).catchall(z.unknown());


export const HandlerResetPasswordRequestSchema = z.object({
  "new_password": z.string().min(8),
  "token": z.string(),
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
  "passed_at": z.string().nullable().optional(),
  "ride_id": z.string().optional(),
  "sequence": z.number().int().optional(),
  "snapped_lat": z.number().nullable().optional(),
  "snapped_lng": z.number().nullable().optional(),
  "status": z.enum(["pending", "passed"]).optional(),
  "updated_at": z.string().optional(),
}).catchall(z.unknown());


export const HandlerRideListResponseSchema = z.object({
  "has_more": z.boolean(),
  "next_cursor": z.string().optional(),
  "rides": z.array(ModelRideSchema),
  "stops": z.record(z.string(), z.array(ModelRideStopSchema)),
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


export const HandlerRideReceiptResponseSchema = z.object({
  "receipt": z.object({
  "breakdown": HandlerRideReceiptBreakdownSchema.optional(),
  "cancellation": HandlerRideReceiptCancellationSchema.optional(),
  "currency": z.string().optional(),
  "grade_uplift_pct": z.number().optional(),
  "payment": HandlerRideReceiptPaymentSchema.optional(),
  "region_id": z.string().optional(),
  "surge_multiplier": z.number().optional(),
}).catchall(z.unknown()).optional(),
}).catchall(z.unknown());


export const HandlerRideRequestSchema = z.union([z.object({
  "dropoff_address": z.string().optional(),
  "dropoff_lat": z.number(),
  "dropoff_lng": z.number(),
  "pickup_address": z.string().optional(),
  "pickup_lat": z.number(),
  "pickup_lng": z.number(),
  "stops": z.array(HandlerStopRequestSchema).optional(),
  "vehicle_type": z.string().optional(),
  "payment_method_id": z.string(),
}).catchall(z.unknown()), z.object({
  "dropoff_address": z.string().optional(),
  "dropoff_lat": z.number(),
  "dropoff_lng": z.number(),
  "pickup_address": z.string().optional(),
  "pickup_lat": z.number(),
  "pickup_lng": z.number(),
  "stops": z.array(HandlerStopRequestSchema).optional(),
  "vehicle_type": z.string().optional(),
  "payment_method_type": z.enum(["cash"]),
}).catchall(z.unknown())]);


export const HandlerRideResponseSchema = z.object({
  "ride": ModelRideSchema.optional(),
}).catchall(z.unknown());


export const HandlerRideStopProgressResponseSchema = z.object({
  "ride_id": z.string(),
  "stop": ModelRideStopSchema,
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


export const HandlerSocialLoginRequestSchema = z.object({
  "provider": z.string(),
  "token": z.string(),
}).catchall(z.unknown());


export const HandlerSosRequestSchema = z.object({
  "lat": z.number(),
  "lng": z.number(),
}).catchall(z.unknown());


export const HandlerStubResponseSchema = z.object({
  "message": z.string(),
  "status": z.string(),
}).catchall(z.unknown());


export const HandlerTipRequestSchema = z.object({
  "amount_cents": z.number().int(),
  "payment_method_id": z.string().nullable().optional(),
}).catchall(z.unknown());


export const ModelRideTipSchema = z.object({
  "id": z.string(),
  "ride_id": z.string(),
  "amount_cents": z.number().int(),
  "currency": z.string(),
  "payment_id": z.string().nullable().optional(),
  "created_at": z.string(),
}).catchall(z.unknown());


export const HandlerTipResponseSchema = z.object({
  "tip": ModelRideTipSchema,
}).catchall(z.unknown());


export const HandlerTokenPairSchema = z.object({
  "access_token": z.string().optional(),
  "refresh_token": z.string().optional(),
}).catchall(z.unknown());


export const HandlerUpdateDriverRequestSchema = z.object({
  "expected_version": z.number().int().nullable().optional(),
  "first_name": z.string().optional(),
  "last_name": z.string().optional(),
  "photo_url": z.string().optional(),
}).catchall(z.unknown());


export const HandlerUpdateRidePaymentMethodRequestSchema = z.union([z.object({
  "expected_version": z.number().int().nullable().optional(),
  "payment_method_id": z.string(),
}).catchall(z.unknown()), z.object({
  "expected_version": z.number().int().nullable().optional(),
  "payment_method_type": z.enum(["cash"]),
}).catchall(z.unknown())]);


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


export const HandlerVersionResponseSchema = z.object({
  "commit": z.string().optional(),
  "features": z.record(z.string(), FeaturesFeatureStateSchema).optional(),
  "version": z.string().optional(),
}).catchall(z.unknown());


export const HandlerWaypointRouteRequestSchema = z.object({
  "dropoff_lat": z.number(),
  "dropoff_lng": z.number(),
  "pickup_lat": z.number(),
  "pickup_lng": z.number(),
  "stops": z.array(HandlerStopRequestSchema).optional(),
}).catchall(z.unknown());

/**
 * Ledger-derived earnings. MONEY IS INTEGER CENTS here (1250 = 12.50); ride/estimate amounts are major units while receipts expose integer minor-unit breakdowns only.
 */

export const ClientEarningsSchema = z.object({
  "available_cents": z.number().int(),
  "pending_cents": z.number().int(),
  "cash_pending_cents": z.number().int(),
  "cash_confirmed_cents": z.number().int(),
  "cash_total_cents": z.number().int(),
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
