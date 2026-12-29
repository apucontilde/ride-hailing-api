import { PixelRatio } from 'react-native';
import { CancellationSheet, type CancellationPreviewView } from '@poc/ui';
import {
  driverCancellationOptionCost,
  driverCancellationOptionDeadline,
} from './cancellationShared';
import { DRIVER_CANCELLATION_NOTE_MAX } from './driverCancellationFlow';

interface DriverCancelSheetProps {
  readonly preview: CancellationPreviewView | undefined;
  readonly loading: boolean;
  readonly previewError?: string;
  readonly selectedReasonCode?: string;
  readonly note: string;
  readonly submitting: boolean;
  readonly submitError?: string;
  readonly nowMs: number;
  readonly onRetryPreview: () => void;
  readonly onSelectReason: (reasonCode: string) => void;
  readonly onNoteChange: (note: string) => void;
  readonly onConfirm: () => void;
  readonly onDismiss: () => void;
}

/** Driver composition over the shared cancellation sheet primitive. */
export function DriverCancelSheet({
  preview,
  loading,
  previewError,
  selectedReasonCode,
  note,
  submitting,
  submitError,
  nowMs,
  onRetryPreview,
  onSelectReason,
  onNoteChange,
  onConfirm,
  onDismiss,
}: DriverCancelSheetProps) {
  const textScale = Math.max(1, PixelRatio.getFontScale());
  return (
    <CancellationSheet
      title="Cancel ride?"
      eyebrow="CANCELLATION"
      description="Choose a reason. Fees and waivers are determined by the server."
      loading={loading}
      loadingLabel="Loading cancellation options…"
      previewError={previewError}
      onRetryPreview={onRetryPreview}
      retryLabel="Retry"
      options={preview?.options ?? []}
      selectedReasonCode={selectedReasonCode}
      onSelectReason={onSelectReason}
      note={note}
      onNoteChange={onNoteChange}
      noteLabel="Add a note (optional)"
      notePlaceholder="Tell us what happened"
      noteMaxLength={DRIVER_CANCELLATION_NOTE_MAX}
      optionCost={(option) => driverCancellationOptionCost(option)}
      deadlineHint={(option) => driverCancellationOptionDeadline(option, nowMs)}
      submitError={submitError}
      busy={submitting}
      confirmLabel="Confirm cancellation"
      busyLabel="Cancelling…"
      dismissLabel="Keep ride"
      onConfirm={onConfirm}
      onDismiss={onDismiss}
      emptyLabel="Cancellation is not available for this ride right now."
      textScale={textScale}
      testIDPrefix="driver-cancel"
    />
  );
}
