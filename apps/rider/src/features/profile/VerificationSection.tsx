import { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import {
  Button,
  ErrorRow,
  SectionHeader,
  TextField,
  bodyText,
  metaText,
  useTheme,
} from '@poc/ui';
import { apiFailureMessage, riderApi } from '../../services/api';
import { useTextScale } from '../a11y/textScale';
import {
  verificationSuccessMessage,
  type VerificationChannel,
} from './verification';

export interface VerificationSectionProps {
  readonly emailVerified?: boolean;
  readonly phoneVerified?: boolean;
  readonly onVerified?: (channel: VerificationChannel) => void;
}

/**
 * Email/phone verification backed by POST /auth/verify-email and
 * POST /auth/verify-phone. The backend has no HTTP endpoint that requests or
 * resends a verification code (AUTH_DEV_ISSUE_CODES is a Go-only hook), so this
 * surface is code-entry only and never fabricates delivery or a verified state.
 */
export default function VerificationSection({
  emailVerified,
  phoneVerified,
  onVerified,
}: VerificationSectionProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const [channel, setChannel] = useState<VerificationChannel>('email');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [success, setSuccess] = useState<string | undefined>(undefined);
  const [confirmed, setConfirmed] = useState<
    Partial<Record<VerificationChannel, boolean>>
  >({});
  const busyRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const selectChannel = useCallback((next: VerificationChannel): void => {
    if (busyRef.current) return;
    setChannel(next);
    setCode('');
    setError(undefined);
    setSuccess(undefined);
  }, []);

  const handleSubmit = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    const trimmed = code.trim();
    if (trimmed.length === 0) return;
    const target = channel;
    busyRef.current = true;
    setBusy(true);
    setError(undefined);
    setSuccess(undefined);
    try {
      const response = target === 'email'
        ? await riderApi.verifyEmail(trimmed)
        : await riderApi.verifyPhone(trimmed);
      if (!mountedRef.current) return;
      setConfirmed((current) => ({ ...current, [target]: true }));
      onVerified?.(target);
      setSuccess(verificationSuccessMessage(response, target));
      setCode('');
    } catch (cause) {
      if (!mountedRef.current) return;
      // The API's public message covers expired, reused, exhausted-attempt and
      // malformed codes verbatim.
      setError(apiFailureMessage(cause));
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }, [channel, code, onVerified]);

  const status = channel === 'email'
    ? (confirmed.email ?? emailVerified)
    : (confirmed.phone ?? phoneVerified);

  return (
    <View testID="rider-verify" style={{ gap: theme.space[3] }}>
      <SectionHeader title="Verification" eyebrow="RIDER ACCOUNT" textScale={textScale} />
      <View style={{ flexDirection: 'row', gap: theme.space[2], flexWrap: 'wrap' }}>
        <Button
          testID="rider-verify-email"
          label="Verify email"
          variant={channel === 'email' ? 'secondary' : 'quiet'}
          onPress={() => selectChannel('email')}
          disabled={busy}
          textScale={textScale}
        />
        <Button
          testID="rider-verify-phone"
          label="Verify phone"
          variant={channel === 'phone' ? 'secondary' : 'quiet'}
          onPress={() => selectChannel('phone')}
          disabled={busy}
          textScale={textScale}
        />
      </View>

      {status === true ? (
        <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
          {channel === 'email' ? 'Email verified' : 'Phone verified'}
        </Text>
      ) : status === false ? (
        <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
          {channel === 'email' ? 'Email not verified' : 'Phone not verified'}
        </Text>
      ) : (
        <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
          Verification status is not reported by the profile API.
        </Text>
      )}

      <TextField
        label="Verification code"
        placeholder="123456"
        value={code}
        onChangeText={(value) => {
          setCode(value);
          setError(undefined);
          setSuccess(undefined);
        }}
        testID="rider-verify-code"
        keyboardType="numeric"
        autoCapitalize="none"
        autoCorrect={false}
        textScale={textScale}
      />
      <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
        Codes are single-use and expire. Requesting or resending a code is not
        available in the app yet.
      </Text>

      {error !== undefined ? (
        <ErrorRow testID="rider-verify-error" message={error} />
      ) : null}
      {success !== undefined ? (
        <Text
          testID="rider-verify-success"
          accessibilityLiveRegion="polite"
          style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.base * textScale }}
        >
          {success}
        </Text>
      ) : null}

      <Button
        testID="rider-verify-submit"
        label={busy ? 'Verifying…' : `Verify ${channel}`}
        icon="check"
        onPress={() => void handleSubmit()}
        disabled={busy || code.trim().length === 0}
        textScale={textScale}
      />
    </View>
  );
}
