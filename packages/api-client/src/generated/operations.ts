// GENERATED FILE — DO NOT EDIT.
// Regenerate with: npm run api:generate. Verified by: npm run api:check.

import { z } from 'zod';
import { ApiClientBase, defineOperation } from '../client.js';
import type { ApiClientConfig, CallArgs, OperationDescriptor } from '../client.js';
import * as schemas from './schemas.js';
import type * as types from './types.js';

/** Exact registered paths, keyed by generated method name. Intended for MSW handlers. */
export const API_PATHS = {
  deleteDeviceTokensById: "/api/v1/device-tokens/:token",
  deleteRiderFavoritesById: "/api/v1/rider/favorites/:id",
  deleteRiderMe: "/api/v1/rider/me",
  deleteRiderPaymentMethodsById: "/api/v1/rider/payment-methods/:id",
  getAdminAuditLogs: "/api/v1/admin/audit-logs",
  getAdminAuditLogsExport: "/api/v1/admin/audit-logs/export",
  getAdminCancellationFeePolicies: "/api/v1/admin/cancellation-fee-policies",
  getAdminCancellationReasons: "/api/v1/admin/cancellation-reasons",
  getAdminFeatures: "/api/v1/admin/features",
  getAdminPaymentReconciliations: "/api/v1/admin/payment-reconciliations",
  getAdminPayments: "/api/v1/admin/payments",
  getAdminPaymentsById: "/api/v1/admin/payments/:id",
  getAdminPaymentsOpsReport: "/api/v1/admin/payments/ops-report",
  getAdminPaymentWebhooks: "/api/v1/admin/payment-webhooks",
  getAdminPromotions: "/api/v1/admin/promotions",
  getAdminPromotionsById: "/api/v1/admin/promotions/:id",
  getAdminRides: "/api/v1/admin/rides",
  getAdminRidesById: "/api/v1/admin/rides/:id",
  getAdminUsers: "/api/v1/admin/users",
  getAdminUsersById: "/api/v1/admin/users/:id",
  getDriverMe: "/api/v1/driver/me",
  getDriverMeDocuments: "/api/v1/driver/me/documents",
  getDriverMeEarnings: "/api/v1/driver/me/earnings",
  getDriverMeVehicle: "/api/v1/driver/me/vehicle",
  getDriverRatings: "/api/v1/driver/ratings",
  getDriverRidesById: "/api/v1/driver/rides/:id",
  getDriverRidesByIdCancellationOptions: "/api/v1/driver/rides/:id/cancellation-options",
  getDriverRidesByIdRider: "/api/v1/driver/rides/:id/rider",
  getDriverRidesCurrent: "/api/v1/driver/rides/current",
  getDriverRidesHistory: "/api/v1/driver/rides/history",
  getDriverRidesQueue: "/api/v1/driver/rides/queue",
  getDriversByIdLocation: "/api/v1/drivers/:id/location",
  getEstimatesEta: "/api/v1/estimates/eta",
  getGeoEta: "/api/v1/geo/eta",
  getGeoIsochrone: "/api/v1/geo/isochrone",
  getGeoNearbyDrivers: "/api/v1/geo/nearby-drivers",
  getHealth: "/health",
  getHealthReady: "/health/ready",
  getHeatmap: "/api/v1/heatmap",
  getNavigationRoute: "/api/v1/navigation/route",
  getPaymentsById: "/api/v1/payments/:id",
  getPlacesAutocomplete: "/api/v1/places/autocomplete",
  getPlacesDetails: "/api/v1/places/details",
  getPlacesGeocode: "/api/v1/places/geocode",
  getPromotions: "/api/v1/promotions",
  getRiderFavorites: "/api/v1/rider/favorites",
  getRiderMe: "/api/v1/rider/me",
  getRiderMePreferences: "/api/v1/rider/me/preferences",
  getRiderPaymentMethods: "/api/v1/rider/payment-methods",
  getRiderRatings: "/api/v1/rider/ratings",
  getRidesById: "/api/v1/rides/:id",
  getRidesByIdCancellationOptions: "/api/v1/rides/:id/cancellation-options",
  getRidesByIdPayment: "/api/v1/rides/:id/payment",
  getRidesByIdReceipt: "/api/v1/rides/:id/receipt",
  getRidesCurrent: "/api/v1/rides/current",
  getRidesHistory: "/api/v1/rides/history",
  getVersion: "/api/v1/version",
  getWs: "/ws",
  patchAdminPaymentsByIdDisputesById: "/api/v1/admin/payments/:id/disputes/:disputeId",
  patchAdminUsersByIdStatus: "/api/v1/admin/users/:id/status",
  patchAdminUsersByIdVerification: "/api/v1/admin/users/:id/verification",
  postAdminCancellationFeePolicies: "/api/v1/admin/cancellation-fee-policies",
  postAdminCancellationFeePoliciesByIdArchive: "/api/v1/admin/cancellation-fee-policies/:id/archive",
  postAdminCancellationReasons: "/api/v1/admin/cancellation-reasons",
  postAdminCancellationReasonsByIdArchive: "/api/v1/admin/cancellation-reasons/:id/archive",
  postAdminCancellationReasonsVersions: "/api/v1/admin/cancellation-reasons/versions",
  postAdminPaymentsByIdDisputes: "/api/v1/admin/payments/:id/disputes",
  postAdminPaymentsByIdRefunds: "/api/v1/admin/payments/:id/refunds",
  postAdminPaymentsReconciliation: "/api/v1/admin/payments/reconciliation",
  postAdminPromotions: "/api/v1/admin/promotions",
  postAdminPromotionsByIdArchive: "/api/v1/admin/promotions/:id/archive",
  postAdminRidesByIdCancel: "/api/v1/admin/rides/:id/cancel",
  postAdminRidesByIdStatus: "/api/v1/admin/rides/:id/status",
  postAuthForgotPassword: "/api/v1/auth/forgot-password",
  postAuthLogin: "/api/v1/auth/login",
  postAuthLogout: "/api/v1/auth/logout",
  postAuthRefresh: "/api/v1/auth/refresh",
  postAuthRegister: "/api/v1/auth/register",
  postAuthResetPassword: "/api/v1/auth/reset-password",
  postAuthSocial: "/api/v1/auth/social",
  postAuthVerifyEmail: "/api/v1/auth/verify-email",
  postAuthVerifyPhone: "/api/v1/auth/verify-phone",
  postDeviceTokens: "/api/v1/device-tokens",
  postDriverEarningsWithdraw: "/api/v1/driver/earnings/withdraw",
  postDriverMeDocuments: "/api/v1/driver/me/documents",
  postDriverRegister: "/api/v1/driver/register",
  postDriverRidesByIdAccept: "/api/v1/driver/rides/:id/accept",
  postDriverRidesByIdCancel: "/api/v1/driver/rides/:id/cancel",
  postDriverRidesByIdDecline: "/api/v1/driver/rides/:id/decline",
  postDriverRidesByIdPaymentReceived: "/api/v1/driver/rides/:id/payment/received",
  postDriverRidesByIdRate: "/api/v1/driver/rides/:id/rate",
  postDriverRidesByIdStopsByIdPass: "/api/v1/driver/rides/:id/stops/:sequence/pass",
  postEstimatesPrice: "/api/v1/estimates/price",
  postFeedback: "/api/v1/feedback",
  postNavigationRoute: "/api/v1/navigation/route",
  postPaymentsWebhooksById: "/api/v1/payments/webhooks/:provider",
  postPromotionsApply: "/api/v1/promotions/apply",
  postRiderFavorites: "/api/v1/rider/favorites",
  postRiderPaymentMethods: "/api/v1/rider/payment-methods",
  postRides: "/api/v1/rides",
  postRidesByIdCancel: "/api/v1/rides/:id/cancel",
  postRidesByIdCancellationFeeAttempts: "/api/v1/rides/:id/cancellation-fee/attempts",
  postRidesByIdPaymentAttempts: "/api/v1/rides/:id/payment/attempts",
  postRidesByIdPaymentCashReport: "/api/v1/rides/:id/payment/cash-report",
  postRidesByIdRate: "/api/v1/rides/:id/rate",
  postRidesByIdTip: "/api/v1/rides/:id/tip",
  postSos: "/api/v1/sos",
  putAdminPromotionsById: "/api/v1/admin/promotions/:id",
  putDriverMe: "/api/v1/driver/me",
  putDriverMeStatus: "/api/v1/driver/me/status",
  putDriverMeVehicle: "/api/v1/driver/me/vehicle",
  putDriverRidesByIdStatus: "/api/v1/driver/rides/:id/status",
  putGeoDriverLocation: "/api/v1/geo/driver/location",
  putGeoDriverLocationBatch: "/api/v1/geo/driver/location/batch",
  putGeoRiderLocation: "/api/v1/geo/rider/location",
  putRiderMe: "/api/v1/rider/me",
  putRiderMePreferences: "/api/v1/rider/me/preferences",
  putRiderMeStatus: "/api/v1/rider/me/status",
  putRiderPaymentMethodsByIdDefault: "/api/v1/rider/payment-methods/:id/default",
  putRidesByIdDestination: "/api/v1/rides/:id/destination",
  putRidesByIdPayment: "/api/v1/rides/:id/payment",
} as const;

export const OPERATIONS = {
  /** DELETE /api/v1/device-tokens/{token} — spec operationId: deleteDevice-tokens-ByID */
  deleteDeviceTokensById: defineOperation({
    id: "deleteDeviceTokensById",
    specOperationId: "deleteDevice-tokens-ByID",
    method: "DELETE",
    path: "/api/v1/device-tokens/:token",
    successStatuses: [204],
    errorStatuses: [401, 500],
    auth: true,
    response: z.unknown(),
  }),
  /** DELETE /api/v1/rider/favorites/{id} — spec operationId: deleteRider-favorites-ByID */
  deleteRiderFavoritesById: defineOperation({
    id: "deleteRiderFavoritesById",
    specOperationId: "deleteRider-favorites-ByID",
    method: "DELETE",
    path: "/api/v1/rider/favorites/:id",
    successStatuses: [200],
    errorStatuses: [401, 403, 404, 409, 422, 500],
    auth: true,
    response: schemas.HandlerMessageResponseSchema,
  }),
  /** DELETE /api/v1/rider/me — spec operationId: deleteRider-me */
  deleteRiderMe: defineOperation({
    id: "deleteRiderMe",
    specOperationId: "deleteRider-me",
    method: "DELETE",
    path: "/api/v1/rider/me",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerMessageResponseSchema,
  }),
  /** DELETE /api/v1/rider/payment-methods/{id} — spec operationId: deleteRider-payment-methods-ByID */
  deleteRiderPaymentMethodsById: defineOperation({
    id: "deleteRiderPaymentMethodsById",
    specOperationId: "deleteRider-payment-methods-ByID",
    method: "DELETE",
    path: "/api/v1/rider/payment-methods/:id",
    successStatuses: [200],
    errorStatuses: [401, 403, 404, 409, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    response: schemas.HandlerMessageResponseSchema,
  }),
  /** GET /api/v1/admin/audit-logs — spec operationId: getAdmin-audit-logs */
  getAdminAuditLogs: defineOperation({
    id: "getAdminAuditLogs",
    specOperationId: "getAdmin-audit-logs",
    method: "GET",
    path: "/api/v1/admin/audit-logs",
    successStatuses: [200],
    errorStatuses: [401, 403, 422, 500],
    auth: true,
    response: schemas.HandlerAuditLogListResponseSchema,
  }),
  /** GET /api/v1/admin/audit-logs/export — spec operationId: getAdmin-audit-logs-export */
  getAdminAuditLogsExport: defineOperation({
    id: "getAdminAuditLogsExport",
    specOperationId: "getAdmin-audit-logs-export",
    method: "GET",
    path: "/api/v1/admin/audit-logs/export",
    successStatuses: [200],
    errorStatuses: [401, 403, 422, 500],
    auth: true,
    response: z.string(),
  }),
  /** GET /api/v1/admin/cancellation-fee-policies — spec operationId: getAdmin-cancellation-fee-policies */
  getAdminCancellationFeePolicies: defineOperation({
    id: "getAdminCancellationFeePolicies",
    specOperationId: "getAdmin-cancellation-fee-policies",
    method: "GET",
    path: "/api/v1/admin/cancellation-fee-policies",
    successStatuses: [200],
    errorStatuses: [401, 403, 422, 500],
    auth: true,
    response: schemas.HandlerAdminCancellationFeePolicyListResponseSchema,
  }),
  /** GET /api/v1/admin/cancellation-reasons — spec operationId: getAdmin-cancellation-reasons */
  getAdminCancellationReasons: defineOperation({
    id: "getAdminCancellationReasons",
    specOperationId: "getAdmin-cancellation-reasons",
    method: "GET",
    path: "/api/v1/admin/cancellation-reasons",
    successStatuses: [200],
    errorStatuses: [401, 403, 422, 500],
    auth: true,
    response: schemas.HandlerAdminCancellationReasonListResponseSchema,
  }),
  /** GET /api/v1/admin/features — spec operationId: getAdmin-features */
  getAdminFeatures: defineOperation({
    id: "getAdminFeatures",
    specOperationId: "getAdmin-features",
    method: "GET",
    path: "/api/v1/admin/features",
    successStatuses: [200],
    errorStatuses: [401, 403],
    auth: true,
    response: schemas.HandlerAdminFeaturesResponseSchema,
  }),
  /** GET /api/v1/admin/payment-reconciliations — spec operationId: getAdmin-payment-reconciliations */
  getAdminPaymentReconciliations: defineOperation({
    id: "getAdminPaymentReconciliations",
    specOperationId: "getAdmin-payment-reconciliations",
    method: "GET",
    path: "/api/v1/admin/payment-reconciliations",
    successStatuses: [200],
    errorStatuses: [401, 403, 422, 500],
    auth: true,
    response: schemas.HandlerAdminReconciliationListResponseSchema,
  }),
  /** GET /api/v1/admin/payments — spec operationId: getAdmin-payments */
  getAdminPayments: defineOperation({
    id: "getAdminPayments",
    specOperationId: "getAdmin-payments",
    method: "GET",
    path: "/api/v1/admin/payments",
    successStatuses: [200],
    errorStatuses: [401, 403, 422, 500],
    auth: true,
    response: schemas.HandlerAdminPaymentListResponseSchema,
  }),
  /** GET /api/v1/admin/payments/{id} — spec operationId: getAdmin-payments-ByID */
  getAdminPaymentsById: defineOperation({
    id: "getAdminPaymentsById",
    specOperationId: "getAdmin-payments-ByID",
    method: "GET",
    path: "/api/v1/admin/payments/:id",
    successStatuses: [200],
    errorStatuses: [401, 403, 404, 422, 500],
    auth: true,
    response: schemas.HandlerPaymentDetailResponseSchema,
  }),
  /** GET /api/v1/admin/payments/ops-report — spec operationId: getAdmin-payments-ops-report */
  getAdminPaymentsOpsReport: defineOperation({
    id: "getAdminPaymentsOpsReport",
    specOperationId: "getAdmin-payments-ops-report",
    method: "GET",
    path: "/api/v1/admin/payments/ops-report",
    successStatuses: [200],
    errorStatuses: [401, 403, 500],
    auth: true,
    response: schemas.HandlerPaymentOpsReportResponseSchema,
  }),
  /** GET /api/v1/admin/payment-webhooks — spec operationId: getAdmin-payment-webhooks */
  getAdminPaymentWebhooks: defineOperation({
    id: "getAdminPaymentWebhooks",
    specOperationId: "getAdmin-payment-webhooks",
    method: "GET",
    path: "/api/v1/admin/payment-webhooks",
    successStatuses: [200],
    errorStatuses: [401, 403, 422, 500],
    auth: true,
    response: schemas.HandlerAdminWebhookListResponseSchema,
  }),
  /** GET /api/v1/admin/promotions — spec operationId: getAdmin-promotions */
  getAdminPromotions: defineOperation({
    id: "getAdminPromotions",
    specOperationId: "getAdmin-promotions",
    method: "GET",
    path: "/api/v1/admin/promotions",
    successStatuses: [200],
    errorStatuses: [401, 403, 422, 500],
    auth: true,
    response: schemas.HandlerAdminPromotionListResponseSchema,
  }),
  /** GET /api/v1/admin/promotions/{id} — spec operationId: getAdmin-promotions-ByID */
  getAdminPromotionsById: defineOperation({
    id: "getAdminPromotionsById",
    specOperationId: "getAdmin-promotions-ByID",
    method: "GET",
    path: "/api/v1/admin/promotions/:id",
    successStatuses: [200],
    errorStatuses: [401, 403, 404, 422, 500],
    auth: true,
    response: schemas.HandlerAdminPromotionResponseSchema,
  }),
  /** GET /api/v1/admin/rides — spec operationId: getAdmin-rides */
  getAdminRides: defineOperation({
    id: "getAdminRides",
    specOperationId: "getAdmin-rides",
    method: "GET",
    path: "/api/v1/admin/rides",
    successStatuses: [200],
    errorStatuses: [401, 403, 422, 500],
    auth: true,
    response: schemas.HandlerAdminRideListResponseSchema,
  }),
  /** GET /api/v1/admin/rides/{id} — spec operationId: getAdmin-rides-ByID */
  getAdminRidesById: defineOperation({
    id: "getAdminRidesById",
    specOperationId: "getAdmin-rides-ByID",
    method: "GET",
    path: "/api/v1/admin/rides/:id",
    successStatuses: [200],
    errorStatuses: [401, 403, 404, 422, 500],
    auth: true,
    response: schemas.HandlerAdminRideDetailResponseSchema,
  }),
  /** GET /api/v1/admin/users — spec operationId: getAdmin-users */
  getAdminUsers: defineOperation({
    id: "getAdminUsers",
    specOperationId: "getAdmin-users",
    method: "GET",
    path: "/api/v1/admin/users",
    successStatuses: [200],
    errorStatuses: [401, 403, 422, 500],
    auth: true,
    response: schemas.HandlerAdminUserListResponseSchema,
  }),
  /** GET /api/v1/admin/users/{id} — spec operationId: getAdmin-users-ByID */
  getAdminUsersById: defineOperation({
    id: "getAdminUsersById",
    specOperationId: "getAdmin-users-ByID",
    method: "GET",
    path: "/api/v1/admin/users/:id",
    successStatuses: [200],
    errorStatuses: [401, 403, 404, 422, 500],
    auth: true,
    response: schemas.HandlerAdminUserResponseSchema,
  }),
  /** GET /api/v1/driver/me — spec operationId: getDriver-me */
  getDriverMe: defineOperation({
    id: "getDriverMe",
    specOperationId: "getDriver-me",
    method: "GET",
    path: "/api/v1/driver/me",
    successStatuses: [200],
    errorStatuses: [401, 404],
    auth: true,
    response: schemas.HandlerDriverResponseSchema,
  }),
  /** GET /api/v1/driver/me/documents — spec operationId: getDriver-me-documents */
  getDriverMeDocuments: defineOperation({
    id: "getDriverMeDocuments",
    specOperationId: "getDriver-me-documents",
    method: "GET",
    path: "/api/v1/driver/me/documents",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerStubResponseSchema,
  }),
  /** GET /api/v1/driver/me/earnings — spec operationId: getDriver-me-earnings */
  getDriverMeEarnings: defineOperation({
    id: "getDriverMeEarnings",
    specOperationId: "getDriver-me-earnings",
    method: "GET",
    path: "/api/v1/driver/me/earnings",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.ClientEarningsSummarySchema,
  }),
  /** GET /api/v1/driver/me/vehicle — spec operationId: getDriver-me-vehicle */
  getDriverMeVehicle: defineOperation({
    id: "getDriverMeVehicle",
    specOperationId: "getDriver-me-vehicle",
    method: "GET",
    path: "/api/v1/driver/me/vehicle",
    successStatuses: [200],
    errorStatuses: [401, 403, 404, 500],
    auth: true,
    response: schemas.HandlerDriverVehicleResponseSchema,
  }),
  /** GET /api/v1/driver/ratings — spec operationId: getDriver-ratings */
  getDriverRatings: defineOperation({
    id: "getDriverRatings",
    specOperationId: "getDriver-ratings",
    method: "GET",
    path: "/api/v1/driver/ratings",
    successStatuses: [200],
    errorStatuses: [401, 422, 500],
    auth: true,
    response: schemas.HandlerRatingListResponseSchema,
  }),
  /** GET /api/v1/driver/rides/{id} — spec operationId: getDriver-rides-ByID */
  getDriverRidesById: defineOperation({
    id: "getDriverRidesById",
    specOperationId: "getDriver-rides-ByID",
    method: "GET",
    path: "/api/v1/driver/rides/:id",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerRideWithStopsResponseSchema,
  }),
  /** GET /api/v1/driver/rides/{id}/cancellation-options — spec operationId: getDriver-rides-ByID-cancellation-options */
  getDriverRidesByIdCancellationOptions: defineOperation({
    id: "getDriverRidesByIdCancellationOptions",
    specOperationId: "getDriver-rides-ByID-cancellation-options",
    method: "GET",
    path: "/api/v1/driver/rides/:id/cancellation-options",
    successStatuses: [200],
    errorStatuses: [401, 404, 422, 500],
    auth: true,
    response: schemas.HandlerCancellationOptionsResponseSchema,
  }),
  /** GET /api/v1/driver/rides/{id}/rider — spec operationId: getDriver-rides-ByID-rider */
  getDriverRidesByIdRider: defineOperation({
    id: "getDriverRidesByIdRider",
    specOperationId: "getDriver-rides-ByID-rider",
    method: "GET",
    path: "/api/v1/driver/rides/:id/rider",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerDriverRiderInfoResponseSchema,
  }),
  /** GET /api/v1/driver/rides/current — spec operationId: getDriver-rides-current */
  getDriverRidesCurrent: defineOperation({
    id: "getDriverRidesCurrent",
    specOperationId: "getDriver-rides-current",
    method: "GET",
    path: "/api/v1/driver/rides/current",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerRideWithStopsResponseSchema,
  }),
  /** GET /api/v1/driver/rides/history — spec operationId: getDriver-rides-history */
  getDriverRidesHistory: defineOperation({
    id: "getDriverRidesHistory",
    specOperationId: "getDriver-rides-history",
    method: "GET",
    path: "/api/v1/driver/rides/history",
    successStatuses: [200],
    errorStatuses: [401, 422, 500],
    auth: true,
    response: schemas.HandlerRideListResponseSchema,
  }),
  /** GET /api/v1/driver/rides/queue — spec operationId: getDriver-rides-queue */
  getDriverRidesQueue: defineOperation({
    id: "getDriverRidesQueue",
    specOperationId: "getDriver-rides-queue",
    method: "GET",
    path: "/api/v1/driver/rides/queue",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerQueueResponseSchema,
  }),
  /** GET /api/v1/drivers/{id}/location — spec operationId: getDrivers-ByID-location */
  getDriversByIdLocation: defineOperation({
    id: "getDriversByIdLocation",
    specOperationId: "getDrivers-ByID-location",
    method: "GET",
    path: "/api/v1/drivers/:id/location",
    successStatuses: [200],
    errorStatuses: [401, 404],
    auth: true,
    response: schemas.HandlerDriverLocationResponseSchema,
  }),
  /** GET /api/v1/estimates/eta — spec operationId: getEstimates-eta */
  getEstimatesEta: defineOperation({
    id: "getEstimatesEta",
    specOperationId: "getEstimates-eta",
    method: "GET",
    path: "/api/v1/estimates/eta",
    successStatuses: [200],
    errorStatuses: [401, 422, 500],
    auth: true,
    response: schemas.HandlerEstimatesETAResponseSchema,
  }),
  /** GET /api/v1/geo/eta — spec operationId: getGeo-eta */
  getGeoEta: defineOperation({
    id: "getGeoEta",
    specOperationId: "getGeo-eta",
    method: "GET",
    path: "/api/v1/geo/eta",
    successStatuses: [200],
    errorStatuses: [401, 422, 500],
    auth: true,
    response: schemas.HandlerEstimatesETAResponseSchema,
  }),
  /** GET /api/v1/geo/isochrone — spec operationId: getGeo-isochrone */
  getGeoIsochrone: defineOperation({
    id: "getGeoIsochrone",
    specOperationId: "getGeo-isochrone",
    method: "GET",
    path: "/api/v1/geo/isochrone",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerStubResponseSchema,
  }),
  /** GET /api/v1/geo/nearby-drivers — spec operationId: getGeo-nearby-drivers */
  getGeoNearbyDrivers: defineOperation({
    id: "getGeoNearbyDrivers",
    specOperationId: "getGeo-nearby-drivers",
    method: "GET",
    path: "/api/v1/geo/nearby-drivers",
    successStatuses: [200],
    errorStatuses: [401, 422, 500],
    auth: true,
    response: schemas.HandlerNearbyDriversResponseSchema,
  }),
  /** GET /health — spec operationId: getHealth */
  getHealth: defineOperation({
    id: "getHealth",
    specOperationId: "getHealth",
    method: "GET",
    path: "/health",
    successStatuses: [200],
    errorStatuses: [],
    auth: false,
    response: schemas.HandlerHealthResponseSchema,
  }),
  /** GET /health/ready — spec operationId: getHealth-ready */
  getHealthReady: defineOperation({
    id: "getHealthReady",
    specOperationId: "getHealth-ready",
    method: "GET",
    path: "/health/ready",
    successStatuses: [200],
    errorStatuses: [503],
    auth: false,
    response: schemas.HandlerReadinessResponseSchema,
  }),
  /** GET /api/v1/heatmap — spec operationId: getHeatmap */
  getHeatmap: defineOperation({
    id: "getHeatmap",
    specOperationId: "getHeatmap",
    method: "GET",
    path: "/api/v1/heatmap",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerHeatmapResponseSchema,
  }),
  /** GET /api/v1/navigation/route — spec operationId: getNavigation-route */
  getNavigationRoute: defineOperation({
    id: "getNavigationRoute",
    specOperationId: "getNavigation-route",
    method: "GET",
    path: "/api/v1/navigation/route",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerNavigationRouteResponseSchema,
  }),
  /** GET /api/v1/payments/{id} — spec operationId: getPayments-ByID */
  getPaymentsById: defineOperation({
    id: "getPaymentsById",
    specOperationId: "getPayments-ByID",
    method: "GET",
    path: "/api/v1/payments/:id",
    successStatuses: [200],
    errorStatuses: [401, 403, 404, 422, 500],
    auth: true,
    response: schemas.HandlerPaymentDetailResponseSchema,
  }),
  /** GET /api/v1/places/autocomplete — spec operationId: getPlaces-autocomplete */
  getPlacesAutocomplete: defineOperation({
    id: "getPlacesAutocomplete",
    specOperationId: "getPlaces-autocomplete",
    method: "GET",
    path: "/api/v1/places/autocomplete",
    successStatuses: [200],
    errorStatuses: [401, 422, 500],
    auth: true,
    response: schemas.HandlerPlacesResponseSchema,
  }),
  /** GET /api/v1/places/details — spec operationId: getPlaces-details */
  getPlacesDetails: defineOperation({
    id: "getPlacesDetails",
    specOperationId: "getPlaces-details",
    method: "GET",
    path: "/api/v1/places/details",
    successStatuses: [200],
    errorStatuses: [401, 404, 422, 500],
    auth: true,
    response: schemas.HandlerGeocodeResponseSchema,
  }),
  /** GET /api/v1/places/geocode — spec operationId: getPlaces-geocode */
  getPlacesGeocode: defineOperation({
    id: "getPlacesGeocode",
    specOperationId: "getPlaces-geocode",
    method: "GET",
    path: "/api/v1/places/geocode",
    successStatuses: [200],
    errorStatuses: [401, 422, 500],
    auth: true,
    response: schemas.HandlerGeocodeResponseSchema,
  }),
  /** GET /api/v1/promotions — spec operationId: getPromotions */
  getPromotions: defineOperation({
    id: "getPromotions",
    specOperationId: "getPromotions",
    method: "GET",
    path: "/api/v1/promotions",
    successStatuses: [200],
    errorStatuses: [401, 403, 422, 500],
    auth: true,
    response: schemas.HandlerPromotionsResponseSchema,
  }),
  /** GET /api/v1/rider/favorites — spec operationId: getRider-favorites */
  getRiderFavorites: defineOperation({
    id: "getRiderFavorites",
    specOperationId: "getRider-favorites",
    method: "GET",
    path: "/api/v1/rider/favorites",
    successStatuses: [200],
    errorStatuses: [401, 403, 500],
    auth: true,
    response: schemas.HandlerFavoriteListResponseSchema,
  }),
  /** GET /api/v1/rider/me — spec operationId: getRider-me */
  getRiderMe: defineOperation({
    id: "getRiderMe",
    specOperationId: "getRider-me",
    method: "GET",
    path: "/api/v1/rider/me",
    successStatuses: [200],
    errorStatuses: [401, 404],
    auth: true,
    response: schemas.HandlerRiderProfileResponseSchema,
  }),
  /** GET /api/v1/rider/me/preferences — spec operationId: getRider-me-preferences */
  getRiderMePreferences: defineOperation({
    id: "getRiderMePreferences",
    specOperationId: "getRider-me-preferences",
    method: "GET",
    path: "/api/v1/rider/me/preferences",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerPreferencesResponseSchema,
  }),
  /** GET /api/v1/rider/payment-methods — spec operationId: getRider-payment-methods */
  getRiderPaymentMethods: defineOperation({
    id: "getRiderPaymentMethods",
    specOperationId: "getRider-payment-methods",
    method: "GET",
    path: "/api/v1/rider/payment-methods",
    successStatuses: [200],
    errorStatuses: [401, 403, 500],
    auth: true,
    response: schemas.HandlerPaymentMethodListResponseSchema,
  }),
  /** GET /api/v1/rider/ratings — spec operationId: getRider-ratings */
  getRiderRatings: defineOperation({
    id: "getRiderRatings",
    specOperationId: "getRider-ratings",
    method: "GET",
    path: "/api/v1/rider/ratings",
    successStatuses: [200],
    errorStatuses: [401, 422, 500],
    auth: true,
    response: schemas.HandlerRatingListResponseSchema,
  }),
  /** GET /api/v1/rides/{id} — spec operationId: getRides-ByID */
  getRidesById: defineOperation({
    id: "getRidesById",
    specOperationId: "getRides-ByID",
    method: "GET",
    path: "/api/v1/rides/:id",
    successStatuses: [200],
    errorStatuses: [401, 404],
    auth: true,
    response: schemas.HandlerRideWithStopsResponseSchema,
  }),
  /** GET /api/v1/rides/{id}/cancellation-options — spec operationId: getRides-ByID-cancellation-options */
  getRidesByIdCancellationOptions: defineOperation({
    id: "getRidesByIdCancellationOptions",
    specOperationId: "getRides-ByID-cancellation-options",
    method: "GET",
    path: "/api/v1/rides/:id/cancellation-options",
    successStatuses: [200],
    errorStatuses: [401, 404, 422, 500],
    auth: true,
    response: schemas.HandlerCancellationOptionsResponseSchema,
  }),
  /** GET /api/v1/rides/{id}/payment — spec operationId: getRides-ByID-payment */
  getRidesByIdPayment: defineOperation({
    id: "getRidesByIdPayment",
    specOperationId: "getRides-ByID-payment",
    method: "GET",
    path: "/api/v1/rides/:id/payment",
    successStatuses: [200],
    errorStatuses: [401, 403, 404, 422, 500],
    auth: true,
    response: schemas.HandlerPaymentDetailResponseSchema,
  }),
  /** GET /api/v1/rides/{id}/receipt — spec operationId: getRides-ByID-receipt */
  getRidesByIdReceipt: defineOperation({
    id: "getRidesByIdReceipt",
    specOperationId: "getRides-ByID-receipt",
    method: "GET",
    path: "/api/v1/rides/:id/receipt",
    successStatuses: [200],
    errorStatuses: [401, 404, 500],
    auth: true,
    response: schemas.HandlerRideReceiptResponseSchema,
  }),
  /** GET /api/v1/rides/current — spec operationId: getRides-current */
  getRidesCurrent: defineOperation({
    id: "getRidesCurrent",
    specOperationId: "getRides-current",
    method: "GET",
    path: "/api/v1/rides/current",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerRideWithStopsResponseSchema,
  }),
  /** GET /api/v1/rides/history — spec operationId: getRides-history */
  getRidesHistory: defineOperation({
    id: "getRidesHistory",
    specOperationId: "getRides-history",
    method: "GET",
    path: "/api/v1/rides/history",
    successStatuses: [200],
    errorStatuses: [401, 422, 500],
    auth: true,
    response: schemas.HandlerRideListResponseSchema,
  }),
  /** GET /api/v1/version — spec operationId: getVersion */
  getVersion: defineOperation({
    id: "getVersion",
    specOperationId: "getVersion",
    method: "GET",
    path: "/api/v1/version",
    successStatuses: [200],
    errorStatuses: [500],
    auth: false,
    response: schemas.HandlerVersionResponseSchema,
  }),
  /** GET /ws — spec operationId: getWs */
  getWs: defineOperation({
    id: "getWs",
    specOperationId: "getWs",
    method: "GET",
    path: "/ws",
    successStatuses: [],
    errorStatuses: [],
    auth: true,
    response: z.unknown(),
  }),
  /** PATCH /api/v1/admin/payments/{id}/disputes/{disputeId} — spec operationId: patchAdmin-payments-ByID-disputes-ByID */
  patchAdminPaymentsByIdDisputesById: defineOperation({
    id: "patchAdminPaymentsByIdDisputesById",
    specOperationId: "patchAdmin-payments-ByID-disputes-ByID",
    method: "PATCH",
    path: "/api/v1/admin/payments/:id/disputes/:disputeId",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerResolvePaymentDisputeRequestSchema,
    response: schemas.HandlerPaymentDisputeResponseSchema,
  }),
  /** PATCH /api/v1/admin/users/{id}/status — spec operationId: patchAdmin-users-ByID-status */
  patchAdminUsersByIdStatus: defineOperation({
    id: "patchAdminUsersByIdStatus",
    specOperationId: "patchAdmin-users-ByID-status",
    method: "PATCH",
    path: "/api/v1/admin/users/:id/status",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerAdminUserStatusRequestSchema,
    response: schemas.HandlerAdminUserResponseSchema,
  }),
  /** PATCH /api/v1/admin/users/{id}/verification — spec operationId: patchAdmin-users-ByID-verification */
  patchAdminUsersByIdVerification: defineOperation({
    id: "patchAdminUsersByIdVerification",
    specOperationId: "patchAdmin-users-ByID-verification",
    method: "PATCH",
    path: "/api/v1/admin/users/:id/verification",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerAdminUserVerificationRequestSchema,
    response: schemas.HandlerAdminUserResponseSchema,
  }),
  /** POST /api/v1/admin/cancellation-fee-policies — spec operationId: postAdmin-cancellation-fee-policies */
  postAdminCancellationFeePolicies: defineOperation({
    id: "postAdminCancellationFeePolicies",
    specOperationId: "postAdmin-cancellation-fee-policies",
    method: "POST",
    path: "/api/v1/admin/cancellation-fee-policies",
    successStatuses: [201],
    errorStatuses: [400, 401, 403, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerAdminCancellationFeePolicyRequestSchema,
    response: schemas.HandlerAdminCancellationFeePolicyResponseSchema,
  }),
  /** POST /api/v1/admin/cancellation-fee-policies/{id}/archive — spec operationId: postAdmin-cancellation-fee-policies-ByID-archive */
  postAdminCancellationFeePoliciesByIdArchive: defineOperation({
    id: "postAdminCancellationFeePoliciesByIdArchive",
    specOperationId: "postAdmin-cancellation-fee-policies-ByID-archive",
    method: "POST",
    path: "/api/v1/admin/cancellation-fee-policies/:id/archive",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerAdminArchiveRequestSchema,
    response: schemas.HandlerAdminCancellationFeePolicyResponseSchema,
  }),
  /** POST /api/v1/admin/cancellation-reasons — spec operationId: postAdmin-cancellation-reasons */
  postAdminCancellationReasons: defineOperation({
    id: "postAdminCancellationReasons",
    specOperationId: "postAdmin-cancellation-reasons",
    method: "POST",
    path: "/api/v1/admin/cancellation-reasons",
    successStatuses: [201],
    errorStatuses: [400, 401, 403, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerAdminCancellationReasonRequestSchema,
    response: schemas.HandlerAdminCancellationReasonResponseSchema,
  }),
  /** POST /api/v1/admin/cancellation-reasons/{id}/archive — spec operationId: postAdmin-cancellation-reasons-ByID-archive */
  postAdminCancellationReasonsByIdArchive: defineOperation({
    id: "postAdminCancellationReasonsByIdArchive",
    specOperationId: "postAdmin-cancellation-reasons-ByID-archive",
    method: "POST",
    path: "/api/v1/admin/cancellation-reasons/:id/archive",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerAdminArchiveRequestSchema,
    response: schemas.HandlerAdminCancellationReasonResponseSchema,
  }),
  /** POST /api/v1/admin/cancellation-reasons/versions — spec operationId: postAdmin-cancellation-reasons-versions */
  postAdminCancellationReasonsVersions: defineOperation({
    id: "postAdminCancellationReasonsVersions",
    specOperationId: "postAdmin-cancellation-reasons-versions",
    method: "POST",
    path: "/api/v1/admin/cancellation-reasons/versions",
    successStatuses: [201],
    errorStatuses: [400, 401, 403, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerAdminCancellationReasonRequestSchema,
    response: schemas.HandlerAdminCancellationReasonResponseSchema,
  }),
  /** POST /api/v1/admin/payments/{id}/disputes — spec operationId: postAdmin-payments-ByID-disputes */
  postAdminPaymentsByIdDisputes: defineOperation({
    id: "postAdminPaymentsByIdDisputes",
    specOperationId: "postAdmin-payments-ByID-disputes",
    method: "POST",
    path: "/api/v1/admin/payments/:id/disputes",
    successStatuses: [200, 201],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerPaymentDisputeRequestSchema,
    response: schemas.HandlerPaymentDisputeResponseSchema,
  }),
  /** POST /api/v1/admin/payments/{id}/refunds — spec operationId: postAdmin-payments-ByID-refunds */
  postAdminPaymentsByIdRefunds: defineOperation({
    id: "postAdminPaymentsByIdRefunds",
    specOperationId: "postAdmin-payments-ByID-refunds",
    method: "POST",
    path: "/api/v1/admin/payments/:id/refunds",
    successStatuses: [200, 201],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerPaymentRefundRequestSchema,
    response: schemas.HandlerPaymentRefundResponseSchema,
  }),
  /** POST /api/v1/admin/payments/reconciliation — spec operationId: postAdmin-payments-reconciliation */
  postAdminPaymentsReconciliation: defineOperation({
    id: "postAdminPaymentsReconciliation",
    specOperationId: "postAdmin-payments-reconciliation",
    method: "POST",
    path: "/api/v1/admin/payments/reconciliation",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerPaymentReconcileRequestSchema,
    response: schemas.HandlerPaymentReconcileResponseSchema,
  }),
  /** POST /api/v1/admin/promotions — spec operationId: postAdmin-promotions */
  postAdminPromotions: defineOperation({
    id: "postAdminPromotions",
    specOperationId: "postAdmin-promotions",
    method: "POST",
    path: "/api/v1/admin/promotions",
    successStatuses: [201],
    errorStatuses: [400, 401, 403, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerAdminPromotionRequestSchema,
    response: schemas.HandlerAdminPromotionResponseSchema,
  }),
  /** POST /api/v1/admin/promotions/{id}/archive — spec operationId: postAdmin-promotions-ByID-archive */
  postAdminPromotionsByIdArchive: defineOperation({
    id: "postAdminPromotionsByIdArchive",
    specOperationId: "postAdmin-promotions-ByID-archive",
    method: "POST",
    path: "/api/v1/admin/promotions/:id/archive",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerAdminArchiveRequestSchema,
    response: schemas.HandlerAdminPromotionResponseSchema,
  }),
  /** POST /api/v1/admin/rides/{id}/cancel — spec operationId: postAdmin-rides-ByID-cancel */
  postAdminRidesByIdCancel: defineOperation({
    id: "postAdminRidesByIdCancel",
    specOperationId: "postAdmin-rides-ByID-cancel",
    method: "POST",
    path: "/api/v1/admin/rides/:id/cancel",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerAdminRideCancelRequestSchema,
    response: schemas.HandlerAdminRideResponseSchema,
  }),
  /** POST /api/v1/admin/rides/{id}/status — spec operationId: postAdmin-rides-ByID-status */
  postAdminRidesByIdStatus: defineOperation({
    id: "postAdminRidesByIdStatus",
    specOperationId: "postAdmin-rides-ByID-status",
    method: "POST",
    path: "/api/v1/admin/rides/:id/status",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerAdminRideStatusRequestSchema,
    response: schemas.HandlerAdminRideResponseSchema,
  }),
  /** POST /api/v1/auth/forgot-password — spec operationId: postAuth-forgot-password */
  postAuthForgotPassword: defineOperation({
    id: "postAuthForgotPassword",
    specOperationId: "postAuth-forgot-password",
    method: "POST",
    path: "/api/v1/auth/forgot-password",
    successStatuses: [200],
    errorStatuses: [422, 500],
    auth: false,
    requestBodySchema: schemas.HandlerForgotPasswordRequestSchema,
    response: schemas.HandlerMessageResponseSchema,
  }),
  /** POST /api/v1/auth/login — spec operationId: postAuth-login */
  postAuthLogin: defineOperation({
    id: "postAuthLogin",
    specOperationId: "postAuth-login",
    method: "POST",
    path: "/api/v1/auth/login",
    successStatuses: [200],
    errorStatuses: [401, 422],
    auth: false,
    requestBodySchema: schemas.HandlerLoginRequestSchema,
    response: schemas.HandlerLoginResponseSchema,
  }),
  /** POST /api/v1/auth/logout — spec operationId: postAuth-logout */
  postAuthLogout: defineOperation({
    id: "postAuthLogout",
    specOperationId: "postAuth-logout",
    method: "POST",
    path: "/api/v1/auth/logout",
    successStatuses: [200],
    errorStatuses: [401, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerLogoutRequestSchema,
    response: schemas.HandlerMessageResponseSchema,
  }),
  /** POST /api/v1/auth/refresh — spec operationId: postAuth-refresh */
  postAuthRefresh: defineOperation({
    id: "postAuthRefresh",
    specOperationId: "postAuth-refresh",
    method: "POST",
    path: "/api/v1/auth/refresh",
    successStatuses: [200],
    errorStatuses: [401, 422],
    auth: false,
    requestBodySchema: schemas.HandlerRefreshRequestSchema,
    response: schemas.HandlerTokenPairSchema,
  }),
  /** POST /api/v1/auth/register — spec operationId: postAuth-register */
  postAuthRegister: defineOperation({
    id: "postAuthRegister",
    specOperationId: "postAuth-register",
    method: "POST",
    path: "/api/v1/auth/register",
    successStatuses: [201],
    errorStatuses: [409, 422],
    auth: false,
    requestBodySchema: schemas.HandlerRegisterRequestSchema,
    response: schemas.HandlerRegisterResponseSchema,
  }),
  /** POST /api/v1/auth/reset-password — spec operationId: postAuth-reset-password */
  postAuthResetPassword: defineOperation({
    id: "postAuthResetPassword",
    specOperationId: "postAuth-reset-password",
    method: "POST",
    path: "/api/v1/auth/reset-password",
    successStatuses: [200],
    errorStatuses: [400, 422],
    auth: false,
    requestBodySchema: schemas.HandlerResetPasswordRequestSchema,
    response: schemas.HandlerMessageResponseSchema,
  }),
  /** POST /api/v1/auth/social — spec operationId: postAuth-social */
  postAuthSocial: defineOperation({
    id: "postAuthSocial",
    specOperationId: "postAuth-social",
    method: "POST",
    path: "/api/v1/auth/social",
    successStatuses: [200],
    errorStatuses: [401, 403, 422, 503],
    auth: false,
    requestBodySchema: schemas.HandlerSocialLoginRequestSchema,
    response: schemas.HandlerLoginResponseSchema,
  }),
  /** POST /api/v1/auth/verify-email — spec operationId: postAuth-verify-email */
  postAuthVerifyEmail: defineOperation({
    id: "postAuthVerifyEmail",
    specOperationId: "postAuth-verify-email",
    method: "POST",
    path: "/api/v1/auth/verify-email",
    successStatuses: [200],
    errorStatuses: [400, 401, 422],
    auth: true,
    requestBodySchema: schemas.HandlerVerifyCodeRequestSchema,
    response: schemas.HandlerMessageResponseSchema,
  }),
  /** POST /api/v1/auth/verify-phone — spec operationId: postAuth-verify-phone */
  postAuthVerifyPhone: defineOperation({
    id: "postAuthVerifyPhone",
    specOperationId: "postAuth-verify-phone",
    method: "POST",
    path: "/api/v1/auth/verify-phone",
    successStatuses: [200],
    errorStatuses: [400, 401, 422],
    auth: true,
    requestBodySchema: schemas.HandlerVerifyCodeRequestSchema,
    response: schemas.HandlerMessageResponseSchema,
  }),
  /** POST /api/v1/device-tokens — spec operationId: postDevice-tokens */
  postDeviceTokens: defineOperation({
    id: "postDeviceTokens",
    specOperationId: "postDevice-tokens",
    method: "POST",
    path: "/api/v1/device-tokens",
    successStatuses: [201],
    errorStatuses: [401, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerDeviceRegisterRequestSchema,
    response: schemas.HandlerDeviceResponseSchema,
  }),
  /** POST /api/v1/driver/earnings/withdraw — spec operationId: postDriver-earnings-withdraw */
  postDriverEarningsWithdraw: defineOperation({
    id: "postDriverEarningsWithdraw",
    specOperationId: "postDriver-earnings-withdraw",
    method: "POST",
    path: "/api/v1/driver/earnings/withdraw",
    successStatuses: [200],
    errorStatuses: [400, 401, 409, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    requestBodySchema: z.record(z.string(), z.unknown()),
    response: schemas.ClientWithdrawalResponseSchema,
  }),
  /** POST /api/v1/driver/me/documents — spec operationId: postDriver-me-documents */
  postDriverMeDocuments: defineOperation({
    id: "postDriverMeDocuments",
    specOperationId: "postDriver-me-documents",
    method: "POST",
    path: "/api/v1/driver/me/documents",
    successStatuses: [200],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerStubResponseSchema,
  }),
  /** POST /api/v1/driver/register — spec operationId: postDriver-register */
  postDriverRegister: defineOperation({
    id: "postDriverRegister",
    specOperationId: "postDriver-register",
    method: "POST",
    path: "/api/v1/driver/register",
    successStatuses: [201],
    errorStatuses: [401, 500],
    auth: true,
    response: schemas.HandlerDriverResponseSchema,
  }),
  /** POST /api/v1/driver/rides/{id}/accept — spec operationId: postDriver-rides-ByID-accept */
  postDriverRidesByIdAccept: defineOperation({
    id: "postDriverRidesByIdAccept",
    specOperationId: "postDriver-rides-ByID-accept",
    method: "POST",
    path: "/api/v1/driver/rides/:id/accept",
    successStatuses: [200],
    errorStatuses: [401, 404, 409, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    response: schemas.HandlerMessageResponseSchema,
  }),
  /** POST /api/v1/driver/rides/{id}/cancel — spec operationId: postDriver-rides-ByID-cancel */
  postDriverRidesByIdCancel: defineOperation({
    id: "postDriverRidesByIdCancel",
    specOperationId: "postDriver-rides-ByID-cancel",
    method: "POST",
    path: "/api/v1/driver/rides/:id/cancel",
    successStatuses: [200],
    errorStatuses: [400, 401, 404, 409, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    requestBodySchema: schemas.HandlerCancelRideRequestSchema,
    response: schemas.HandlerRideResponseSchema,
  }),
  /** POST /api/v1/driver/rides/{id}/decline — spec operationId: postDriver-rides-ByID-decline */
  postDriverRidesByIdDecline: defineOperation({
    id: "postDriverRidesByIdDecline",
    specOperationId: "postDriver-rides-ByID-decline",
    method: "POST",
    path: "/api/v1/driver/rides/:id/decline",
    successStatuses: [200],
    errorStatuses: [400, 401, 404, 422],
    auth: true,
    idempotencyKeyRequired: true,
    response: schemas.HandlerMessageResponseSchema,
  }),
  /** POST /api/v1/driver/rides/{id}/payment/received — spec operationId: postDriver-rides-ByID-payment-received */
  postDriverRidesByIdPaymentReceived: defineOperation({
    id: "postDriverRidesByIdPaymentReceived",
    specOperationId: "postDriver-rides-ByID-payment-received",
    method: "POST",
    path: "/api/v1/driver/rides/:id/payment/received",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    requestBodySchema: schemas.HandlerConfirmCashReceivedRequestSchema,
    response: schemas.HandlerRideWithStopsResponseSchema,
  }),
  /** POST /api/v1/driver/rides/{id}/rate — spec operationId: postDriver-rides-ByID-rate */
  postDriverRidesByIdRate: defineOperation({
    id: "postDriverRidesByIdRate",
    specOperationId: "postDriver-rides-ByID-rate",
    method: "POST",
    path: "/api/v1/driver/rides/:id/rate",
    successStatuses: [200],
    errorStatuses: [401, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    response: schemas.HandlerMessageResponseSchema,
  }),
  /** POST /api/v1/driver/rides/{id}/stops/{sequence}/pass — spec operationId: postDriver-rides-ByID-stops-ByID-pass */
  postDriverRidesByIdStopsByIdPass: defineOperation({
    id: "postDriverRidesByIdStopsByIdPass",
    specOperationId: "postDriver-rides-ByID-stops-ByID-pass",
    method: "POST",
    path: "/api/v1/driver/rides/:id/stops/:sequence/pass",
    successStatuses: [200],
    errorStatuses: [400, 401, 404, 409, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    response: schemas.HandlerRideStopProgressResponseSchema,
  }),
  /** POST /api/v1/estimates/price — spec operationId: postEstimates-price */
  postEstimatesPrice: defineOperation({
    id: "postEstimatesPrice",
    specOperationId: "postEstimates-price",
    method: "POST",
    path: "/api/v1/estimates/price",
    successStatuses: [200],
    errorStatuses: [400, 401, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerEstimatePriceRequestSchema,
    response: schemas.HandlerEstimatesPriceResponseSchema,
  }),
  /** POST /api/v1/feedback — spec operationId: postFeedback */
  postFeedback: defineOperation({
    id: "postFeedback",
    specOperationId: "postFeedback",
    method: "POST",
    path: "/api/v1/feedback",
    successStatuses: [201],
    errorStatuses: [401, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerFeedbackRequestSchema,
    response: schemas.HandlerFeedbackResponseSchema,
  }),
  /** POST /api/v1/navigation/route — spec operationId: postNavigation-route */
  postNavigationRoute: defineOperation({
    id: "postNavigationRoute",
    specOperationId: "postNavigation-route",
    method: "POST",
    path: "/api/v1/navigation/route",
    successStatuses: [200],
    errorStatuses: [400, 401, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerWaypointRouteRequestSchema,
    response: schemas.HandlerNavigationRouteResponseSchema,
  }),
  /** POST /api/v1/payments/webhooks/{provider} — spec operationId: postPayments-webhooks-ByID */
  postPaymentsWebhooksById: defineOperation({
    id: "postPaymentsWebhooksById",
    specOperationId: "postPayments-webhooks-ByID",
    method: "POST",
    path: "/api/v1/payments/webhooks/:provider",
    successStatuses: [200],
    errorStatuses: [400, 401, 500, 503],
    auth: false,
    response: schemas.HandlerPaymentWebhookResponseSchema,
  }),
  /** POST /api/v1/promotions/apply — spec operationId: postPromotions-apply */
  postPromotionsApply: defineOperation({
    id: "postPromotionsApply",
    specOperationId: "postPromotions-apply",
    method: "POST",
    path: "/api/v1/promotions/apply",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerApplyPromotionRequestSchema,
    response: schemas.HandlerApplyPromotionResponseSchema,
  }),
  /** POST /api/v1/rider/favorites — spec operationId: postRider-favorites */
  postRiderFavorites: defineOperation({
    id: "postRiderFavorites",
    specOperationId: "postRider-favorites",
    method: "POST",
    path: "/api/v1/rider/favorites",
    successStatuses: [201],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerFavoriteRequestSchema,
    response: schemas.HandlerFavoriteResponseSchema,
  }),
  /** POST /api/v1/rider/payment-methods — spec operationId: postRider-payment-methods */
  postRiderPaymentMethods: defineOperation({
    id: "postRiderPaymentMethods",
    specOperationId: "postRider-payment-methods",
    method: "POST",
    path: "/api/v1/rider/payment-methods",
    successStatuses: [201],
    errorStatuses: [400, 401, 403, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    requestBodySchema: schemas.HandlerPaymentMethodRequestSchema,
    response: schemas.HandlerPaymentMethodResponseSchema,
  }),
  /** POST /api/v1/rides — spec operationId: postRides */
  postRides: defineOperation({
    id: "postRides",
    specOperationId: "postRides",
    method: "POST",
    path: "/api/v1/rides",
    successStatuses: [201],
    errorStatuses: [401, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    requestBodySchema: schemas.HandlerRideRequestSchema,
    response: schemas.HandlerRideWithStopsResponseSchema,
  }),
  /** POST /api/v1/rides/{id}/cancel — spec operationId: postRides-ByID-cancel */
  postRidesByIdCancel: defineOperation({
    id: "postRidesByIdCancel",
    specOperationId: "postRides-ByID-cancel",
    method: "POST",
    path: "/api/v1/rides/:id/cancel",
    successStatuses: [200],
    errorStatuses: [400, 401, 404, 409, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    requestBodySchema: schemas.HandlerCancelRideRequestSchema,
    response: schemas.HandlerRideResponseSchema,
  }),
  /** POST /api/v1/rides/{id}/cancellation-fee/attempts — spec operationId: postRides-ByID-cancellation-fee-attempts */
  postRidesByIdCancellationFeeAttempts: defineOperation({
    id: "postRidesByIdCancellationFeeAttempts",
    specOperationId: "postRides-ByID-cancellation-fee-attempts",
    method: "POST",
    path: "/api/v1/rides/:id/cancellation-fee/attempts",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500, 503],
    auth: true,
    idempotencyKeyRequired: true,
    response: schemas.HandlerCancellationFeeAttemptResponseSchema,
  }),
  /** POST /api/v1/rides/{id}/payment/attempts — spec operationId: postRides-ByID-payment-attempts */
  postRidesByIdPaymentAttempts: defineOperation({
    id: "postRidesByIdPaymentAttempts",
    specOperationId: "postRides-ByID-payment-attempts",
    method: "POST",
    path: "/api/v1/rides/:id/payment/attempts",
    successStatuses: [200],
    errorStatuses: [401, 403, 404, 409, 422, 500, 503],
    auth: true,
    idempotencyKeyRequired: true,
    response: schemas.HandlerPaymentAttemptResponseSchema,
  }),
  /** POST /api/v1/rides/{id}/payment/cash-report — spec operationId: postRides-ByID-payment-cash-report */
  postRidesByIdPaymentCashReport: defineOperation({
    id: "postRidesByIdPaymentCashReport",
    specOperationId: "postRides-ByID-payment-cash-report",
    method: "POST",
    path: "/api/v1/rides/:id/payment/cash-report",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    requestBodySchema: schemas.HandlerConfirmCashReceivedRequestSchema,
    response: schemas.HandlerRideWithStopsResponseSchema,
  }),
  /** POST /api/v1/rides/{id}/rate — spec operationId: postRides-ByID-rate */
  postRidesByIdRate: defineOperation({
    id: "postRidesByIdRate",
    specOperationId: "postRides-ByID-rate",
    method: "POST",
    path: "/api/v1/rides/:id/rate",
    successStatuses: [200],
    errorStatuses: [400, 401, 404, 422],
    auth: true,
    idempotencyKeyRequired: true,
    requestBodySchema: schemas.HandlerRateRideRequestSchema,
    response: schemas.HandlerMessageResponseSchema,
  }),
  /** POST /api/v1/rides/{id}/tip — spec operationId: postRides-ByID-tip */
  postRidesByIdTip: defineOperation({
    id: "postRidesByIdTip",
    specOperationId: "postRides-ByID-tip",
    method: "POST",
    path: "/api/v1/rides/:id/tip",
    successStatuses: [200, 201],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    requestBodySchema: schemas.HandlerTipRequestSchema,
    response: schemas.HandlerTipResponseSchema,
  }),
  /** POST /api/v1/sos — spec operationId: postSos */
  postSos: defineOperation({
    id: "postSos",
    specOperationId: "postSos",
    method: "POST",
    path: "/api/v1/sos",
    successStatuses: [201],
    errorStatuses: [401, 422],
    auth: true,
    requestBodySchema: schemas.HandlerSosRequestSchema,
    response: schemas.HandlerSOSResponseSchema,
  }),
  /** PUT /api/v1/admin/promotions/{id} — spec operationId: putAdmin-promotions-ByID */
  putAdminPromotionsById: defineOperation({
    id: "putAdminPromotionsById",
    specOperationId: "putAdmin-promotions-ByID",
    method: "PUT",
    path: "/api/v1/admin/promotions/:id",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerAdminPromotionRequestSchema,
    response: schemas.HandlerAdminPromotionResponseSchema,
  }),
  /** PUT /api/v1/driver/me — spec operationId: putDriver-me */
  putDriverMe: defineOperation({
    id: "putDriverMe",
    specOperationId: "putDriver-me",
    method: "PUT",
    path: "/api/v1/driver/me",
    successStatuses: [200],
    errorStatuses: [401, 409, 422],
    auth: true,
    requestBodySchema: schemas.HandlerUpdateDriverRequestSchema,
    response: schemas.HandlerDriverResponseSchema,
  }),
  /** PUT /api/v1/driver/me/status — spec operationId: putDriver-me-status */
  putDriverMeStatus: defineOperation({
    id: "putDriverMeStatus",
    specOperationId: "putDriver-me-status",
    method: "PUT",
    path: "/api/v1/driver/me/status",
    successStatuses: [200],
    errorStatuses: [401, 409, 422],
    auth: true,
    requestBodySchema: schemas.HandlerUpdateStatusRequestSchema,
    response: schemas.HandlerDriverResponseSchema,
  }),
  /** PUT /api/v1/driver/me/vehicle — spec operationId: putDriver-me-vehicle */
  putDriverMeVehicle: defineOperation({
    id: "putDriverMeVehicle",
    specOperationId: "putDriver-me-vehicle",
    method: "PUT",
    path: "/api/v1/driver/me/vehicle",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerPutDriverVehicleRequestSchema,
    response: schemas.HandlerDriverVehicleResponseSchema,
  }),
  /** PUT /api/v1/driver/rides/{id}/status — spec operationId: putDriver-rides-ByID-status */
  putDriverRidesByIdStatus: defineOperation({
    id: "putDriverRidesByIdStatus",
    specOperationId: "putDriver-rides-ByID-status",
    method: "PUT",
    path: "/api/v1/driver/rides/:id/status",
    successStatuses: [200],
    errorStatuses: [400, 401, 404, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    requestBodySchema: schemas.HandlerUpdateRideStatusRequestSchema,
    response: schemas.HandlerRideResponseSchema,
  }),
  /** PUT /api/v1/geo/driver/location — spec operationId: putGeo-driver-location */
  putGeoDriverLocation: defineOperation({
    id: "putGeoDriverLocation",
    specOperationId: "putGeo-driver-location",
    method: "PUT",
    path: "/api/v1/geo/driver/location",
    successStatuses: [204],
    errorStatuses: [401, 422, 500],
    auth: true,
    requestBodySchema: schemas.HandlerLocationUpdateSchema,
    response: z.unknown(),
  }),
  /** PUT /api/v1/geo/driver/location/batch — spec operationId: putGeo-driver-location-batch */
  putGeoDriverLocationBatch: defineOperation({
    id: "putGeoDriverLocationBatch",
    specOperationId: "putGeo-driver-location-batch",
    method: "PUT",
    path: "/api/v1/geo/driver/location/batch",
    successStatuses: [204],
    errorStatuses: [401, 422],
    auth: true,
    requestBodySchema: z.array(schemas.HandlerLocationUpdateSchema),
    response: z.unknown(),
  }),
  /** PUT /api/v1/geo/rider/location — spec operationId: putGeo-rider-location */
  putGeoRiderLocation: defineOperation({
    id: "putGeoRiderLocation",
    specOperationId: "putGeo-rider-location",
    method: "PUT",
    path: "/api/v1/geo/rider/location",
    successStatuses: [204],
    errorStatuses: [401, 422],
    auth: true,
    requestBodySchema: schemas.HandlerLocationUpdateSchema,
    response: z.unknown(),
  }),
  /** PUT /api/v1/rider/me — spec operationId: putRider-me */
  putRiderMe: defineOperation({
    id: "putRiderMe",
    specOperationId: "putRider-me",
    method: "PUT",
    path: "/api/v1/rider/me",
    successStatuses: [200],
    errorStatuses: [401, 409, 422],
    auth: true,
    requestBodySchema: schemas.HandlerUpdateRiderRequestSchema,
    response: schemas.HandlerRiderResponseSchema,
  }),
  /** PUT /api/v1/rider/me/preferences — spec operationId: putRider-me-preferences */
  putRiderMePreferences: defineOperation({
    id: "putRiderMePreferences",
    specOperationId: "putRider-me-preferences",
    method: "PUT",
    path: "/api/v1/rider/me/preferences",
    successStatuses: [200],
    errorStatuses: [400, 401, 409, 422, 500],
    auth: true,
    requestBodySchema: z.record(z.string(), z.unknown()),
    response: schemas.HandlerPreferencesResponseSchema,
  }),
  /** PUT /api/v1/rider/me/status — spec operationId: putRider-me-status */
  putRiderMeStatus: defineOperation({
    id: "putRiderMeStatus",
    specOperationId: "putRider-me-status",
    method: "PUT",
    path: "/api/v1/rider/me/status",
    successStatuses: [200],
    errorStatuses: [401, 409, 422],
    auth: true,
    requestBodySchema: schemas.HandlerUpdateStatusRequestSchema,
    response: schemas.HandlerRiderResponseSchema,
  }),
  /** PUT /api/v1/rider/payment-methods/{id}/default — spec operationId: putRider-payment-methods-ByID-default */
  putRiderPaymentMethodsByIdDefault: defineOperation({
    id: "putRiderPaymentMethodsByIdDefault",
    specOperationId: "putRider-payment-methods-ByID-default",
    method: "PUT",
    path: "/api/v1/rider/payment-methods/:id/default",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    response: schemas.HandlerPaymentMethodResponseSchema,
  }),
  /** PUT /api/v1/rides/{id}/destination — spec operationId: putRides-ByID-destination */
  putRidesByIdDestination: defineOperation({
    id: "putRidesByIdDestination",
    specOperationId: "putRides-ByID-destination",
    method: "PUT",
    path: "/api/v1/rides/:id/destination",
    successStatuses: [200],
    errorStatuses: [400, 401, 404, 409, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    requestBodySchema: schemas.HandlerChangeDestinationRequestSchema,
    response: schemas.HandlerRideWithStopsResponseSchema,
  }),
  /** PUT /api/v1/rides/{id}/payment — spec operationId: putRides-ByID-payment */
  putRidesByIdPayment: defineOperation({
    id: "putRidesByIdPayment",
    specOperationId: "putRides-ByID-payment",
    method: "PUT",
    path: "/api/v1/rides/:id/payment",
    successStatuses: [200],
    errorStatuses: [400, 401, 403, 404, 409, 422, 500],
    auth: true,
    idempotencyKeyRequired: true,
    requestBodySchema: schemas.HandlerUpdateRidePaymentMethodRequestSchema,
    response: schemas.HandlerRideResponseSchema,
  }),
} as const;

export type OperationId = keyof typeof OPERATIONS;

export class ApiClient {
  private readonly base: ApiClientBase;

  constructor(config: ApiClientConfig) {
    this.base = new ApiClientBase(config);
  }

  /** DELETE /api/v1/device-tokens/{token} */
  deleteDeviceTokensById(args: {
    "token": string,
  }, init?: RequestInit): Promise<unknown> {
    return this.call(OPERATIONS.deleteDeviceTokensById, { path: { "token": String(args.token) } }, init);
  }

  /** DELETE /api/v1/rider/favorites/{id} */
  deleteRiderFavoritesById(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerMessageResponse> {
    return this.call(OPERATIONS.deleteRiderFavoritesById, { path: { "id": String(args.id) } }, init);
  }

  /** DELETE /api/v1/rider/me */
  deleteRiderMe(init?: RequestInit): Promise<types.HandlerMessageResponse> {
    return this.call(OPERATIONS.deleteRiderMe, {  }, init);
  }

  /** DELETE /api/v1/rider/payment-methods/{id} */
  deleteRiderPaymentMethodsById(args: {
    "id": string,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerMessageResponse> {
    return this.call(OPERATIONS.deleteRiderPaymentMethodsById, { path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** GET /api/v1/admin/audit-logs */
  getAdminAuditLogs(args: {
    "actor_id"?: string,
    "action"?: string,
    "resource_type"?: string,
    "resource_id"?: string,
    "request_id"?: string,
    "outcome"?: string,
    "from"?: string,
    "to"?: string,
    "cursor"?: string,
    "limit"?: number,
  }, init?: RequestInit): Promise<types.HandlerAuditLogListResponse> {
    return this.call(OPERATIONS.getAdminAuditLogs, { query: { "actor_id": args.actor_id, "action": args.action, "resource_type": args.resource_type, "resource_id": args.resource_id, "request_id": args.request_id, "outcome": args.outcome, "from": args.from, "to": args.to, "cursor": args.cursor, "limit": args.limit } }, init);
  }

  /** GET /api/v1/admin/audit-logs/export */
  getAdminAuditLogsExport(args: {
    "actor_id"?: string,
    "action"?: string,
    "resource_type"?: string,
    "resource_id"?: string,
    "request_id"?: string,
    "outcome"?: string,
    "from"?: string,
    "to"?: string,
    "cursor"?: string,
    "limit"?: number,
  }, init?: RequestInit): Promise<string> {
    return this.call(OPERATIONS.getAdminAuditLogsExport, { query: { "actor_id": args.actor_id, "action": args.action, "resource_type": args.resource_type, "resource_id": args.resource_id, "request_id": args.request_id, "outcome": args.outcome, "from": args.from, "to": args.to, "cursor": args.cursor, "limit": args.limit } }, init);
  }

  /** GET /api/v1/admin/cancellation-fee-policies */
  getAdminCancellationFeePolicies(args: {
    "region_id"?: string,
    "at"?: string,
  }, init?: RequestInit): Promise<types.HandlerAdminCancellationFeePolicyListResponse> {
    return this.call(OPERATIONS.getAdminCancellationFeePolicies, { query: { "region_id": args.region_id, "at": args.at } }, init);
  }

  /** GET /api/v1/admin/cancellation-reasons */
  getAdminCancellationReasons(args: {
    "region_id"?: string,
    "at"?: string,
  }, init?: RequestInit): Promise<types.HandlerAdminCancellationReasonListResponse> {
    return this.call(OPERATIONS.getAdminCancellationReasons, { query: { "region_id": args.region_id, "at": args.at } }, init);
  }

  /** GET /api/v1/admin/features */
  getAdminFeatures(init?: RequestInit): Promise<types.HandlerAdminFeaturesResponse> {
    return this.call(OPERATIONS.getAdminFeatures, {  }, init);
  }

  /** GET /api/v1/admin/payment-reconciliations */
  getAdminPaymentReconciliations(args: {
    "provider"?: string,
    "batch_id"?: string,
    "outcome"?: string,
    "cursor"?: string,
    "limit"?: number,
  }, init?: RequestInit): Promise<types.HandlerAdminReconciliationListResponse> {
    return this.call(OPERATIONS.getAdminPaymentReconciliations, { query: { "provider": args.provider, "batch_id": args.batch_id, "outcome": args.outcome, "cursor": args.cursor, "limit": args.limit } }, init);
  }

  /** GET /api/v1/admin/payments */
  getAdminPayments(args: {
    "status"?: string,
    "kind"?: string,
    "ride_id"?: string,
    "rider_id"?: string,
    "from"?: string,
    "to"?: string,
    "cursor"?: string,
    "limit"?: number,
  }, init?: RequestInit): Promise<types.HandlerAdminPaymentListResponse> {
    return this.call(OPERATIONS.getAdminPayments, { query: { "status": args.status, "kind": args.kind, "ride_id": args.ride_id, "rider_id": args.rider_id, "from": args.from, "to": args.to, "cursor": args.cursor, "limit": args.limit } }, init);
  }

  /** GET /api/v1/admin/payments/{id} */
  getAdminPaymentsById(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerPaymentDetailResponse> {
    return this.call(OPERATIONS.getAdminPaymentsById, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/admin/payments/ops-report */
  getAdminPaymentsOpsReport(init?: RequestInit): Promise<types.HandlerPaymentOpsReportResponse> {
    return this.call(OPERATIONS.getAdminPaymentsOpsReport, {  }, init);
  }

  /** GET /api/v1/admin/payment-webhooks */
  getAdminPaymentWebhooks(args: {
    "provider"?: string,
    "status"?: string,
    "from"?: string,
    "to"?: string,
    "cursor"?: string,
    "limit"?: number,
  }, init?: RequestInit): Promise<types.HandlerAdminWebhookListResponse> {
    return this.call(OPERATIONS.getAdminPaymentWebhooks, { query: { "provider": args.provider, "status": args.status, "from": args.from, "to": args.to, "cursor": args.cursor, "limit": args.limit } }, init);
  }

  /** GET /api/v1/admin/promotions */
  getAdminPromotions(args: {
    "region_id"?: string,
    "code"?: string,
    "active"?: boolean,
    "cursor"?: string,
    "limit"?: number,
  }, init?: RequestInit): Promise<types.HandlerAdminPromotionListResponse> {
    return this.call(OPERATIONS.getAdminPromotions, { query: { "region_id": args.region_id, "code": args.code, "active": args.active, "cursor": args.cursor, "limit": args.limit } }, init);
  }

  /** GET /api/v1/admin/promotions/{id} */
  getAdminPromotionsById(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerAdminPromotionResponse> {
    return this.call(OPERATIONS.getAdminPromotionsById, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/admin/rides */
  getAdminRides(args: {
    "status"?: string,
    "region_id"?: string,
    "rider_id"?: string,
    "driver_id"?: string,
    "from"?: string,
    "to"?: string,
    "cursor"?: string,
    "limit"?: number,
  }, init?: RequestInit): Promise<types.HandlerAdminRideListResponse> {
    return this.call(OPERATIONS.getAdminRides, { query: { "status": args.status, "region_id": args.region_id, "rider_id": args.rider_id, "driver_id": args.driver_id, "from": args.from, "to": args.to, "cursor": args.cursor, "limit": args.limit } }, init);
  }

  /** GET /api/v1/admin/rides/{id} */
  getAdminRidesById(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerAdminRideDetailResponse> {
    return this.call(OPERATIONS.getAdminRidesById, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/admin/users */
  getAdminUsers(args: {
    "role"?: string,
    "status"?: string,
    "email"?: string,
    "cursor"?: string,
    "limit"?: number,
  }, init?: RequestInit): Promise<types.HandlerAdminUserListResponse> {
    return this.call(OPERATIONS.getAdminUsers, { query: { "role": args.role, "status": args.status, "email": args.email, "cursor": args.cursor, "limit": args.limit } }, init);
  }

  /** GET /api/v1/admin/users/{id} */
  getAdminUsersById(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerAdminUserResponse> {
    return this.call(OPERATIONS.getAdminUsersById, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/driver/me */
  getDriverMe(init?: RequestInit): Promise<types.HandlerDriverResponse> {
    return this.call(OPERATIONS.getDriverMe, {  }, init);
  }

  /** GET /api/v1/driver/me/documents */
  getDriverMeDocuments(init?: RequestInit): Promise<types.HandlerStubResponse> {
    return this.call(OPERATIONS.getDriverMeDocuments, {  }, init);
  }

  /** GET /api/v1/driver/me/earnings */
  getDriverMeEarnings(init?: RequestInit): Promise<types.ClientEarningsSummary> {
    return this.call(OPERATIONS.getDriverMeEarnings, {  }, init);
  }

  /** GET /api/v1/driver/me/vehicle */
  getDriverMeVehicle(init?: RequestInit): Promise<types.HandlerDriverVehicleResponse> {
    return this.call(OPERATIONS.getDriverMeVehicle, {  }, init);
  }

  /** GET /api/v1/driver/ratings */
  getDriverRatings(args: {
    "limit"?: number,
    "cursor"?: string,
    "ride_id"?: string,
  }, init?: RequestInit): Promise<types.HandlerRatingListResponse> {
    return this.call(OPERATIONS.getDriverRatings, { query: { "limit": args.limit, "cursor": args.cursor, "ride_id": args.ride_id } }, init);
  }

  /** GET /api/v1/driver/rides/{id} */
  getDriverRidesById(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerRideWithStopsResponse> {
    return this.call(OPERATIONS.getDriverRidesById, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/driver/rides/{id}/cancellation-options */
  getDriverRidesByIdCancellationOptions(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerCancellationOptionsResponse> {
    return this.call(OPERATIONS.getDriverRidesByIdCancellationOptions, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/driver/rides/{id}/rider */
  getDriverRidesByIdRider(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerDriverRiderInfoResponse> {
    return this.call(OPERATIONS.getDriverRidesByIdRider, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/driver/rides/current */
  getDriverRidesCurrent(init?: RequestInit): Promise<types.HandlerRideWithStopsResponse> {
    return this.call(OPERATIONS.getDriverRidesCurrent, {  }, init);
  }

  /** GET /api/v1/driver/rides/history */
  getDriverRidesHistory(args: {
    "limit"?: number,
    "cursor"?: string,
  }, init?: RequestInit): Promise<types.HandlerRideListResponse> {
    return this.call(OPERATIONS.getDriverRidesHistory, { query: { "limit": args.limit, "cursor": args.cursor } }, init);
  }

  /** GET /api/v1/driver/rides/queue */
  getDriverRidesQueue(init?: RequestInit): Promise<types.HandlerQueueResponse> {
    return this.call(OPERATIONS.getDriverRidesQueue, {  }, init);
  }

  /** GET /api/v1/drivers/{id}/location */
  getDriversByIdLocation(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerDriverLocationResponse> {
    return this.call(OPERATIONS.getDriversByIdLocation, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/estimates/eta */
  getEstimatesEta(args: {
    "from_lat": number,
    "from_lng": number,
    "to_lat": number,
    "to_lng": number,
  }, init?: RequestInit): Promise<types.HandlerEstimatesETAResponse> {
    return this.call(OPERATIONS.getEstimatesEta, { query: { "from_lat": args.from_lat, "from_lng": args.from_lng, "to_lat": args.to_lat, "to_lng": args.to_lng } }, init);
  }

  /** GET /api/v1/geo/eta */
  getGeoEta(args: {
    "from_lat": number,
    "from_lng": number,
    "to_lat": number,
    "to_lng": number,
  }, init?: RequestInit): Promise<types.HandlerEstimatesETAResponse> {
    return this.call(OPERATIONS.getGeoEta, { query: { "from_lat": args.from_lat, "from_lng": args.from_lng, "to_lat": args.to_lat, "to_lng": args.to_lng } }, init);
  }

  /** GET /api/v1/geo/isochrone */
  getGeoIsochrone(init?: RequestInit): Promise<types.HandlerStubResponse> {
    return this.call(OPERATIONS.getGeoIsochrone, {  }, init);
  }

  /** GET /api/v1/geo/nearby-drivers */
  getGeoNearbyDrivers(args: {
    "lat": number,
    "lng": number,
    "radius"?: number,
    "limit"?: number,
  }, init?: RequestInit): Promise<types.HandlerNearbyDriversResponse> {
    return this.call(OPERATIONS.getGeoNearbyDrivers, { query: { "lat": args.lat, "lng": args.lng, "radius": args.radius, "limit": args.limit } }, init);
  }

  /** GET /health */
  getHealth(init?: RequestInit): Promise<types.HandlerHealthResponse> {
    return this.call(OPERATIONS.getHealth, {  }, init);
  }

  /** GET /health/ready */
  getHealthReady(init?: RequestInit): Promise<types.HandlerReadinessResponse> {
    return this.call(OPERATIONS.getHealthReady, {  }, init);
  }

  /** GET /api/v1/heatmap */
  getHeatmap(init?: RequestInit): Promise<types.HandlerHeatmapResponse> {
    return this.call(OPERATIONS.getHeatmap, {  }, init);
  }

  /** GET /api/v1/navigation/route */
  getNavigationRoute(args: {
    "from_lat": number,
    "from_lng": number,
    "to_lat": number,
    "to_lng": number,
  }, init?: RequestInit): Promise<types.HandlerNavigationRouteResponse> {
    return this.call(OPERATIONS.getNavigationRoute, { query: { "from_lat": args.from_lat, "from_lng": args.from_lng, "to_lat": args.to_lat, "to_lng": args.to_lng } }, init);
  }

  /** GET /api/v1/payments/{id} */
  getPaymentsById(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerPaymentDetailResponse> {
    return this.call(OPERATIONS.getPaymentsById, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/places/autocomplete */
  getPlacesAutocomplete(args: {
    "lat": number,
    "lng": number,
    "q"?: string,
    "radius"?: number,
    "limit"?: number,
  }, init?: RequestInit): Promise<types.HandlerPlacesResponse> {
    return this.call(OPERATIONS.getPlacesAutocomplete, { query: { "lat": args.lat, "lng": args.lng, "q": args.q, "radius": args.radius, "limit": args.limit } }, init);
  }

  /** GET /api/v1/places/details */
  getPlacesDetails(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerGeocodeResponse> {
    return this.call(OPERATIONS.getPlacesDetails, { query: { "id": args.id } }, init);
  }

  /** GET /api/v1/places/geocode */
  getPlacesGeocode(args: {
    "lat": number,
    "lng": number,
    "radius"?: number,
  }, init?: RequestInit): Promise<types.HandlerGeocodeResponse> {
    return this.call(OPERATIONS.getPlacesGeocode, { query: { "lat": args.lat, "lng": args.lng, "radius": args.radius } }, init);
  }

  /** GET /api/v1/promotions */
  getPromotions(args: {
    "region_id"?: string,
    "vehicle_type"?: string,
    "cursor"?: string,
    "limit"?: number,
  }, init?: RequestInit): Promise<types.HandlerPromotionsResponse> {
    return this.call(OPERATIONS.getPromotions, { query: { "region_id": args.region_id, "vehicle_type": args.vehicle_type, "cursor": args.cursor, "limit": args.limit } }, init);
  }

  /** GET /api/v1/rider/favorites */
  getRiderFavorites(init?: RequestInit): Promise<types.HandlerFavoriteListResponse> {
    return this.call(OPERATIONS.getRiderFavorites, {  }, init);
  }

  /** GET /api/v1/rider/me */
  getRiderMe(init?: RequestInit): Promise<types.HandlerRiderProfileResponse> {
    return this.call(OPERATIONS.getRiderMe, {  }, init);
  }

  /** GET /api/v1/rider/me/preferences */
  getRiderMePreferences(init?: RequestInit): Promise<types.HandlerPreferencesResponse> {
    return this.call(OPERATIONS.getRiderMePreferences, {  }, init);
  }

  /** GET /api/v1/rider/payment-methods */
  getRiderPaymentMethods(init?: RequestInit): Promise<types.HandlerPaymentMethodListResponse> {
    return this.call(OPERATIONS.getRiderPaymentMethods, {  }, init);
  }

  /** GET /api/v1/rider/ratings */
  getRiderRatings(args: {
    "limit"?: number,
    "cursor"?: string,
    "ride_id"?: string,
  }, init?: RequestInit): Promise<types.HandlerRatingListResponse> {
    return this.call(OPERATIONS.getRiderRatings, { query: { "limit": args.limit, "cursor": args.cursor, "ride_id": args.ride_id } }, init);
  }

  /** GET /api/v1/rides/{id} */
  getRidesById(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerRideWithStopsResponse> {
    return this.call(OPERATIONS.getRidesById, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/rides/{id}/cancellation-options */
  getRidesByIdCancellationOptions(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerCancellationOptionsResponse> {
    return this.call(OPERATIONS.getRidesByIdCancellationOptions, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/rides/{id}/payment */
  getRidesByIdPayment(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerPaymentDetailResponse> {
    return this.call(OPERATIONS.getRidesByIdPayment, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/rides/{id}/receipt */
  getRidesByIdReceipt(args: {
    "id": string,
  }, init?: RequestInit): Promise<types.HandlerRideReceiptResponse> {
    return this.call(OPERATIONS.getRidesByIdReceipt, { path: { "id": String(args.id) } }, init);
  }

  /** GET /api/v1/rides/current */
  getRidesCurrent(init?: RequestInit): Promise<types.HandlerRideWithStopsResponse> {
    return this.call(OPERATIONS.getRidesCurrent, {  }, init);
  }

  /** GET /api/v1/rides/history */
  getRidesHistory(args: {
    "limit"?: number,
    "cursor"?: string,
  }, init?: RequestInit): Promise<types.HandlerRideListResponse> {
    return this.call(OPERATIONS.getRidesHistory, { query: { "limit": args.limit, "cursor": args.cursor } }, init);
  }

  /** GET /api/v1/version */
  getVersion(init?: RequestInit): Promise<types.HandlerVersionResponse> {
    return this.call(OPERATIONS.getVersion, {  }, init);
  }

  /** GET /ws */
  getWs(init?: RequestInit): Promise<unknown> {
    return this.call(OPERATIONS.getWs, {  }, init);
  }

  /** PATCH /api/v1/admin/payments/{id}/disputes/{disputeId} */
  patchAdminPaymentsByIdDisputesById(args: {
    "id": string,
    "disputeId": string,
    body: types.HandlerResolvePaymentDisputeRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerPaymentDisputeResponse> {
    return this.call(OPERATIONS.patchAdminPaymentsByIdDisputesById, { body: args.body, path: { "id": String(args.id), "disputeId": String(args.disputeId) }, headers: args.headers }, init);
  }

  /** PATCH /api/v1/admin/users/{id}/status */
  patchAdminUsersByIdStatus(args: {
    "id": string,
    body: types.HandlerAdminUserStatusRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerAdminUserResponse> {
    return this.call(OPERATIONS.patchAdminUsersByIdStatus, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** PATCH /api/v1/admin/users/{id}/verification */
  patchAdminUsersByIdVerification(args: {
    "id": string,
    body: types.HandlerAdminUserVerificationRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerAdminUserResponse> {
    return this.call(OPERATIONS.patchAdminUsersByIdVerification, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/admin/cancellation-fee-policies */
  postAdminCancellationFeePolicies(args: {
    body: types.HandlerAdminCancellationFeePolicyRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerAdminCancellationFeePolicyResponse> {
    return this.call(OPERATIONS.postAdminCancellationFeePolicies, { body: args.body, headers: args.headers }, init);
  }

  /** POST /api/v1/admin/cancellation-fee-policies/{id}/archive */
  postAdminCancellationFeePoliciesByIdArchive(args: {
    "id": string,
    body: types.HandlerAdminArchiveRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerAdminCancellationFeePolicyResponse> {
    return this.call(OPERATIONS.postAdminCancellationFeePoliciesByIdArchive, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/admin/cancellation-reasons */
  postAdminCancellationReasons(args: {
    body: types.HandlerAdminCancellationReasonRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerAdminCancellationReasonResponse> {
    return this.call(OPERATIONS.postAdminCancellationReasons, { body: args.body, headers: args.headers }, init);
  }

  /** POST /api/v1/admin/cancellation-reasons/{id}/archive */
  postAdminCancellationReasonsByIdArchive(args: {
    "id": string,
    body: types.HandlerAdminArchiveRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerAdminCancellationReasonResponse> {
    return this.call(OPERATIONS.postAdminCancellationReasonsByIdArchive, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/admin/cancellation-reasons/versions */
  postAdminCancellationReasonsVersions(args: {
    body: types.HandlerAdminCancellationReasonRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerAdminCancellationReasonResponse> {
    return this.call(OPERATIONS.postAdminCancellationReasonsVersions, { body: args.body, headers: args.headers }, init);
  }

  /** POST /api/v1/admin/payments/{id}/disputes */
  postAdminPaymentsByIdDisputes(args: {
    "id": string,
    body: types.HandlerPaymentDisputeRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerPaymentDisputeResponse> {
    return this.call(OPERATIONS.postAdminPaymentsByIdDisputes, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/admin/payments/{id}/refunds */
  postAdminPaymentsByIdRefunds(args: {
    "id": string,
    body: types.HandlerPaymentRefundRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerPaymentRefundResponse> {
    return this.call(OPERATIONS.postAdminPaymentsByIdRefunds, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/admin/payments/reconciliation */
  postAdminPaymentsReconciliation(args: {
    body: types.HandlerPaymentReconcileRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerPaymentReconcileResponse> {
    return this.call(OPERATIONS.postAdminPaymentsReconciliation, { body: args.body, headers: args.headers }, init);
  }

  /** POST /api/v1/admin/promotions */
  postAdminPromotions(args: {
    body: types.HandlerAdminPromotionRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerAdminPromotionResponse> {
    return this.call(OPERATIONS.postAdminPromotions, { body: args.body, headers: args.headers }, init);
  }

  /** POST /api/v1/admin/promotions/{id}/archive */
  postAdminPromotionsByIdArchive(args: {
    "id": string,
    body: types.HandlerAdminArchiveRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerAdminPromotionResponse> {
    return this.call(OPERATIONS.postAdminPromotionsByIdArchive, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/admin/rides/{id}/cancel */
  postAdminRidesByIdCancel(args: {
    "id": string,
    body: types.HandlerAdminRideCancelRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerAdminRideResponse> {
    return this.call(OPERATIONS.postAdminRidesByIdCancel, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/admin/rides/{id}/status */
  postAdminRidesByIdStatus(args: {
    "id": string,
    body: types.HandlerAdminRideStatusRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerAdminRideResponse> {
    return this.call(OPERATIONS.postAdminRidesByIdStatus, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/auth/forgot-password */
  postAuthForgotPassword(args: {
    body: types.HandlerForgotPasswordRequest,
  }, init?: RequestInit): Promise<types.HandlerMessageResponse> {
    return this.call(OPERATIONS.postAuthForgotPassword, { body: args.body }, init);
  }

  /** POST /api/v1/auth/login */
  postAuthLogin(args: {
    body: types.HandlerLoginRequest,
  }, init?: RequestInit): Promise<types.HandlerLoginResponse> {
    return this.call(OPERATIONS.postAuthLogin, { body: args.body }, init);
  }

  /** POST /api/v1/auth/logout */
  postAuthLogout(args: {
    body: types.HandlerLogoutRequest,
  }, init?: RequestInit): Promise<types.HandlerMessageResponse> {
    return this.call(OPERATIONS.postAuthLogout, { body: args.body }, init);
  }

  /** POST /api/v1/auth/refresh */
  postAuthRefresh(args: {
    body: types.HandlerRefreshRequest,
  }, init?: RequestInit): Promise<types.HandlerTokenPair> {
    return this.call(OPERATIONS.postAuthRefresh, { body: args.body }, init);
  }

  /** POST /api/v1/auth/register */
  postAuthRegister(args: {
    body: types.HandlerRegisterRequest,
  }, init?: RequestInit): Promise<types.HandlerRegisterResponse> {
    return this.call(OPERATIONS.postAuthRegister, { body: args.body }, init);
  }

  /** POST /api/v1/auth/reset-password */
  postAuthResetPassword(args: {
    body: types.HandlerResetPasswordRequest,
  }, init?: RequestInit): Promise<types.HandlerMessageResponse> {
    return this.call(OPERATIONS.postAuthResetPassword, { body: args.body }, init);
  }

  /** POST /api/v1/auth/social */
  postAuthSocial(args: {
    body: types.HandlerSocialLoginRequest,
  }, init?: RequestInit): Promise<types.HandlerLoginResponse> {
    return this.call(OPERATIONS.postAuthSocial, { body: args.body }, init);
  }

  /** POST /api/v1/auth/verify-email */
  postAuthVerifyEmail(args: {
    body: types.HandlerVerifyCodeRequest,
  }, init?: RequestInit): Promise<types.HandlerMessageResponse> {
    return this.call(OPERATIONS.postAuthVerifyEmail, { body: args.body }, init);
  }

  /** POST /api/v1/auth/verify-phone */
  postAuthVerifyPhone(args: {
    body: types.HandlerVerifyCodeRequest,
  }, init?: RequestInit): Promise<types.HandlerMessageResponse> {
    return this.call(OPERATIONS.postAuthVerifyPhone, { body: args.body }, init);
  }

  /** POST /api/v1/device-tokens */
  postDeviceTokens(args: {
    body: types.HandlerDeviceRegisterRequest,
  }, init?: RequestInit): Promise<types.HandlerDeviceResponse> {
    return this.call(OPERATIONS.postDeviceTokens, { body: args.body }, init);
  }

  /** POST /api/v1/driver/earnings/withdraw */
  postDriverEarningsWithdraw(args: {
    body: unknown,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.ClientWithdrawalResponse> {
    return this.call(OPERATIONS.postDriverEarningsWithdraw, { body: args.body, headers: args.headers }, init);
  }

  /** POST /api/v1/driver/me/documents */
  postDriverMeDocuments(init?: RequestInit): Promise<types.HandlerStubResponse> {
    return this.call(OPERATIONS.postDriverMeDocuments, {  }, init);
  }

  /** POST /api/v1/driver/register */
  postDriverRegister(init?: RequestInit): Promise<types.HandlerDriverResponse> {
    return this.call(OPERATIONS.postDriverRegister, {  }, init);
  }

  /** POST /api/v1/driver/rides/{id}/accept */
  postDriverRidesByIdAccept(args: {
    "id": string,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerMessageResponse> {
    return this.call(OPERATIONS.postDriverRidesByIdAccept, { path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/driver/rides/{id}/cancel */
  postDriverRidesByIdCancel(args: {
    "id": string,
    body: types.HandlerCancelRideRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerRideResponse> {
    return this.call(OPERATIONS.postDriverRidesByIdCancel, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/driver/rides/{id}/decline */
  postDriverRidesByIdDecline(args: {
    "id": string,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerMessageResponse> {
    return this.call(OPERATIONS.postDriverRidesByIdDecline, { path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/driver/rides/{id}/payment/received */
  postDriverRidesByIdPaymentReceived(args: {
    "id": string,
    "expected_version"?: string,
    body: types.HandlerConfirmCashReceivedRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerRideWithStopsResponse> {
    return this.call(OPERATIONS.postDriverRidesByIdPaymentReceived, { body: args.body, path: { "id": String(args.id) }, query: { "expected_version": args.expected_version }, headers: args.headers }, init);
  }

  /** POST /api/v1/driver/rides/{id}/rate */
  postDriverRidesByIdRate(args: {
    "id": string,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerMessageResponse> {
    return this.call(OPERATIONS.postDriverRidesByIdRate, { path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/driver/rides/{id}/stops/{sequence}/pass */
  postDriverRidesByIdStopsByIdPass(args: {
    "id": string,
    "sequence": number,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerRideStopProgressResponse> {
    return this.call(OPERATIONS.postDriverRidesByIdStopsByIdPass, { path: { "id": String(args.id), "sequence": String(args.sequence) }, headers: args.headers }, init);
  }

  /** POST /api/v1/estimates/price */
  postEstimatesPrice(args: {
    body: types.HandlerEstimatePriceRequest,
  }, init?: RequestInit): Promise<types.HandlerEstimatesPriceResponse> {
    return this.call(OPERATIONS.postEstimatesPrice, { body: args.body }, init);
  }

  /** POST /api/v1/feedback */
  postFeedback(args: {
    body: types.HandlerFeedbackRequest,
  }, init?: RequestInit): Promise<types.HandlerFeedbackResponse> {
    return this.call(OPERATIONS.postFeedback, { body: args.body }, init);
  }

  /** POST /api/v1/navigation/route */
  postNavigationRoute(args: {
    body: types.HandlerWaypointRouteRequest,
  }, init?: RequestInit): Promise<types.HandlerNavigationRouteResponse> {
    return this.call(OPERATIONS.postNavigationRoute, { body: args.body }, init);
  }

  /** POST /api/v1/payments/webhooks/{provider} */
  postPaymentsWebhooksById(args: {
    "provider": string,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerPaymentWebhookResponse> {
    return this.call(OPERATIONS.postPaymentsWebhooksById, { path: { "provider": String(args.provider) }, headers: args.headers }, init);
  }

  /** POST /api/v1/promotions/apply */
  postPromotionsApply(args: {
    body: types.HandlerApplyPromotionRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerApplyPromotionResponse> {
    return this.call(OPERATIONS.postPromotionsApply, { body: args.body, headers: args.headers }, init);
  }

  /** POST /api/v1/rider/favorites */
  postRiderFavorites(args: {
    body: types.HandlerFavoriteRequest,
  }, init?: RequestInit): Promise<types.HandlerFavoriteResponse> {
    return this.call(OPERATIONS.postRiderFavorites, { body: args.body }, init);
  }

  /** POST /api/v1/rider/payment-methods */
  postRiderPaymentMethods(args: {
    body: types.HandlerPaymentMethodRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerPaymentMethodResponse> {
    return this.call(OPERATIONS.postRiderPaymentMethods, { body: args.body, headers: args.headers }, init);
  }

  /** POST /api/v1/rides */
  postRides(args: {
    body: types.HandlerRideRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerRideWithStopsResponse> {
    return this.call(OPERATIONS.postRides, { body: args.body, headers: args.headers }, init);
  }

  /** POST /api/v1/rides/{id}/cancel */
  postRidesByIdCancel(args: {
    "id": string,
    body: types.HandlerCancelRideRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerRideResponse> {
    return this.call(OPERATIONS.postRidesByIdCancel, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/rides/{id}/cancellation-fee/attempts */
  postRidesByIdCancellationFeeAttempts(args: {
    "id": string,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerCancellationFeeAttemptResponse> {
    return this.call(OPERATIONS.postRidesByIdCancellationFeeAttempts, { path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/rides/{id}/payment/attempts */
  postRidesByIdPaymentAttempts(args: {
    "id": string,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerPaymentAttemptResponse> {
    return this.call(OPERATIONS.postRidesByIdPaymentAttempts, { path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/rides/{id}/payment/cash-report */
  postRidesByIdPaymentCashReport(args: {
    "id": string,
    "expected_version"?: string,
    body: types.HandlerConfirmCashReceivedRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerRideWithStopsResponse> {
    return this.call(OPERATIONS.postRidesByIdPaymentCashReport, { body: args.body, path: { "id": String(args.id) }, query: { "expected_version": args.expected_version }, headers: args.headers }, init);
  }

  /** POST /api/v1/rides/{id}/rate */
  postRidesByIdRate(args: {
    "id": string,
    body: types.HandlerRateRideRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerMessageResponse> {
    return this.call(OPERATIONS.postRidesByIdRate, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/rides/{id}/tip */
  postRidesByIdTip(args: {
    "id": string,
    body: types.HandlerTipRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerTipResponse> {
    return this.call(OPERATIONS.postRidesByIdTip, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** POST /api/v1/sos */
  postSos(args: {
    body: types.HandlerSosRequest,
  }, init?: RequestInit): Promise<types.HandlerSOSResponse> {
    return this.call(OPERATIONS.postSos, { body: args.body }, init);
  }

  /** PUT /api/v1/admin/promotions/{id} */
  putAdminPromotionsById(args: {
    "id": string,
    body: types.HandlerAdminPromotionRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerAdminPromotionResponse> {
    return this.call(OPERATIONS.putAdminPromotionsById, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** PUT /api/v1/driver/me */
  putDriverMe(args: {
    "expected_version"?: string,
    body: types.HandlerUpdateDriverRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerDriverResponse> {
    return this.call(OPERATIONS.putDriverMe, { body: args.body, query: { "expected_version": args.expected_version }, headers: args.headers }, init);
  }

  /** PUT /api/v1/driver/me/status */
  putDriverMeStatus(args: {
    "expected_version"?: string,
    body: types.HandlerUpdateStatusRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerDriverResponse> {
    return this.call(OPERATIONS.putDriverMeStatus, { body: args.body, query: { "expected_version": args.expected_version }, headers: args.headers }, init);
  }

  /** PUT /api/v1/driver/me/vehicle */
  putDriverMeVehicle(args: {
    "expected_version"?: string,
    body: types.HandlerPutDriverVehicleRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerDriverVehicleResponse> {
    return this.call(OPERATIONS.putDriverMeVehicle, { body: args.body, query: { "expected_version": args.expected_version }, headers: args.headers }, init);
  }

  /** PUT /api/v1/driver/rides/{id}/status */
  putDriverRidesByIdStatus(args: {
    "id": string,
    body: types.HandlerUpdateRideStatusRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerRideResponse> {
    return this.call(OPERATIONS.putDriverRidesByIdStatus, { body: args.body, path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** PUT /api/v1/geo/driver/location */
  putGeoDriverLocation(args: {
    body: types.HandlerLocationUpdate,
  }, init?: RequestInit): Promise<unknown> {
    return this.call(OPERATIONS.putGeoDriverLocation, { body: args.body }, init);
  }

  /** PUT /api/v1/geo/driver/location/batch */
  putGeoDriverLocationBatch(args: {
    body: unknown,
  }, init?: RequestInit): Promise<unknown> {
    return this.call(OPERATIONS.putGeoDriverLocationBatch, { body: args.body }, init);
  }

  /** PUT /api/v1/geo/rider/location */
  putGeoRiderLocation(args: {
    body: types.HandlerLocationUpdate,
  }, init?: RequestInit): Promise<unknown> {
    return this.call(OPERATIONS.putGeoRiderLocation, { body: args.body }, init);
  }

  /** PUT /api/v1/rider/me */
  putRiderMe(args: {
    "expected_version"?: string,
    body: types.HandlerUpdateRiderRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerRiderResponse> {
    return this.call(OPERATIONS.putRiderMe, { body: args.body, query: { "expected_version": args.expected_version }, headers: args.headers }, init);
  }

  /** PUT /api/v1/rider/me/preferences */
  putRiderMePreferences(args: {
    "expected_version"?: string,
    body: Record<string, unknown>,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerPreferencesResponse> {
    return this.call(OPERATIONS.putRiderMePreferences, { body: args.body, query: { "expected_version": args.expected_version }, headers: args.headers }, init);
  }

  /** PUT /api/v1/rider/me/status */
  putRiderMeStatus(args: {
    "expected_version"?: string,
    body: types.HandlerUpdateStatusRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerRiderResponse> {
    return this.call(OPERATIONS.putRiderMeStatus, { body: args.body, query: { "expected_version": args.expected_version }, headers: args.headers }, init);
  }

  /** PUT /api/v1/rider/payment-methods/{id}/default */
  putRiderPaymentMethodsByIdDefault(args: {
    "id": string,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerPaymentMethodResponse> {
    return this.call(OPERATIONS.putRiderPaymentMethodsByIdDefault, { path: { "id": String(args.id) }, headers: args.headers }, init);
  }

  /** PUT /api/v1/rides/{id}/destination */
  putRidesByIdDestination(args: {
    "id": string,
    "expected_version"?: string,
    body: types.HandlerChangeDestinationRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerRideWithStopsResponse> {
    return this.call(OPERATIONS.putRidesByIdDestination, { body: args.body, path: { "id": String(args.id) }, query: { "expected_version": args.expected_version }, headers: args.headers }, init);
  }

  /** PUT /api/v1/rides/{id}/payment */
  putRidesByIdPayment(args: {
    "id": string,
    "expected_version"?: string,
    body: types.HandlerUpdateRidePaymentMethodRequest,
    headers?: Record<string, string>,
  }, init?: RequestInit): Promise<types.HandlerRideResponse> {
    return this.call(OPERATIONS.putRidesByIdPayment, { body: args.body, path: { "id": String(args.id) }, query: { "expected_version": args.expected_version }, headers: args.headers }, init);
  }

  private call<T>(operation: OperationDescriptor<T>, args: CallArgs, init?: RequestInit): Promise<T> {
    return this.base.call(operation, args, init);
  }
}

export function createApiClient(config: ApiClientConfig): ApiClient {
  return new ApiClient(config);
}
