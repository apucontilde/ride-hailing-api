import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Button, ErrorRow, SectionHeader, TextField, metaText, useTheme } from '@poc/ui';

export interface RegisterScreenProps {
  readonly onRegister: (email: string, phone: string, password: string) => void;
  readonly onLogin: () => void;
  readonly error?: string;
  readonly busy?: boolean;
}

export default function RegisterScreen({
  onRegister,
  onLogin,
  error,
  busy = false,
}: RegisterScreenProps) {
  const theme = useTheme();
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const canSubmit =
    !busy
    && email.trim().length > 0
    && phone.trim().length > 0
    && password.length > 0;

  return (
    <View testID="rider-register" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          padding: theme.space[4],
          gap: theme.space[3],
        }}
      >
        <SectionHeader title="Create account" eyebrow="RIDER SIGN UP" />
        <TextField
          label="Email"
          placeholder="rider@example.com"
          value={email}
          onChangeText={setEmail}
          testID="rider-register-email"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <TextField
          label="Phone"
          placeholder="+1 555 0100"
          value={phone}
          onChangeText={setPhone}
          testID="rider-register-phone"
          keyboardType="phone-pad"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <TextField
          label="Password"
          value={password}
          onChangeText={setPassword}
          testID="rider-register-password"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
        />
        {error ? <ErrorRow message={error} variant="banner" /> : null}
        <Button
          testID="rider-register-submit"
          label={busy ? 'Creating account…' : 'Create account'}
          onPress={() => onRegister(email, phone, password)}
          disabled={!canSubmit}
        />
        <Text style={{ color: theme.color.muted, ...metaText(theme) }}>
          Rider accounts use your email, phone, and password.
        </Text>
        <Button label="Back to sign in" variant="quiet" onPress={onLogin} />
      </ScrollView>
    </View>
  );
}
