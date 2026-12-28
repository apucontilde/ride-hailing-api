import { useState } from 'react';
import { ScrollView, Text } from 'react-native';
import { Button, ErrorRow, SectionHeader, TextField, metaText, useTheme } from '@poc/ui';
import { ScreenFrame } from '../a11y/ScreenFrame';
import { useTextScale } from '../a11y/textScale';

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
  const textScale = useTextScale();
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const canSubmit =
    !busy
    && email.trim().length > 0
    && phone.trim().length > 0
    && password.length > 0;

  return (
    <ScreenFrame testID="rider-register">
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
        <SectionHeader title="Create account" eyebrow="RIDER SIGN UP" textScale={textScale} />
        <TextField
          label="Email"
          placeholder="rider@example.com"
          value={email}
          onChangeText={setEmail}
          testID="rider-register-email"
          keyboardType="email-address"
          autoCapitalize="none"
          autoCorrect={false}
          textScale={textScale}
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
          textScale={textScale}
        />
        <TextField
          label="Password"
          value={password}
          onChangeText={setPassword}
          testID="rider-register-password"
          secureTextEntry
          autoCapitalize="none"
          autoCorrect={false}
          textScale={textScale}
        />
        {error ? <ErrorRow message={error} variant="banner" /> : null}
        <Button
          testID="rider-register-submit"
          label={busy ? 'Creating account…' : 'Create account'}
          onPress={() => onRegister(email, phone, password)}
          disabled={!canSubmit}
          textScale={textScale}
        />
        <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
          Rider accounts use your email, phone, and password.
        </Text>
        <Button label="Back to sign in" variant="quiet" onPress={onLogin} textScale={textScale} />
      </ScrollView>
    </ScreenFrame>
  );
}
