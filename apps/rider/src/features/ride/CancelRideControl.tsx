import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { Button, CancellationSheet, ErrorRow, useTheme } from '@poc/ui';
import { apiFailureMessage, riderApi } from '../../services/api';
import { newIdempotencyKey } from '../../services/idempotency';
import { useTextScale } from '../a11y/textScale';
import {
  buildCancellationRequest,
  cancellationDeadlineExpired,
  cancellationDeadlineKey,
  cancellationOptionCost,
  cancellationOptionDeadlineHint,
  isCancellationPreviewCurrent,
  parseRiderCancellationPreview,
  selectCancellationReason,
  type CancellationSubmitOutcome,
} from './cancelFlow';
import { canCancelRide } from './state';

export interface CancelRideConfirmInput {
  readonly rideId: string;
  readonly reasonCode: string;
  readonly note?: string;
  readonly idempotencyKey: string;
}

export interface CancelRideControlProps {
  readonly rideId: string | undefined;
  readonly status: string | undefined;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly onConfirmCancel: (input: CancelRideConfirmInput) => Promise<CancellationSubmitOutcome>;
  readonly onRefreshRide?: (() => void) | undefined;
  readonly clock?: (() => number) | undefined;
}

/**
 * Server-authoritative cancellation entry + sheet. Options/fees are fetched
 * fresh on every open, never cached or fabricated; one confirm attempt uses one
 * idempotency key and never retries automatically.
 */
export function CancelRideControl({
  rideId,
  status,
  busy,
  error,
  onConfirmCancel,
  onRefreshRide,
  clock,
}: CancelRideControlProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<ReturnType<typeof parseRiderCancellationPreview> | undefined>(undefined);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | undefined>(undefined);
  const [selectedReasonCode, setSelectedReasonCode] = useState<string | undefined>(undefined);
  const [note, setNote] = useState('');
  const [submitError, setSubmitError] = useState<string | undefined>(undefined);
  const [submitting, setSubmitting] = useState(false);
  const [nowMs, setNowMs] = useState(() => (clock ? clock() : Date.now()));

  const rideIdRef = useRef(rideId);
  rideIdRef.current = rideId;
  const onRefreshRideRef = useRef(onRefreshRide);
  onRefreshRideRef.current = onRefreshRide;
  const previewGenerationRef = useRef(0);
  const deadlineKeysRef = useRef<Set<string>>(new Set());
  const submittingRef = useRef(false);

  const now = useCallback((): number => (clock ? clock() : Date.now()), [clock]);

  const resetSheetState = useCallback((): void => {
    previewGenerationRef.current += 1;
    deadlineKeysRef.current = new Set();
    setPreview(undefined);
    setPreviewLoading(false);
    setPreviewError(undefined);
    setSelectedReasonCode(undefined);
    setNote('');
    setSubmitError(undefined);
  }, []);

  useEffect(() => {
    previewGenerationRef.current += 1;
    submittingRef.current = false;
    setSubmitting(false);
    setOpen(false);
    resetSheetState();
  }, [rideId, resetSheetState]);

  useEffect(() => {
    if (!open) return;
    const tick = (): void => setNowMs(now());
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [open, now]);

  // A server-driven status change (driver starts trip/arrives/cancels) closes
  // the sheet and never forces a stale cancellation against the new stage.
  useEffect(() => {
    if (!open) return;
    if (rideId !== undefined && canCancelRide(status)) return;
    previewGenerationRef.current += 1;
    setOpen(false);
    resetSheetState();
  }, [open, rideId, status, resetSheetState]);

  const loadPreview = useCallback(async (): Promise<void> => {
    const id = rideIdRef.current;
    if (!id) return;
    const generation = previewGenerationRef.current + 1;
    previewGenerationRef.current = generation;
    setPreviewLoading(true);
    setPreviewError(undefined);
    try {
      const response = await riderApi.cancellationOptions(id);
      if (generation !== previewGenerationRef.current) return;
      if (rideIdRef.current !== id) return;
      const parsed = parseRiderCancellationPreview(response, id);
      if (!isCancellationPreviewCurrent({
        requestGeneration: generation,
        currentGeneration: previewGenerationRef.current,
        requestRideId: id,
        currentRideId: rideIdRef.current,
        previewRideId: parsed.rideId,
      })) {
        setPreview(undefined);
        setSelectedReasonCode(undefined);
        setPreviewError('Cancellation options did not match this ride.');
        setPreviewLoading(false);
        return;
      }
      setPreview(parsed);
      setSelectedReasonCode((current) => selectCancellationReason(parsed.options, current));
      setPreviewLoading(false);
      if (parsed.cancellable !== true || parsed.options.length === 0) {
        onRefreshRideRef.current?.();
      }
    } catch (cause) {
      if (generation !== previewGenerationRef.current) return;
      if (rideIdRef.current !== id) return;
      setPreview(undefined);
      setSelectedReasonCode(undefined);
      setPreviewError(apiFailureMessage(cause));
      setPreviewLoading(false);
    }
  }, []);

  const openSheet = (): void => {
    if (!rideId || !canCancelRide(status) || busy) return;
    resetSheetState();
    setOpen(true);
    setNowMs(now());
    void loadPreview();
  };

  const closeSheet = (): void => {
    if (submittingRef.current || busy) return;
    previewGenerationRef.current += 1;
    setOpen(false);
    resetSheetState();
  };

  const cancellableStatus = canCancelRide(status);
  const serverOptions = cancellableStatus && preview?.cancellable === true
    ? preview.options
    : [];

  useEffect(() => {
    if (!open || previewLoading || submitting || preview?.cancellable !== true || !cancellableStatus) {
      return;
    }
    for (const option of preview.options) {
      if (!cancellationDeadlineExpired(option, nowMs)) continue;
      const key = cancellationDeadlineKey(option);
      if (key === undefined || deadlineKeysRef.current.has(key)) continue;
      deadlineKeysRef.current.add(key);
      void loadPreview();
      return;
    }
  }, [open, previewLoading, submitting, preview, cancellableStatus, nowMs, loadPreview]);

  const handleConfirm = async (): Promise<void> => {
    if (!rideId || submittingRef.current || busy || previewLoading) return;
    if (preview?.cancellable !== true) return;
    const selected = preview.options.find((option) => option.reasonCode === selectedReasonCode);
    if (!selected) return;
    const request = buildCancellationRequest({
      rideId,
      reasonCode: selected.reasonCode,
      note,
      idempotencyKey: newIdempotencyKey(),
    });
    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(undefined);
    try {
      const outcome = await onConfirmCancel({
        rideId: request.rideId,
        reasonCode: request.reasonCode,
        ...(request.note !== undefined ? { note: request.note } : {}),
        idempotencyKey: request.idempotencyKey,
      });
      if (outcome.kind === 'cancelled') {
        setOpen(false);
        resetSheetState();
        return;
      }
      if (outcome.kind === 'stale') return;
      setSubmitError(outcome.message);
      if (outcome.kind === 'conflict' || outcome.kind === 'ambiguous') {
        const refreshedRide = outcome.reconciled?.ride;
        if (
          outcome.reconciled !== undefined
          && (
            refreshedRide === null
            || refreshedRide?.status === 'cancelled'
            || refreshedRide?.status === 'no_driver_available'
            || refreshedRide?.status === 'completed'
          )
        ) {
          previewGenerationRef.current += 1;
          setOpen(false);
          resetSheetState();
        }
      }
    } catch (cause) {
      setSubmitError(apiFailureMessage(cause));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  if (!open) {
    if (!cancellableStatus) {
      // A conflict refresh can move the ride out of the cancellable window; keep
      // the public API error visible until the next authoritative ride change.
      return error ? <ErrorRow testID="rider-cancel-error" message={error} variant="banner" /> : null;
    }
    return (
      <View testID="rider-cancel-open" style={{ gap: theme.space[2] }}>
        <Button
          testID="rider-cancel-ride"
          label="Cancel ride"
          icon="x"
          variant="quiet"
          onPress={openSheet}
          disabled={busy || rideId === undefined}
          textScale={textScale}
        />
        {error ? <ErrorRow testID="rider-cancel-error" message={error} variant="banner" /> : null}
      </View>
    );
  }

  const emptyLabel = !cancellableStatus
    ? 'Cancellation is not available for this ride right now.'
    : preview !== undefined && (preview.cancellable !== true || preview.options.length === 0)
      ? preview.status.length > 0
        ? `Cancellation is not available for this ride right now (status: ${preview.status}).`
        : 'Cancellation is not available for this ride right now.'
      : undefined;

  return (
    <CancellationSheet
      title="Cancel ride?"
      eyebrow="CANCELLATION"
      description="Choose a reason to see the server-provided fee before cancelling."
      loading={previewLoading && cancellableStatus}
      previewError={previewError}
      onRetryPreview={() => void loadPreview()}
      options={serverOptions}
      selectedReasonCode={selectCancellationReason(serverOptions, selectedReasonCode)}
      onSelectReason={(reasonCode) => {
        setSubmitError(undefined);
        setSelectedReasonCode(reasonCode);
      }}
      note={note}
      onNoteChange={setNote}
      noteMaxLength={500}
      optionCost={(option) => cancellationOptionCost(option, preview?.currency)}
      deadlineHint={(option) => cancellationOptionDeadlineHint(option, nowMs)}
      submitError={submitError ?? error}
      busy={busy || submitting}
      onConfirm={() => void handleConfirm()}
      onDismiss={closeSheet}
      dismissDisabled={busy || submitting}
      emptyLabel={emptyLabel}
      textScale={textScale}
      testIDPrefix="rider-cancel"
    />
  );
}
