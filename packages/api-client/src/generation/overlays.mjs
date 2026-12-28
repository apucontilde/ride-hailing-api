// Tooling-only patches applied IN MEMORY by scripts/generate.mjs.
//
// Nothing here changes docs/swagger.json, cmd/openapi, a Go handler, or the
// wire contract. It only fills response shapes that the source spec declares
// as an untyped object even though RIDER_API_GUIDE.md documents them exactly.
// Every other untyped response stays `unknown` on purpose: inventing a shape
// here would be a contract change and needs its own api_plans plan.

export const definitions = {
  'client.Earnings': {
    type: 'object',
    description: 'Ledger-derived earnings. MONEY IS INTEGER CENTS here (1250 = 12.50), unlike ride/estimate/receipt amounts which are major units.',
    properties: {
      available_cents: { type: 'integer' },
      pending_cents: { type: 'integer' },
      withdrawn_cents: { type: 'integer' },
      lifetime_cents: { type: 'integer' },
      currency: { type: 'string' },
      month_total_cents: { type: 'integer' },
      month_trips: { type: 'integer' },
      completed_trips: { type: 'integer' },
      months: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            month: { type: 'string' },
            total_cents: { type: 'integer' },
            trips: { type: 'integer' },
          },
          required: ['month', 'total_cents', 'trips'],
        },
      },
    },
    required: [
      'available_cents',
      'pending_cents',
      'withdrawn_cents',
      'lifetime_cents',
      'currency',
      'month_total_cents',
      'month_trips',
      'completed_trips',
      'months',
    ],
  },
  'client.EarningsSummary': {
    type: 'object',
    properties: { earnings: { $ref: '#/definitions/client.Earnings' } },
    required: ['earnings'],
  },
  'client.WithdrawalResponse': {
    type: 'object',
    properties: {
      withdrawal: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          kind: { type: 'string' },
          amount_cents: { type: 'integer' },
          status: { type: 'string' },
          currency: { type: 'string' },
          created_at: { type: 'string' },
        },
        required: ['id', 'kind', 'amount_cents', 'status', 'currency', 'created_at'],
      },
      earnings: { $ref: '#/definitions/client.Earnings' },
    },
    required: ['withdrawal', 'earnings'],
  },
};

function patchProperties(definition, patches) {
  if (!definition) return definition;
  const properties = { ...(definition.properties ?? {}) };
  for (const [name, patch] of Object.entries(patches)) {
    properties[name] = { ...(properties[name] ?? {}), ...patch };
  }
  return { ...definition, properties };
}

function patchNestedProperties(definition, parent, patches) {
  const child = definition?.properties?.[parent];
  if (!child) return definition;
  return {
    ...definition,
    properties: {
      ...definition.properties,
      [parent]: patchProperties(child, patches),
    },
  };
}

// Swagger 2.0 has no `nullable` keyword, but the guide documents SQL NULLs on
// these fields. Marking them x-nullable in memory keeps the generated schemas
// honest without changing the wire contract or the Go structs.
export const definitionPatches = {
  // The Go handler always sends {"error":{"code","message"}}. Swagger 2.0
  // marked every field optional, so the generated envelope accepted bodies
  // like {"message":"nope"}; require the fields the wire contract guarantees.
  'handler.ErrorDetail': (definition) => ({ ...definition, required: ['code', 'message'] }),
  'handler.ErrorResponse': (definition) => ({ ...definition, required: ['error'] }),
  'handler.RideWithStopsResponse': (definition) => patchProperties(definition, { ride: { 'x-nullable': true } }),
  // Every pointer field in internal/model.Ride is emitted as JSON null when
  // unset. Swagger 2.0 cannot express that, so the generator overlay has to
  // declare all of them nullable; otherwise a successful POST /rides fails
  // response validation on accepted_at/driver_id/etc. and the rider UI shows
  // a network error for a ride that was actually created.
  'model.Ride': (definition) => patchProperties(definition, {
    driver_id: { 'x-nullable': true },
    fare_region_id: { 'x-nullable': true },
    fare_rate_id: { 'x-nullable': true },
    fare_currency: { 'x-nullable': true },
    grade_uplift_pct: { 'x-nullable': true },
    grade_ascent_m: { 'x-nullable': true },
    actual_distance_m: { 'x-nullable': true },
    actual_duration_s: { 'x-nullable': true },
    payment_method_id: { 'x-nullable': true },
    payment_status: { enum: ['pending', 'paid', 'failed'] },
    payment_paid_at: { 'x-nullable': true },
    payment_failed_at: { 'x-nullable': true },
    requested_at: { 'x-nullable': true },
    accepted_at: { 'x-nullable': true },
    driver_arrived_at: { 'x-nullable': true },
    started_at: { 'x-nullable': true },
    completed_at: { 'x-nullable': true },
    cancelled_at: { 'x-nullable': true },
    // Additive cancellation snapshot pointers (migration 046).
    cancellation_fee_policy_id: { 'x-nullable': true },
    cancellation_assessed_at: { 'x-nullable': true },
  }),
  // Optional cancellation reason/note body on POST /rides/:id/cancel and the
  // driver cancel route. All fields are optional; an absent/empty body is valid.
  'handler.cancelRideRequest': (definition) => ({
    ...definition,
    properties: {
      ...(definition.properties ?? {}),
      reason_code: { ...(definition.properties?.reason_code ?? {}), type: 'string' },
      note: { ...(definition.properties?.note ?? {}), type: 'string' },
      detail: { ...(definition.properties?.detail ?? {}), type: 'string' },
    },
  }),
  // Receipt cancellation section (additive, omitempty): fee_cents/currency are
  // always serialized when the section is present; payment is rider-only and
  // omitted for drivers/free cancellations.
  'handler.RideReceiptCancellation': (definition) => ({
    ...definition,
    required: ['fee_cents', 'currency'],
  }),
  // POST /rides accepts an optional payment_method_id (and null/omitted means
  // no linked method).
  'handler.rideRequest': (definition) => patchProperties(definition, {
    payment_method_id: { 'x-nullable': true },
  }),
  // PUT /rides/:id/payment requires payment_method_id, but the value itself is
  // nullable: explicit null unlinks the method while a missing key is a 422.
  // expected_version is an optional pointer; explicit null means "no client
  // expectation" (same as omitted).
  'handler.updateRidePaymentMethodRequest': (definition) => ({
    ...patchProperties(definition, {
      payment_method_id: { 'x-nullable': true },
      expected_version: { 'x-nullable': true },
    }),
    required: ['payment_method_id'],
  }),
  // Optional expected_version guards for the versioned aggregate writes. The
  // Go fields are *int64, so JSON null decodes as nil (equivalent to omitted).
  'handler.changeDestinationRequest': (definition) => patchProperties(definition, {
    expected_version: { 'x-nullable': true },
  }),
  'handler.updateDriverRequest': (definition) => patchProperties(definition, {
    expected_version: { 'x-nullable': true },
  }),
  'handler.updateRiderRequest': (definition) => patchProperties(definition, {
    expected_version: { 'x-nullable': true },
  }),
  'handler.updateStatusRequest': (definition) => patchProperties(definition, {
    expected_version: { 'x-nullable': true },
  }),
  'handler.tipRequest': (definition) => ({
    ...patchProperties(definition, {
      payment_method_id: { 'x-nullable': true },
    }),
    required: ['amount'],
  }),
  'handler.paymentMethodRequest': (definition) => ({
    ...definition,
    required: ['method_type'],
  }),
  'handler.PaymentMethodListResponse': (definition) => ({
    ...definition,
    required: ['payment_methods'],
  }),
  'handler.PaymentMethodResponse': (definition) => ({
    ...definition,
    required: ['message', 'payment_method'],
  }),
  'handler.MessageResponse': (definition) => ({
    ...definition,
    required: ['message'],
  }),
  // POST /api/v1/rider/favorites requires name, lat and lng; address, provider
  // and place_id are optional, and explicit place_id: null is accepted.
  'handler.favoriteRequest': (definition) => ({
    ...patchProperties(definition, {
      place_id: { 'x-nullable': true },
    }),
    required: ['name', 'lat', 'lng'],
  }),
  'handler.FavoriteListResponse': (definition) => ({
    ...definition,
    required: ['favorites'],
  }),
  'handler.FavoriteResponse': (definition) => ({
    ...definition,
    required: ['message', 'favorite'],
  }),
  // place_id is a pointer: JSON null when the favorite has no provider place.
  'model.Favorite': (definition) => ({
    ...patchProperties(definition, {
      place_id: { 'x-nullable': true },
    }),
    required: ['id', 'name', 'lat', 'lng', 'address', 'provider', 'place_id', 'created_at', 'updated_at'],
  }),
  'handler.PreferencesResponse': (definition) => ({
    ...definition,
    required: ['preferences'],
  }),
  'handler.TipResponse': (definition) => ({
    ...definition,
    required: ['tip'],
  }),
  'handler.PaymentAttemptResponse': (definition) => ({
    ...definition,
    required: ['ride'],
  }),
  // The receipt carries an additive optional tip_amount (pointer field,
  // omitted when the ride has no tip and never exposed to drivers) and the
  // additive integer-minor-unit breakdown (always an object with a non-null
  // lines array; legacy rides synthesize a zero-tax/fee breakdown).
  'handler.RideReceiptResponse': (definition) => patchNestedProperties(definition, 'receipt', {
    tip_amount: { 'x-nullable': true },
  }),
  'handler.RideReceiptBreakdown': (definition) => ({
    ...patchProperties(definition, {
      lines: { 'x-nullable': false },
    }),
    required: [
      'currency',
      'minor_unit_exponent',
      'base_fare_minor',
      'distance_fare_minor',
      'time_fare_minor',
      'subtotal_minor',
      'tax_minor',
      'tax_added_minor',
      'tax_included_minor',
      'fees_minor',
      'discount_minor',
      'total_minor',
      'tip_minor',
      'grand_total_minor',
      'lines',
    ],
  }),
  // Every charge-line field except the omitempty metadata (rule_id/name/
  // jurisdiction) is always serialized.
  'handler.RideReceiptChargeLine': (definition) => ({
    ...definition,
    required: [
      'code',
      'kind',
      'currency',
      'rate_type',
      'rate_bps',
      'fixed_minor',
      'taxable_base',
      'inclusive',
      'rounding_mode',
      'amount_minor',
    ],
  }),
  // Payment-method display metadata pointers are null when absent.
  'model.PaymentMethod': (definition) => ({
    ...patchProperties(definition, {
      exp_month: { 'x-nullable': true },
      exp_year: { 'x-nullable': true },
    }),
    required: ['id', 'method_type', 'brand', 'last4', 'exp_month', 'exp_year', 'created_at'],
  }),
  'model.RideTip': (definition) => ({
    ...patchProperties(definition, {
      payment_id: { 'x-nullable': true },
    }),
    required: ['id', 'ride_id', 'amount', 'currency', 'created_at'],
  }),
  // Payment domain DTOs (api_plans/[payments]_payment_domain_model.md):
  // pointer timestamp/method fields serialize JSON null when absent.
  'handler.PaymentPublicView': (definition) => patchProperties(definition, {
    method: { 'x-nullable': true },
    paid_at: { 'x-nullable': true },
    failed_at: { 'x-nullable': true },
  }),
  'handler.PaymentAttemptPublicView': (definition) => patchProperties(definition, {
    method: { 'x-nullable': true },
    finished_at: { 'x-nullable': true },
  }),
  'handler.PaymentDisputePublicView': (definition) => patchProperties(definition, {
    resolved_at: { 'x-nullable': true },
  }),
  'model.PaymentDispute': (definition) => patchProperties(definition, {
    resolved_at: { 'x-nullable': true },
  }),
  'model.PaymentReconciliationRecord': (definition) => patchProperties(definition, {
    payment_id: { 'x-nullable': true },
    attempt_id: { 'x-nullable': true },
  }),
  'handler.PaymentRefundRequest': (definition) => ({
    ...definition,
    required: ['amount_cents'],
  }),
  'handler.PaymentDisputeRequest': (definition) => ({
    ...definition,
    required: ['kind', 'amount_cents'],
  }),
  'handler.ResolvePaymentDisputeRequest': (definition) => ({
    ...definition,
    required: ['status'],
  }),
  'handler.PaymentReconcileRequest': (definition) => ({
    ...definition,
    required: ['provider', 'batch_id', 'lines'],
  }),
  'handler.PaymentReconcileLineRequest': (definition) => ({
    ...definition,
    required: ['line_id', 'provider_charge_id', 'amount_cents', 'currency'],
  }),
  // Rider promotions: effective_to is a nullable pointer; a redemption's
  // ride_id is nullable for legacy/quote rows and redemption is omitted on
  // pure quote evaluations.
  'handler.PromotionView': (definition) => patchProperties(definition, {
    effective_to: { 'x-nullable': true },
  }),
  'handler.PromotionRedemptionView': (definition) => patchProperties(definition, {
    ride_id: { 'x-nullable': true },
  }),
  'handler.ApplyPromotionResponse': (definition) => ({
    ...patchProperties(definition, {
      redemption: { 'x-nullable': true },
    }),
    required: ['message', 'redeemed', 'promotion', 'base_fare_cents', 'discount_cents', 'final_fare_cents', 'currency'],
  }),
  'handler.PromotionsResponse': (definition) => ({
    ...definition,
    required: ['promotions'],
  }),
  // Admin/support audit query (GET /api/v1/admin/audit-logs). Every entry
  // field is always serialized; actor_id is a pointer and is JSON null for
  // system rows; metadata is always a sanitized JSON object. next_cursor is
  // omitempty and absent on the last page.
  'handler.AuditLogEntry': (definition) => ({
    ...patchProperties(definition, {
      actor_id: { 'x-nullable': true },
    }),
    required: [
      'id',
      'actor_id',
      'actor_role',
      'actor_scope',
      'action',
      'resource_type',
      'resource_id',
      'request_id',
      'outcome',
      'metadata',
      'created_at',
    ],
  }),
  'handler.AuditLogListResponse': (definition) => ({
    ...definition,
    required: ['entries'],
  }),
};

// Keyed by the RAW operationId in docs/swagger.json (before method-name
// sanitization). Patches merge into the operation object.
export const operations = {
  'getDriver-me-earnings': {
    responses: {
      '200': {
        description: "Ledger summary in integer cents (RIDER_API_GUIDE.md 'Driver Earnings')",
        schema: { $ref: '#/definitions/client.EarningsSummary' },
      },
    },
  },
  'postDriver-earnings-withdraw': {
    responses: {
      '200': {
        description: 'Recorded ledger debit (negative amount_cents) plus updated summary',
        schema: { $ref: '#/definitions/client.WithdrawalResponse' },
      },
    },
  },
};

// Recorded in src/generated/manifest.json so the gap stays visible in review.
export const KNOWN_SPEC_GAPS = [
  {
    id: 'swagger-2',
    detail: 'docs/swagger.json remains Swagger 2.0 because swag emits 2.0 and the zero-dependency generator consumes it directly; the contract extensions x-error-registry, x-idempotency-registry and x-cursor-pagination plus required/nullable/enum metadata are already OpenAPI-3.1-shaped and the 3.1 document migration is phased until generator parity.',
  },
  {
    id: 'synthesized-operations',
    detail: 'cmd/openapi completes the legacy unannotated routes through explicit contractOverrides with typed response schemas (StubResponse/RideWithStopsResponse/RideListResponse/MessageResponse and the WebSocket 101 upgrade); no synthesized "200 OK without schema" operation remains.',
  },
  {
    id: 'error-responses',
    detail: 'Not every operation declares an error response. The generator injects a default response using handler.ErrorResponse in memory only, so ApiError always parses {"error":{"code","message"}}.',
  },
  {
    id: 'money-units',
    detail: 'The spec has no unit annotation. Ride/estimate/receipt amounts are major currency units, receipt.breakdown amounts are integer minor units scaled by breakdown.minor_unit_exponent (USD 2, JPY 0, KWD 3, ...), and driver earnings/withdrawal amounts are integer cents. Use src/money.ts and the response currency field; never hardcode a symbol.',
  },
  {
    id: 'websocket-messages',
    detail: 'GET /ws has no message schemas. src/ws.ts types ride.offer/ride.updated/driver.location/pong from RIDER_API_GUIDE.md, not from generated code.',
  },
  {
    id: 'untyped-objects',
    detail: 'Some definitions declare {} properties (RideListResponse.rides, GeocodeResponse.place, PlacesResponse.places, QueueResponse.queue). Generated Zod schemas preserve them as z.unknown().',
  },
  {
    id: 'nullable-fields',
    detail: 'Swagger 2.0 cannot express SQL NULL. x-nullable is injected in memory for the documented null ride / fare-audit fields so generated schemas accept them.',
  },
  {
    id: 'operation-ids',
    detail: 'Raw operationIds contain "-" and "ByID"; generated method names are sanitized to camelCase. OPERATIONS keeps both the sanitized key and the raw specOperationId.',
  },
  {
    id: 'required-error-envelope',
    detail: 'handler.ErrorResponse/ErrorDetail required fields, code enum and the x-error-registry are generated into docs/swagger.json by cmd/openapi; the overlay keeps the envelope required in memory as a defense against stale specs.',
  },
];
