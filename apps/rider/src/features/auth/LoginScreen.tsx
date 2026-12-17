import { useState } from 'react';
import { Text, View } from 'react-native';
import { AppearanceControl, Button, ErrorRow, SectionHeader, TextField, useTheme } from '@poc/ui';
import type { AppearancePreference } from '@poc/ui';

export interface LoginScreenProps {
  readonly onLogin: (email: string, password: string) => void;
  readonly error?: string;
  readonly busy?: boolean;
  readonly appearancePreference: AppearancePreference;
  readonly onAppearanceChange: (preference: AppearancePreference) => void;
}

export default function LoginScreen({
  onLogin,
  error,
  busy = false,
  appearancePreference,
  onAppearanceChange,
}: LoginScreenProps) {
  const theme = useTheme();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');

  return (
    <View
      testID="rider-login"
      style={{
        flex: 1,
        backgroundColor: theme.color.bg,
        padding: theme.space[4],
        gap: theme.space[3],
        justifyContent: 'center',
      }}
    >
      <SectionHeader title="Ride hailing" eyebrow="SIGN IN" />
      <TextField
        label="Email"
        placeholder="rider@example.com"
        value={email}
        onChangeText={setEmail}
        testID="rider-login-email"
      />
      <TextField
        label="Password"
        value={password}
        onChangeText={setPassword}
        testID="rider-login-password"
      />
      {error ? <ErrorRow message={error} /> : null}
      <Button
        testID="rider-login-submit"
        label={busy ? 'Signing in…' : 'Sign in'}
        onPress={() => onLogin(email, password)}
        disabled={busy || email.length === 0 || password.length === 0}
      />
      <Text style={{ color: theme.color.muted, fontSize: theme.font.base }}>
        Same account, role chosen after sign-in
      </Text>
      <AppearanceControl value={appearancePreference} onChange={onAppearanceChange} />
    </View>
  );
}
