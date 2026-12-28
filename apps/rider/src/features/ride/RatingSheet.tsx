import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { Button, ErrorRow, IconButton, Sheet, TextField, useTheme } from '@poc/ui';
import {
  RATING_SCORES,
  canSubmitRating,
  isValidRatingScore,
  normalizeRatingComment,
} from './rating';

export interface RatingSheetProps {
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly submittedScore: number | undefined;
  readonly onSubmit: (score: number, comment?: string) => Promise<boolean>;
}

/** Accessible 1-5 rating with an optional comment and a single-flight submit. */
export function RatingSheet({ busy, error, submittedScore, onSubmit }: RatingSheetProps) {
  const theme = useTheme();
  const [score, setScore] = useState<number | undefined>(undefined);
  const [comment, setComment] = useState('');
  const inFlightRef = useRef(false);
  const submitted = submittedScore !== undefined;

  const submitRating = async (): Promise<void> => {
    if (inFlightRef.current) return;
    if (!canSubmitRating(score, busy, submitted) || !isValidRatingScore(score)) return;
    inFlightRef.current = true;
    try {
      await onSubmit(score, normalizeRatingComment(comment));
    } finally {
      inFlightRef.current = false;
    }
  };

  return (
    <View testID="rider-rating">
      <Sheet title="Rate your driver" eyebrow="TRIP RATING" density="compact">
        {submitted ? (
          <Text
            testID="rider-rating-submitted"
            accessibilityLiveRegion="polite"
            style={{ color: theme.color.fg, fontSize: theme.font.base }}
          >
            Rating submitted
          </Text>
        ) : (
          <>
            <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
              {RATING_SCORES.map((value) => (
                <View key={value} style={{ flex: 1 }}>
                  <IconButton
                    testID={`rider-rating-score-${String(value)}`}
                    name="star"
                    accessibilityLabel={`${String(value)} of 5 stars`}
                    filled={score !== undefined && value <= score}
                    selected={score === value}
                    onPress={() => setScore(value)}
                    variant={score === value ? 'primary' : 'quiet'}
                    density="compact"
                    disabled={busy}
                  />
                </View>
              ))}
            </View>
            <TextField
              label="Optional comment"
              testID="rider-rating-comment"
              value={comment}
              onChangeText={setComment}
              placeholder="What should we know about the ride?"
              density="compact"
            />
            {error ? <ErrorRow testID="rider-rating-error" message={error} variant="banner" /> : null}
            <Button
              testID="rider-rating-submit"
              label={busy ? 'Submitting…' : 'Submit rating'}
              icon="check"
              onPress={() => void submitRating()}
              disabled={!canSubmitRating(score, busy, submitted)}
            />
          </>
        )}
      </Sheet>
    </View>
  );
}
