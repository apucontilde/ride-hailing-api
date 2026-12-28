import { useEffect, useState } from 'react';
import { ScrollView } from 'react-native';
import { Button, ErrorRow, SectionHeader, TextField, useTheme } from '@poc/ui';
import { ScreenFrame } from '../a11y/ScreenFrame';
import { useTextScale } from '../a11y/textScale';

export interface ResetPasswordScreenProps {
  readonly initialToken: string;
  readonly onReset: (token: string, newPassword: string) => void;
  readonly onLogin: () => void;
  readonly error?: string;
  readonly busy?: boolean;
}

export default function ResetPasswordScreen({
  initialToken,
  onReset,
  onLogin,
  error,
  busy = false,
}: ResetPasswordScreenProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState('');

  useEffect(() => {
    setToken(initialToken);
  }, [initialToken]);

  const canSubmit = !busy && token.trim().length > 0 && newPassword.length > 0;

  return (
    <ScreenFrame>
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
        <SectionHeader title="Set a new password" eyebrow="RESET PASSWORD" textScale={textScale} />
        <TextField
          label="Reset token"
          value={token}
          onChangeText={setToken}
          testID="rider-reset-token"
          autoCapitalize="none"
          autoCorrect={false}
          textScale={textScale}
        />
        <TextField
          label="New password"
          helperText="At least 8 characters."
          value={newPassword}
          onChangeText={setNewPassword}
          testID="rider-reset-password"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          textScale={textScale}
        />
        {error ? <ErrorRow message={error} variant="banner" /> : null}
        <Button
          testID="rider-reset-submit"
          label={busy ? 'Resetting…' : 'Reset password'}
          onPress={() => onReset(token, newPassword)}
          disabled={!canSubmit}
          textScale={textScale}
        />
        <Button label="Back to sign in" variant="quiet" onPress={onLogin} textScale={textScale} />
      </ScrollView>
    </ScreenFrame>
  );
}
