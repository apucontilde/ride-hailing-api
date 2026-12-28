import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Button, ErrorRow, SectionHeader, TextField, bodyText, useTheme } from '@poc/ui';

export interface ForgotPasswordScreenProps {
  readonly onForgot: (email: string) => void;
  readonly onLogin: () => void;
  readonly error?: string;
  readonly sentMessage?: string;
  readonly busy?: boolean;
}

export default function ForgotPasswordScreen({
  onForgot,
  onLogin,
  error,
  sentMessage,
  busy = false,
}: ForgotPasswordScreenProps) {
  const theme = useTheme();
  const [email, setEmail] = useState('');
  const canSubmit = !busy && email.trim().length > 0;

  return (
    <View testID="rider-forgot-password" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          padding: theme.space[4],
          gap: theme.space[3],
        }}
      >
        <SectionHeader title="Reset password" eyebrow="ACCOUNT RECOVERY" />
        <TextField
          label="Email"
          placeholder="rider@example.com"
          value={email}
          onChangeText={setEmail}
          testID="rider-forgot-email"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
        />
        {sentMessage ? (
          <Text style={{ color: theme.color.fg, ...bodyText(theme) }}>{sentMessage}</Text>
        ) : null}
        {error ? <ErrorRow message={error} variant="banner" /> : null}
        <Button
          testID="rider-forgot-submit"
          label={busy ? 'Sending…' : 'Send reset link'}
          onPress={() => onForgot(email)}
          disabled={!canSubmit}
        />
        <Button label="Back to sign in" variant="quiet" onPress={onLogin} />
      </ScrollView>
    </View>
  );
}
