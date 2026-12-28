import { useState } from 'react';
import { SafeAreaView, ScrollView, Text, View } from 'react-native';
import { Button, ErrorRow, SectionHeader, Sheet, TextField, useTheme } from '@poc/ui';
import { driverApi } from '../../api/client';
import { publicMessage } from '../../core/errors';
import { feedbackBodyFrom } from '../../core/feedback';

interface FeedbackScreenProps {
  readonly rideId?: string;
}

export function FeedbackScreen({ rideId }: FeedbackScreenProps) {
  const theme = useTheme();
  const [type, setType] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [sent, setSent] = useState(false);

  const submitFeedback = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setSent(false);
    try {
      await driverApi.submitFeedback(feedbackBodyFrom({ type, message, rideId }));
      setType('');
      setMessage('');
      setSent(true);
    } catch (cause) {
      setError(publicMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView testID="driver-feedback" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: theme.space[3], padding: theme.space[3] }}
        keyboardShouldPersistTaps="handled"
      >
        <SectionHeader title="Feedback" eyebrow="SUPPORT" density="comfortable" />
        <Sheet title="Report a problem" density="comfortable">
          <View style={{ gap: theme.space[3] }}>
            <TextField
              label="Type"
              testID="driver-feedback-type"
              value={type}
              onChangeText={(value) => {
                setType(value);
                setSent(false);
              }}
              placeholder="e.g. app_issue"
              autoCapitalize="none"
              autoCorrect={false}
              density="comfortable"
            />
            <TextField
              label="Message"
              testID="driver-feedback-message"
              value={message}
              onChangeText={(value) => {
                setMessage(value);
                setSent(false);
              }}
              placeholder="Tell us what happened"
              density="comfortable"
            />
            {rideId ? (
              <Text style={{ color: theme.color.muted, fontSize: theme.font.meta }}>
                Current ride: {rideId}
              </Text>
            ) : null}
            <Button
              testID="driver-feedback-submit"
              label={busy ? 'Sending…' : 'Send feedback'}
              icon="check"
              density="comfortable"
              disabled={busy}
              onPress={() => void submitFeedback()}
            />
            {sent ? (
              <Text
                testID="driver-feedback-sent"
                accessibilityLiveRegion="polite"
                style={{ color: theme.color.fg, fontSize: theme.font.base }}
              >
                Feedback sent
              </Text>
            ) : null}
          </View>
        </Sheet>
        {error ? (
          <ErrorRow
            testID="driver-feedback-error"
            message={error}
            onRetry={busy ? undefined : () => void submitFeedback()}
            retryLabel="Retry"
            variant="banner"
            density="comfortable"
          />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
