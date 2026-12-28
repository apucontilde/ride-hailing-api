import { useState } from 'react';
import { ScrollView, Text } from 'react-native';
import { Button, ErrorRow, SectionHeader, TextField, bodyText, useTheme } from '@poc/ui';
import { ScreenFrame } from '../a11y/ScreenFrame';
import { useTextScale } from '../a11y/textScale';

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
  const textScale = useTextScale();
  const [email, setEmail] = useState('');
  const canSubmit = !busy && email.trim().length > 0;

  return (
    <ScreenFrame testID="rider-forgot-password">
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={{ flex: 1 }}
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          padding: theme.space[4],
          gap: theme.space[3],
        }}
      >
        <SectionHeader title="Reset password" eyebrow="ACCOUNT RECOVERY" textScale={textScale} />
        <TextField
          label="Email"
          placeholder="rider@example.com"
          value={email}
          onChangeText={setEmail}
          testID="rider-forgot-email"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          textScale={textScale}
        />
        {sentMessage ? (
          <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.base * textScale }}>
            {sentMessage}
          </Text>
        ) : null}
        {error ? <ErrorRow message={error} variant="banner" /> : null}
        <Button
          testID="rider-forgot-submit"
          label={busy ? 'Sending…' : 'Send reset link'}
          onPress={() => onForgot(email)}
          disabled={!canSubmit}
          textScale={textScale}
        />
        <Button label="Back to sign in" variant="quiet" onPress={onLogin} textScale={textScale} />
      </ScrollView>
    </ScreenFrame>
  );
}
