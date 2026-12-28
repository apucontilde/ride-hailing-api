import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Button, ErrorRow, SectionHeader, TextField, useTheme } from '@poc/ui';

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
  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState('');

  useEffect(() => {
    setToken(initialToken);
  }, [initialToken]);

  const canSubmit = !busy && token.trim().length > 0 && newPassword.length > 0;

  return (
    <View style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          padding: theme.space[4],
          gap: theme.space[3],
        }}
      >
        <SectionHeader title="Set a new password" eyebrow="RESET PASSWORD" />
        <TextField
          label="Reset token"
          value={token}
          onChangeText={setToken}
          testID="rider-reset-token"
          autoCapitalize="none"
          autoCorrect={false}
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
        />
        {error ? <ErrorRow message={error} variant="banner" /> : null}
        <Button
          testID="rider-reset-submit"
          label={busy ? 'Resetting…' : 'Reset password'}
          onPress={() => onReset(token, newPassword)}
          disabled={!canSubmit}
        />
        <Button label="Back to sign in" variant="quiet" onPress={onLogin} />
      </ScrollView>
    </View>
  );
}
