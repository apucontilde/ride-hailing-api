import { Pressable, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, metaText, numericText } from '../theme/style';
import { Button } from './Button';
import { ErrorRow } from './ErrorRow';
import { Sheet } from './Sheet';
import { TextField } from './TextField';
import {
  canConfirmCancellation,
  cancellationReasonTestID,
  resolveCancellationTestIDs,
  type CancellationOptionView,
  type CancellationSheetProps,
} from './cancellation';

/**
 * Role-agnostic cancellation sheet: server-provided reasons/fee preview, an
 * optional bounded note, explicit error/retry, and one confirm/dismiss pair.
 * Copy/cost formatting and selectors come from props; no role branching here.
 */
export function CancellationSheet({
  title,
  eyebrow,
  description,
  loading = false,
  loadingLabel = 'Loading cancellation options…',
  previewError,
  onRetryPreview,
  retryLabel = 'Retry',
  options,
  selectedReasonCode,
  onSelectReason,
  note,
  onNoteChange,
  noteLabel = 'Add a note (optional)',
  notePlaceholder = 'Tell us what happened',
  noteMaxLength = 500,
  optionCost,
  deadlineHint,
  submitError,
  busy = false,
  confirmLabel = 'Confirm cancellation',
  busyLabel = 'Cancelling…',
  dismissLabel = 'Keep ride',
  onConfirm,
  onDismiss,
  dismissDisabled = false,
  emptyLabel = 'Cancellation is not available for this ride right now.',
  textScale = 1,
  density = 'comfortable',
  mode,
  testIDPrefix,
  testIDs,
}: CancellationSheetProps) {
  const theme = useTheme(mode);
  const resolved = resolveCancellationTestIDs(testIDPrefix, testIDs);
  const selected = options.find((option) => option.reasonCode === selectedReasonCode);
  const confirmDisabled = !canConfirmCancellation({
    loading,
    busy,
    cancellable: !previewError && options.length > 0,
    optionCount: options.length,
    selectedReasonCode,
  });

  return (
    <View testID={resolved.root}>
      <Sheet title={title} eyebrow={eyebrow} density={density} mode={mode}>
        {description ? (
          <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
            {description}
          </Text>
        ) : null}
        {loading ? (
          <Text
            testID={resolved.loading}
            accessibilityLiveRegion="polite"
            style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}
          >
            {loadingLabel}
          </Text>
        ) : null}
        {!loading && previewError ? (
          <ErrorRow
            testID={resolved.error}
            message={previewError}
            onRetry={onRetryPreview}
            retryLabel={retryLabel}
            variant="banner"
            density={density}
            mode={mode}
          />
        ) : null}
        {!loading && !previewError && options.length === 0 ? (
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}
          >
            {emptyLabel}
          </Text>
        ) : null}
        {!loading && options.length > 0 ? (
          <View accessibilityRole="radiogroup" style={{ gap: theme.space[2] }}>
            {options.map((option: CancellationOptionView) => {
              const selectedOption = option.reasonCode === selectedReasonCode;
              const cost = optionCost(option);
              const hint = deadlineHint?.(option);
              return (
                <Pressable
                  key={option.reasonCode}
                  testID={cancellationReasonTestID(resolved, option.reasonCode)}
                  accessibilityRole="radio"
                  accessibilityLabel={`${option.label}, ${cost.primary}${cost.detail ? `, ${cost.detail}` : ''}`}
                  accessibilityState={{ checked: selectedOption, selected: selectedOption, disabled: busy }}
                  disabled={busy}
                  onPress={() => onSelectReason(option.reasonCode)}
                  style={{
                    minHeight: theme.size.touchMin,
                    gap: theme.space[1],
                    paddingHorizontal: theme.space[2],
                    paddingVertical: theme.space[2],
                    backgroundColor: selectedOption ? theme.color.bg : theme.color.surface,
                    borderColor: selectedOption ? theme.color.action : theme.color.line,
                    borderWidth: theme.border.width,
                    borderRadius: theme.radius.md,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}>
                    <Text style={{ color: theme.color.fg, ...bodyText(theme), flex: 1, fontSize: theme.font.body * textScale }}>
                      {option.label}
                    </Text>
                    <Text style={{ color: theme.color.fg, ...numericText(theme), fontSize: theme.font.body * textScale }}>
                      {cost.primary}
                    </Text>
                  </View>
                  {cost.detail ? (
                    <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                      {cost.detail}
                    </Text>
                  ) : null}
                  {hint ? (
                    <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                      {hint}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ) : null}
        {!loading && !previewError && options.length > 0 ? (
          <View
            testID={resolved.fee}
            style={{
              gap: theme.space[1],
              padding: theme.space[2],
              backgroundColor: theme.color.bg,
              borderRadius: theme.radius.md,
            }}
          >
            <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
              Cancellation fee
            </Text>
            {selected ? (
              <>
                <Text
                  accessibilityLiveRegion="polite"
                  style={{ color: theme.color.fg, ...numericText(theme), fontSize: theme.font.body * textScale }}
                >
                  {optionCost(selected).primary}
                </Text>
                {optionCost(selected).detail ? (
                  <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.meta * textScale }}>
                    {optionCost(selected).detail}
                  </Text>
                ) : null}
                {deadlineHint?.(selected) ? (
                  <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.meta * textScale }}>
                    {deadlineHint(selected)}
                  </Text>
                ) : null}
              </>
            ) : (
              <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                Select a reason to see the server-provided fee.
              </Text>
            )}
          </View>
        ) : null}
        <TextField
          label={noteLabel}
          testID={resolved.note}
          value={note}
          onChangeText={onNoteChange}
          placeholder={notePlaceholder}
          multiline
          maxLength={noteMaxLength}
          helperText={`${String(note.length)}/${String(noteMaxLength)}`}
          editable={!busy}
          density={density}
          textScale={textScale}
          mode={mode}
        />
        {!loading && !previewError && submitError ? (
          <ErrorRow
            testID={resolved.error}
            message={submitError}
            variant="banner"
            density={density}
            mode={mode}
          />
        ) : null}
        <Button
          testID={resolved.confirm}
          label={busy ? busyLabel : confirmLabel}
          icon="x"
          variant="primary"
          onPress={onConfirm}
          disabled={confirmDisabled}
          density={density}
          textScale={textScale}
          mode={mode}
        />
        <Button
          testID={resolved.dismiss}
          label={dismissLabel}
          variant="secondary"
          onPress={onDismiss}
          disabled={busy || dismissDisabled}
          density={density}
          textScale={textScale}
          mode={mode}
        />
      </Sheet>
    </View>
  );
}
