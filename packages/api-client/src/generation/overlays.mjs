// Tooling-only patches applied IN MEMORY by scripts/generate.mjs.
//
// Nothing here changes docs/openapi.json (an OpenAPI 3.1 document), cmd/openapi,
// a Go handler, or the wire contract. It only fills response shapes that the
// source spec declares as an untyped object even though RIDER_API_GUIDE.md
// documents them exactly. Every other untyped response stays `unknown` on
// purpose: inventing a shape here would be a contract change and needs its own
// api_plans plan.

export const definitions = {
  'ClientEarnings': {
    type: 'object',
    description: 'Ledger-derived earnings. MONEY IS INTEGER CENTS here (1250 = 12.50); ride/estimate amounts are major units while receipts expose integer minor-unit breakdowns only.',
    properties: {
      available_cents: { type: 'integer' },
      pending_cents: { type: 'integer' },
      cash_pending_cents: { type: 'integer' },
      cash_confirmed_cents: { type: 'integer' },
      cash_total_cents: { type: 'integer' },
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
      'cash_pending_cents',
      'cash_confirmed_cents',
      'cash_total_cents',
      'withdrawn_cents',
      'lifetime_cents',
      'currency',
      'month_total_cents',
      'month_trips',
      'completed_trips',
      'months',
    ],
  },
  'ClientEarningsSummary': {
    type: 'object',
    properties: { earnings: { $ref: '#/components/schemas/ClientEarnings' } },
    required: ['earnings'],
  },
  'ClientWithdrawalResponse': {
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
      earnings: { $ref: '#/components/schemas/ClientEarnings' },
    },
    required: ['withdrawal', 'earnings'],
  },
};

function applyNullable(schema) {
  if (Array.isArray(schema.type)) {
    return schema.type.includes('null') ? schema : { ...schema, type: [...schema.type, 'null'] };
  }
  if (typeof schema.type === 'string') {
    return { ...schema, type: [schema.type, 'null'] };
  }
  return { ...schema, anyOf: [schema, { type: 'null' }] };
}

function patchProperties(definition, patches) {
  if (!definition) return definition;
  const properties = { ...(definition.properties ?? {}) };
  for (const [name, rawPatch] of Object.entries(patches)) {
    const { nullable, ...patch } = rawPatch ?? {};
    let merged = { ...(properties[name] ?? {}), ...patch };
    if (nullable === true) merged = applyNullable(merged);
    properties[name] = merged;
  }
  return { ...definition, properties };
}

// Explicit payment selection (migration 051) is exactly one of a saved
// payment_method_id or payment_method_type "cash". Swag emits both as optional
// properties; split them into an OpenAPI oneOf so the generated Zod schema
// rejects an omitted/null/bad-type selection instead of advertising the old
// nullable unlink/default behavior. Cross-field "both supplied" rejection
// remains a server handler check (the generator collapses oneOf to z.union).
function paymentSelectionDefinition(definition, variants) {
  if (!definition) return definition;
  const properties = { ...(definition.properties ?? {}) };
  const idProp = properties.payment_method_id;
  const typeProp = properties.payment_method_type;
  delete properties.payment_method_id;
  delete properties.payment_method_type;
  const baseRequired = definition.required ?? [];
  const branches = variants.map((variant) => {
    const source = variant === 'payment_method_id' ? idProp : typeProp;
    const schema = variant === 'payment_method_id'
      ? { ...(source ?? {}), type: 'string' }
      : { ...(source ?? {}), type: 'string', enum: ['cash'] };
    return {
      type: 'object',
      properties: { ...properties, [variant]: schema },
      required: [...new Set([...baseRequired, variant])],
    };
  });
  return {
    ...(definition.description ? { description: definition.description } : {}),
    oneOf: branches,
  };
}

// The OpenAPI 3.1 document expresses nullability with JSON Schema type unions
// (`type: ["string", "null"]`). These overlays keep the documented SQL NULL
// fields honest where swag's Go-to-schema emitter still drops pointer
// nullability, without changing the wire contract or the Go structs.
export const definitionPatches = {
  // The Go handler always sends {"error":{"code","message"}}. Swag emits the
  // fields as optional, so the generated envelope would accept bodies like
  // {"message":"nope"}; require the fields the wire contract guarantees.
  'HandlerErrorDetail': (definition) => ({ ...definition, required: ['code', 'message'] }),
  'HandlerErrorResponse': (definition) => ({ ...definition, required: ['error'] }),
  'HandlerRideWithStopsResponse': (definition) => patchProperties(definition, { ride: { nullable: true } }),
  // History/ratings cursor envelopes:
  // rides/ratings/stops and has_more are always serialized; next_cursor is
  // omitempty and absent on the final page.
  'HandlerRideListResponse': (definition) => ({
    ...definition,
    required: ['rides', 'has_more', 'stops'],
  }),
  'HandlerRatingListResponse': (definition) => ({
    ...definition,
    required: ['ratings', 'has_more'],
  }),
  // Every pointer field in internal/model.Ride is emitted as JSON null when
  // unset. Declare them nullable; otherwise a successful POST /rides fails
  // response validation on accepted_at/driver_id/etc. and the rider UI shows
  // a network error for a ride that was actually created.
  'ModelRide': (definition) => {
    const patched = patchProperties(definition, {
      driver_id: { nullable: true },
      fare_region_id: { nullable: true },
      fare_rate_id: { nullable: true },
      fare_currency: { nullable: true },
      grade_uplift_pct: { nullable: true },
      grade_ascent_m: { nullable: true },
      actual_distance_m: { nullable: true },
      actual_duration_s: { nullable: true },
      payment_method_id: { nullable: true },
      payment_method_type: { enum: ['cash', 'card', 'wallet'] },
      payment_status: { enum: ['pending', 'paid', 'failed'] },
      payment_paid_at: { nullable: true },
      payment_failed_at: { nullable: true },
      cash_payment_reported_at: { nullable: true },
      requested_at: { nullable: true },
      accepted_at: { nullable: true },
      driver_arrived_at: { nullable: true },
      started_at: { nullable: true },
      completed_at: { nullable: true },
      cancelled_at: { nullable: true },
      // Additive cancellation snapshot pointers (migration 046).
      cancellation_fee_policy_id: { nullable: true },
      cancellation_assessed_at: { nullable: true },
      // Additive road-edge snapped ride coordinates (migration 052): optional
      // nullable pointers, omitted when the itinerary is an estimate/uncovered.
      pickup_snapped_lat: { nullable: true },
      pickup_snapped_lng: { nullable: true },
      dropoff_snapped_lat: { nullable: true },
      dropoff_snapped_lng: { nullable: true },
    });
    // The legacy cancellation_fee float mirror is removed from the model/API;
    // strip it defensively when overlaying a stale pre-cleanup spec.
    const properties = { ...(patched.properties ?? {}) };
    delete properties.cancellation_fee;
    return { ...patched, properties };
  },
  // Cancellation reason/note body on POST /rides/:id/cancel and the driver
  // cancel route. reason_code is required; only reason_code and note exist.
  'HandlerCancelRideRequest': (definition) => ({
    ...definition,
    properties: {
      reason_code: { ...(definition.properties?.reason_code ?? {}), type: 'string' },
      note: { ...(definition.properties?.note ?? {}), type: 'string' },
    },
    required: ['reason_code'],
  }),
  // Receipt cancellation section (additive, omitempty): fee_cents/currency are
  // always serialized when the section is present; payment is rider-only and
  // omitted for drivers/free cancellations.
  'HandlerRideReceiptCancellation': (definition) => ({
    ...definition,
    required: ['fee_cents', 'currency'],
  }),
  // Ride stop progress (migration 048): status is the enum; passed_at is a
  // pointer timestamp that serializes JSON null until the stop passes. The
  // additive road-edge snapped coordinates (migration 052) are optional
  // nullable pointers (omitted on estimates/uncovered/legacy rows).
  'ModelRideStop': (definition) => patchProperties(definition, {
    status: { enum: ['pending', 'passed'] },
    passed_at: { nullable: true },
    snapped_lat: { nullable: true },
    snapped_lng: { nullable: true },
  }),
  'HandlerRideStopProgressResponse': (definition) => ({
    ...definition,
    required: ['ride_id', 'stop'],
  }),
  // POST /rides and PUT /rides/:id/payment explicitly select exactly one of a
  // saved payment_method_id (UUID string) or payment_method_type "cash"
  // (migration 051). Explicit null is invalid (never unlink/Cash), there is no
  // implicit default lookup, and expected_version is an optional nullable
  // pointer (JSON null == omitted).
  'HandlerRideRequest': (definition) => paymentSelectionDefinition(definition, [
    'payment_method_id',
    'payment_method_type',
  ]),
  'HandlerUpdateRidePaymentMethodRequest': (definition) => paymentSelectionDefinition(
    patchProperties(definition, { expected_version: { nullable: true } }),
    ['payment_method_id', 'payment_method_type'],
  ),
  // Optional expected_version guards for the versioned aggregate writes. The
  // Go fields are *int64, so JSON null decodes as nil (equivalent to omitted).
  'HandlerChangeDestinationRequest': (definition) => patchProperties(definition, {
    expected_version: { nullable: true },
  }),
  'HandlerUpdateDriverRequest': (definition) => patchProperties(definition, {
    expected_version: { nullable: true },
  }),
  'HandlerUpdateRiderRequest': (definition) => patchProperties(definition, {
    expected_version: { nullable: true },
  }),
  'HandlerUpdateStatusRequest': (definition) => patchProperties(definition, {
    expected_version: { nullable: true },
  }),
  'HandlerTipRequest': (definition) => ({
    ...definition,
    properties: {
      amount_cents: { type: 'integer' },
      payment_method_id: { ...applyNullable({ type: 'string' }) },
    },
    required: ['amount_cents'],
  }),
  'HandlerPaymentMethodRequest': (definition) => ({
    ...definition,
    required: ['method_type'],
  }),
  'HandlerPaymentMethodListResponse': (definition) => ({
    ...definition,
    required: ['payment_methods'],
  }),
  'HandlerPaymentMethodResponse': (definition) => ({
    ...definition,
    required: ['message', 'payment_method'],
  }),
  'HandlerMessageResponse': (definition) => ({
    ...definition,
    required: ['message'],
  }),
  // POST /api/v1/rider/favorites requires name, lat and lng; address, provider
  // and place_id are optional, and explicit place_id: null is accepted.
  'HandlerFavoriteRequest': (definition) => ({
    ...patchProperties(definition, {
      place_id: { nullable: true },
    }),
    required: ['name', 'lat', 'lng'],
  }),
  'HandlerFavoriteListResponse': (definition) => ({
    ...definition,
    required: ['favorites'],
  }),
  'HandlerFavoriteResponse': (definition) => ({
    ...definition,
    required: ['message', 'favorite'],
  }),
  // place_id is a pointer: JSON null when the favorite has no provider place.
  'ModelFavorite': (definition) => ({
    ...patchProperties(definition, {
      place_id: { nullable: true },
    }),
    required: ['id', 'name', 'lat', 'lng', 'address', 'provider', 'place_id', 'created_at', 'updated_at'],
  }),
  'HandlerPreferencesResponse': (definition) => ({
    ...definition,
    required: ['preferences'],
  }),
  'HandlerTipResponse': (definition) => ({
    ...definition,
    required: ['tip'],
  }),
  'HandlerPaymentAttemptResponse': (definition) => ({
    ...definition,
    required: ['ride'],
  }),
  // Receipt money is integer minor units only in receipt.breakdown (and the
  // ledger-derived payment/cancellation summaries). The legacy major-unit
  // float duplicates are removed; strip them defensively when overlaying a
  // stale pre-cleanup spec. A ride without a stored breakdown fails closed.
  'HandlerRideReceiptResponse': (definition) => {
    const receipt = definition?.properties?.receipt;
    if (!receipt) return definition;
    const receiptProperties = { ...(receipt.properties ?? {}) };
    delete receiptProperties.base_fare;
    delete receiptProperties.distance_fare;
    delete receiptProperties.time_fare;
    delete receiptProperties.total;
    delete receiptProperties.tip_amount;
    return {
      ...definition,
      properties: {
        ...definition.properties,
        receipt: { ...receipt, properties: receiptProperties },
      },
    };
  },
  'HandlerRideReceiptBreakdown': (definition) => ({
    ...definition,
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
  'HandlerRideReceiptChargeLine': (definition) => ({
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
  // Payment-method display metadata pointers are null when absent. is_default
  // is always serialized (false on create, true on the chosen default), so it
  // is additive to old consumers but required in the current response shape.
  'ModelPaymentMethod': (definition) => ({
    ...patchProperties(definition, {
      exp_month: { nullable: true },
      exp_year: { nullable: true },
    }),
    required: ['id', 'method_type', 'brand', 'last4', 'exp_month', 'exp_year', 'created_at', 'is_default'],
  }),
  // Driver vehicle details (migration 050): the response always serializes
  // the full active row (or null for vehicle on GET when unset). The PUT body
  // requires the six mutable fields; expected_version is optional and nullable.
  'ModelDriverVehicle': (definition) => ({
    ...definition,
    required: [
      'id',
      'driver_id',
      'make',
      'model',
      'color',
      'year',
      'plate_number',
      'vehicle_type',
      'is_active',
      'created_at',
      'updated_at',
      'version',
    ],
  }),
  'HandlerDriverVehicleResponse': (definition) => ({
    ...definition,
    required: ['vehicle'],
  }),
  'HandlerPutDriverVehicleRequest': (definition) => ({
    ...patchProperties(definition, { expected_version: { nullable: true } }),
    required: ['make', 'model', 'color', 'year', 'plate_number', 'vehicle_type'],
  }),
  // Cash payment-received confirmation body is optional; expected_version is a
  // nullable pointer (JSON null == omitted).
  'HandlerConfirmCashReceivedRequest': (definition) => patchProperties(definition, {
    expected_version: { nullable: true },
  }),
  // Payment snapshots are non-sensitive display metadata: method_type is
  // always serialized; Cash carries method_type "cash" with brand/last4
  // omitted (optional), while saved card/wallet rows include them.
  'HandlerPaymentMethodSnapshotView': (definition) => ({
    ...patchProperties(definition, {
      method_type: { type: 'string', enum: ['cash', 'card', 'wallet'] },
    }),
    required: ['method_type'],
  }),
  // Receipt payment summary additive Cash/card/wallet method snapshot.
  'HandlerRideReceiptPayment': (definition) => patchProperties(definition, {
    payment_method_type: { type: 'string', enum: ['cash', 'card', 'wallet'] },
  }),
  // Admin ride list projection additive payment method snapshot (still
  // coordinate-free / PII-minimized).
  'HandlerAdminRideListItem': (definition) => patchProperties(definition, {
    payment_method_type: { type: 'string', enum: ['cash', 'card', 'wallet'] },
  }),
  // Admin ride detail itinerary stays coordinate-free (AdminRideStop carries no
  // raw or snapped coordinates). Both fields are always serialized.
  'HandlerAdminRideDetailResponse': (definition) => ({
    ...definition,
    required: ['ride', 'stops'],
  }),
  'HandlerAdminRideStop': (definition) => ({
    ...patchProperties(definition, {
      passed_at: { nullable: true },
    }),
    required: [
      'id',
      'ride_id',
      'sequence',
      'kind',
      'address',
      'status',
      'passed_at',
      'created_at',
      'updated_at',
    ],
  }),
  // Route responses carry required additive snapped_waypoints: ordered
  // coordinate-only pickup, stops..., dropoff records matching request order
  // (no kind/sequence). Estimated entries omit/null the snapped pair.
  'HandlerSnappedWaypoint': (definition) => ({
    ...patchProperties(definition, {
      snapped_lat: { nullable: true },
      snapped_lng: { nullable: true },
    }),
    required: ['raw_lat', 'raw_lng'],
  }),
  'HandlerNavigationRouteResponse': (definition) => ({
    ...definition,
    required: ['snapped_waypoints'],
  }),
  'ModelRideTip': (definition) => ({
    ...definition,
    properties: {
      id: { type: 'string' },
      ride_id: { type: 'string' },
      amount_cents: { type: 'integer' },
      currency: { type: 'string' },
      payment_id: applyNullable({ type: 'string' }),
      created_at: { type: 'string' },
    },
    required: ['id', 'ride_id', 'amount_cents', 'currency', 'created_at'],
  }),
  // Payment domain DTOs (api_plans/STATUS.md [payments]):
  // pointer timestamp/method fields serialize JSON null when absent.
  'HandlerPaymentPublicView': (definition) => patchProperties(definition, {
    method: { nullable: true },
    paid_at: { nullable: true },
    failed_at: { nullable: true },
  }),
  'HandlerPaymentAttemptPublicView': (definition) => patchProperties(definition, {
    method: { nullable: true },
    finished_at: { nullable: true },
  }),
  'HandlerPaymentDisputePublicView': (definition) => patchProperties(definition, {
    resolved_at: { nullable: true },
  }),
  'ModelPaymentDispute': (definition) => patchProperties(definition, {
    resolved_at: { nullable: true },
  }),
  'ModelPaymentReconciliationRecord': (definition) => patchProperties(definition, {
    payment_id: { nullable: true },
    attempt_id: { nullable: true },
  }),
  'HandlerPaymentRefundRequest': (definition) => ({
    ...definition,
    required: ['amount_cents'],
  }),
  'HandlerPaymentDisputeRequest': (definition) => ({
    ...definition,
    required: ['kind', 'amount_cents'],
  }),
  'HandlerResolvePaymentDisputeRequest': (definition) => ({
    ...definition,
    required: ['status'],
  }),
  'HandlerPaymentReconcileRequest': (definition) => ({
    ...definition,
    required: ['provider', 'batch_id', 'lines'],
  }),
  'HandlerPaymentReconcileLineRequest': (definition) => ({
    ...definition,
    required: ['line_id', 'provider_charge_id', 'amount_cents', 'currency'],
  }),
  // Rider promotions: effective_to is a nullable pointer; a redemption's
  // ride_id is nullable for legacy/quote rows and redemption is omitted on
  // pure quote evaluations.
  'HandlerPromotionView': (definition) => patchProperties(definition, {
    effective_to: { nullable: true },
  }),
  'HandlerPromotionRedemptionView': (definition) => patchProperties(definition, {
    ride_id: { nullable: true },
  }),
  'HandlerApplyPromotionResponse': (definition) => ({
    ...patchProperties(definition, {
      redemption: { nullable: true },
    }),
    required: ['message', 'redeemed', 'promotion', 'base_fare_cents', 'discount_cents', 'final_fare_cents', 'currency'],
  }),
  'HandlerPromotionsResponse': (definition) => ({
    ...definition,
    required: ['promotions'],
  }),
  // Admin/support audit query (GET /api/v1/admin/audit-logs). Every entry
  // field is always serialized; actor_id is a pointer and is JSON null for
  // system rows; metadata is always a sanitized JSON object. next_cursor is
  // omitempty and absent on the last page.
  'HandlerAuditLogEntry': (definition) => ({
    ...patchProperties(definition, {
      actor_id: { nullable: true },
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
  'HandlerAuditLogListResponse': (definition) => ({
    ...definition,
    required: ['entries'],
  }),
};

// Keyed by the RAW operationId in docs/openapi.json (before method-name
// sanitization). Patches merge into the operation object.
export const operations = {
  'getDriver-me-earnings': {
    responses: {
      '200': {
        description: "Ledger summary in integer cents (RIDER_API_GUIDE.md 'Driver Earnings')",
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ClientEarningsSummary' },
          },
        },
      },
    },
  },
  'postDriver-earnings-withdraw': {
    responses: {
      '200': {
        description: 'Recorded ledger debit (negative amount_cents) plus updated summary',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/ClientWithdrawalResponse' },
          },
        },
      },
    },
  },
};

// Recorded in src/generated/manifest.json so the gap stays visible in review.
export const KNOWN_SPEC_GAPS = [
  {
    id: 'synthesized-operations',
    detail: 'cmd/openapi completes the legacy unannotated routes through explicit contractOverrides with typed response schemas (StubResponse/RideWithStopsResponse/RideListResponse/MessageResponse and the WebSocket 101 upgrade); no synthesized "200 OK without schema" operation remains.',
  },
  {
    id: 'error-responses',
    detail: 'Not every operation declares an error response. The generator injects a default response using HandlerErrorResponse in memory only, so ApiError always parses {"error":{"code","message"}}.',
  },
  {
    id: 'money-units',
    detail: 'The spec has no unit annotation. Ride/estimate amounts are major currency units; receipt.breakdown, tip, cancellation-fee and payment amounts are integer minor units scaled by the declared currency exponent (USD 2, JPY 0, KWD 3, ...), and driver earnings/withdrawal amounts are integer cents. Use src/money.ts and the response currency field; never hardcode a symbol.',
  },
  {
    id: 'websocket-messages',
    detail: 'GET /ws has no message schemas. src/ws.ts types ride.offer/ride.updated/ride.stop_progress/driver.location/pong from RIDER_API_GUIDE.md, not from generated code.',
  },
  {
    id: 'untyped-objects',
    detail: 'Some definitions declare {} properties (GeocodeResponse.place, PlacesResponse.places, QueueResponse.queue). Generated Zod schemas preserve them as z.unknown().',
  },
  {
    id: 'operation-ids',
    detail: 'Raw operationIds contain "-" and "ByID"; generated method names are sanitized to camelCase. OPERATIONS keeps both the sanitized key and the raw specOperationId.',
  },
  {
    id: 'required-error-envelope',
    detail: 'HandlerErrorResponse/HandlerErrorDetail required fields, code enum and the x-error-registry are generated into docs/openapi.json by cmd/openapi; the overlay keeps the envelope required in memory as a defense against stale specs.',
  },
];
