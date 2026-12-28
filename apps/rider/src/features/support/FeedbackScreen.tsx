import { useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import {
  Button,
  ErrorRow,
  SectionHeader,
  TextField,
  bodyText,
  useTheme,
} from '@poc/ui';
import { apiFailureMessage, riderApi } from '../../services/api';
import {
  canSubmitFeedback,
  feedbackRequestBody,
  feedbackSentMessage,
} from './feedback';

export interface FeedbackScreenProps {
  readonly currentRideId?: string | undefined;
}

/** Side-effect-free feedback form; clears the draft only after a successful POST. */
export default function FeedbackScreen({ currentRideId }: FeedbackScreenProps) {
  const theme = useTheme();
  const [type, setType] = useState('');
  const [message, setMessage] = useState('');
  const [rideId, setRideId] = useState(currentRideId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [sent, setSent] = useState<string | undefined>(undefined);
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (currentRideId) setRideId(currentRideId);
  }, [currentRideId]);

  const submit = async (): Promise<void> => {
    if (inFlightRef.current || !canSubmitFeedback(message, busy)) return;
    inFlightRef.current = true;
    setBusy(true);
    setError(undefined);
    setSent(undefined);
    try {
      const response = await riderApi.feedback(
        feedbackRequestBody({ type, message, rideId }),
      );
      setSent(feedbackSentMessage(response));
      setType('');
      setMessage('');
      setRideId('');
    } catch (cause) {
      setError(apiFailureMessage(cause));
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  };

  const submitDisabled = !canSubmitFeedback(message, busy);

  return (
    <View testID="rider-feedback" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <ScrollView
        contentContainerStyle={{
          padding: theme.space[4],
          gap: theme.space[3],
          maxWidth: theme.size.touchMin * 12,
          width: '100%',
          alignSelf: 'center',
        }}
      >
        <SectionHeader title="Feedback" eyebrow="SUPPORT" />

        <TextField
          label="Type"
          testID="rider-feedback-type"
          value={type}
          onChangeText={(value) => {
            setType(value);
            setSent(undefined);
          }}
          placeholder="e.g. app_issue"
          autoCapitalize="none"
          autoCorrect={false}
        />

        <TextField
          label="Message"
          testID="rider-feedback-message"
          value={message}
          onChangeText={(value) => {
            setMessage(value);
            setSent(undefined);
          }}
          placeholder="Tell us what happened"
        />

        <TextField
          label="Ride ID (optional)"
          testID="rider-feedback-ride-id"
          value={rideId}
          onChangeText={(value) => {
            setRideId(value);
            setSent(undefined);
          }}
          placeholder="Current ride"
          autoCapitalize="none"
          autoCorrect={false}
        />

        {error ? (
          <ErrorRow
            testID="rider-feedback-error"
            message={error}
            onRetry={() => void submit()}
          />
        ) : null}

        {sent ? (
          <Text
            testID="rider-feedback-sent"
            accessibilityLiveRegion="polite"
            style={{ color: theme.color.fg, ...bodyText(theme) }}
          >
            {sent}
          </Text>
        ) : null}

        <Button
          testID="rider-feedback-submit"
          label={busy ? 'Sending…' : 'Send feedback'}
          icon="message-square"
          onPress={() => void submit()}
          disabled={submitDisabled}
        />
      </ScrollView>
    </View>
  );
}
