import { useState } from 'react';
import { View } from 'react-native';
import { Button, ErrorRow, Sheet, TextField, useTheme } from '@poc/ui';
import { driverApi, session } from '../../api/client';
import { publicMessage } from '../../core/errors';

interface LoginScreenProps {
  readonly onAuthenticated: () => void;
}

export function LoginScreen({ onAuthenticated }: LoginScreenProps) {
  const theme = useTheme();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      const tokens = await driverApi.login(email, password);
      if (!tokens.access_token || !tokens.refresh_token) {
        throw new Error('The service returned an incomplete session.');
      }
      await session.save({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token });
      await driverApi.getDriverMe();
      onAuthenticated();
    } catch (failure) {
      setError(publicMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View
      testID="driver-login"
      style={{
        flex: 1,
        justifyContent: 'center',
        gap: theme.space[4],
        padding: theme.space[4],
        backgroundColor: theme.color.bg,
      }}
    >
      <Sheet title="Sign in" eyebrow="RIDE HAILING · DRIVER" density="comfortable">
        <View style={{ gap: theme.space[3] }}>
          <TextField
            label="Email"
            testID="driver-login-email"
            value={email}
            onChangeText={setEmail}
            placeholder="driver@example.com"
            density="comfortable"
          />
          <TextField
            label="Password"
            testID="driver-login-password"
            value={password}
            onChangeText={setPassword}
            placeholder="password"
            density="comfortable"
          />
          {error ? (
            <ErrorRow message={error} onRetry={() => void submit()} testID="driver-login-error" density="comfortable" />
          ) : null}
          <View testID="driver-login-submit">
            <Button label={busy ? 'Signing in…' : 'Sign in'} onPress={() => void submit()} disabled={busy} density="comfortable" />
          </View>
        </View>
      </Sheet>
    </View>
  );
}
