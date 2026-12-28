import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { Density, TokenMode } from '../theme/types';
import { Button } from './Button';
import { ErrorRow } from './ErrorRow';
import { IconButton } from './IconButton';
import { Sheet } from './Sheet';
import { TextField } from './TextField';
import {
  RATING_SCORES,
  canSubmitRating,
  createRatingSubmitGate,
  isValidRatingScore,
  normalizeRatingComment,
  ratingScoreTestID,
  ratingSubmitSucceeded,
  resolveRatingCopy,
  resolveRatingTestIDs,
  type RatingCopyProps,
  type RatingSubmitGate,
  type RatingTestIDs,
} from './rating';

export interface RatingSheetProps extends RatingCopyProps {
  readonly testIDPrefix?: string;
  readonly testIDs?: RatingTestIDs;
  /** External in-flight state; the component also guards its own submit. */
  readonly busy?: boolean;
  /** Caller-mapped public error copy; never a raw server/internal string. */
  readonly error?: string | undefined;
  /** Controlled submitted state; `submittedScore` is also accepted for parity. */
  readonly submitted?: boolean;
  readonly submittedScore?: number | undefined;
  /**
   * Resolve `false` to keep the form open (caller supplies `error`); resolve
   * `true` or nothing, or let the promise settle, to lock the submitted state.
   */
  readonly onSubmit: (
    score: number,
    comment?: string,
  ) => Promise<boolean | void> | boolean | void;
  readonly density?: Density;
  readonly textScale?: number;
  readonly mode?: TokenMode;
}

/**
 * Role-agnostic 1-5 rating form with optional comment, error slot, and
 * single-flight submit. Copy and selectors come from props; no role branching.
 */
export function RatingSheet({
  title,
  eyebrow,
  commentLabel,
  commentPlaceholder,
  submitLabel,
  busyLabel,
  submittedLabel,
  scoreAccessibilityLabel,
  testIDPrefix,
  testIDs,
  busy = false,
  error,
  submitted: submittedProp = false,
  submittedScore,
  onSubmit,
  density = 'compact',
  textScale = 1,
  mode,
}: RatingSheetProps) {
  const theme = useTheme(mode);
  const copy = resolveRatingCopy({
    title,
    eyebrow,
    commentLabel,
    commentPlaceholder,
    submitLabel,
    busyLabel,
    submittedLabel,
    scoreAccessibilityLabel,
  });
  const resolvedTestIDs = resolveRatingTestIDs(testIDPrefix, testIDs);
  const [score, setScore] = useState<number | undefined>(undefined);
  const [comment, setComment] = useState('');
  const [inFlight, setInFlight] = useState(false);
  const [submittedLocally, setSubmittedLocally] = useState(false);
  const gateRef = useRef<RatingSubmitGate | null>(null);
  const submitted = submittedProp || submittedScore !== undefined || submittedLocally;
  const submitting = busy || inFlight;

  const submitRating = async (): Promise<void> => {
    if (!canSubmitRating(score, submitting, submitted) || !isValidRatingScore(score)) return;
    if (gateRef.current === null) gateRef.current = createRatingSubmitGate();
    if (!gateRef.current.tryLock()) return;
    setInFlight(true);
    try {
      const result = await onSubmit(score, normalizeRatingComment(comment));
      if (ratingSubmitSucceeded(result)) setSubmittedLocally(true);
    } catch {
      // Caller owns public error copy; keep the form open so retry stays possible.
    } finally {
      gateRef.current?.release();
      setInFlight(false);
    }
  };

  return (
    <View testID={resolvedTestIDs.root}>
      <Sheet title={copy.title} eyebrow={copy.eyebrow} density={density} mode={mode}>
        {submitted ? (
          <Text
            testID={resolvedTestIDs.submitted}
            accessibilityLiveRegion="polite"
            style={{ color: theme.color.fg, fontSize: theme.font.base * textScale }}
          >
            {copy.submittedLabel}
          </Text>
        ) : (
          <>
            <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
              {RATING_SCORES.map((value) => (
                <View key={value} style={{ flex: 1 }}>
                  <IconButton
                    testID={ratingScoreTestID(resolvedTestIDs, value)}
                    name="star"
                    accessibilityLabel={copy.scoreAccessibilityLabel(value)}
                    filled={score !== undefined && value <= score}
                    selected={score === value}
                    onPress={() => setScore(value)}
                    variant={score === value ? 'primary' : 'quiet'}
                    density="compact"
                    disabled={submitting}
                    textScale={textScale}
                    mode={mode}
                  />
                </View>
              ))}
            </View>
            <TextField
              label={copy.commentLabel}
              testID={resolvedTestIDs.comment}
              value={comment}
              onChangeText={setComment}
              placeholder={copy.commentPlaceholder}
              density={density}
              editable={!submitting}
              textScale={textScale}
              mode={mode}
            />
            {error ? (
              <ErrorRow
                testID={resolvedTestIDs.error}
                message={error}
                variant="banner"
                density={density}
                mode={mode}
              />
            ) : null}
            <Button
              testID={resolvedTestIDs.submit}
              label={submitting ? copy.busyLabel : copy.submitLabel}
              icon="check"
              onPress={() => void submitRating()}
              disabled={!canSubmitRating(score, submitting, submitted)}
              density={density}
              textScale={textScale}
              mode={mode}
            />
          </>
        )}
      </Sheet>
    </View>
  );
}
