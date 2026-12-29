import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import {
  Button,
  ErrorRow,
  TextField,
  bodyText,
  metaText,
  useTheme,
} from '@poc/ui';
import { apiFailureMessage, riderApi } from '../../services/api';
import { newIdempotencyKey } from '../../services/idempotency';
import { useTextScale } from '../a11y/textScale';
import {
  createTipSubmitGate,
  parseTipAmountInput,
  resolveTipsCapability,
  storedTipFromReceipt,
  storedTipFromResponse,
  tipIdempotencyKey,
  tipPresetAmounts,
  tipRequestBodyForCents,
  type TipIdempotencyMemo,
  type TipReceiptLike,
  type TipReceiptView,
} from './tips';

export interface TipSectionProps {
  readonly rideId?: string | undefined;
  readonly receipt?: TipReceiptLike | undefined;
  /** True once the receipt request settled (success or error), so gating waits for context. */
  readonly receiptResolved: boolean;
}

/**
 * Optional post-trip tip entry on the completed receipt. Hidden unless the
 * global GET /api/v1/version features.tips.enabled capability is on; all
 * amounts and state are API-confirmed and the receipt's final charge is untouched.
 */
export default function TipSection({
  rideId,
  receipt,
  receiptResolved,
}: TipSectionProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const [capability, setCapability] = useState<'loading' | 'enabled' | 'disabled'>('loading');
  const capabilityRequestRef = useRef(0);
  const [selectedPresetCents, setSelectedPresetCents] = useState<number | undefined>(undefined);
  const [customInput, setCustomInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [sent, setSent] = useState<TipReceiptView | undefined>(undefined);
  const gateRef = useRef(createTipSubmitGate());
  const idempotencyRef = useRef<TipIdempotencyMemo | undefined>(undefined);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const requestId = capabilityRequestRef.current + 1;
    capabilityRequestRef.current = requestId;
    if (!rideId || !receiptResolved) {
      setCapability('loading');
      return;
    }
    let alive = true;
    setCapability('loading');
    riderApi.version()
      .then((response) => {
        if (!alive || requestId !== capabilityRequestRef.current) return;
        setCapability(resolveTipsCapability(response) ? 'enabled' : 'disabled');
      })
      .catch(() => {
        if (!alive || requestId !== capabilityRequestRef.current) return;
        // Capability unavailable: fail closed and hide the entire tip entry.
        setCapability('disabled');
      });
    return () => {
      alive = false;
    };
  }, [rideId, receiptResolved]);

  const serverStored = storedTipFromReceipt(receipt);
  const sentView = sent ?? serverStored;

  if (!rideId || capability !== 'enabled') return null;

  const breakdown = receipt?.breakdown;
  const presets = tipPresetAmounts(
    breakdown?.total_minor,
    breakdown?.currency,
    breakdown?.minor_unit_exponent,
  );
  const currencyCode = typeof breakdown?.currency === 'string'
    && /^[A-Za-z]{3}$/.test(breakdown.currency.trim())
    ? breakdown.currency.trim().toUpperCase()
    : undefined;
  const minorUnitExponent = typeof breakdown?.minor_unit_exponent === 'number'
    && Number.isInteger(breakdown.minor_unit_exponent)
    && breakdown.minor_unit_exponent >= 0
    ? breakdown.minor_unit_exponent
    : undefined;

  const handleSelectPreset = (cents: number): void => {
    setSelectedPresetCents(cents);
    setCustomInput('');
    setError(undefined);
  };

  const handleCustomChange = (value: string): void => {
    setCustomInput(value);
    setSelectedPresetCents(undefined);
    setError(undefined);
  };

  const handleSubmit = async (): Promise<void> => {
    if (!gateRef.current.tryLock()) return;
    const submittedRideId = rideId;
    setError(undefined);

    let cents = selectedPresetCents;
    if (cents === undefined) {
      const parsed = minorUnitExponent === undefined
        ? parseTipAmountInput(customInput)
        : parseTipAmountInput(customInput, minorUnitExponent);
      if (!parsed.ok) {
        setError(parsed.error);
        gateRef.current.release();
        return;
      }
      cents = parsed.cents;
    }

    const memo = tipIdempotencyKey(idempotencyRef.current, submittedRideId, newIdempotencyKey);
    idempotencyRef.current = memo;
    setBusy(true);
    try {
      const response = await riderApi.tip(
        submittedRideId,
        tipRequestBodyForCents(cents),
        memo.key,
      );
      if (!mountedRef.current) return;
      const stored = storedTipFromResponse(response);
      if (stored === undefined) {
        setError('The server did not return the recorded tip.');
        return;
      }
      setSent(stored);
    } catch (cause) {
      if (!mountedRef.current) return;
      setError(apiFailureMessage(cause));
    } finally {
      gateRef.current.release();
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <View testID="rider-tip" style={{ gap: theme.space[2] }}>
      <Text
        style={{
          color: theme.color.fg,
          ...bodyText(theme),
          fontSize: theme.font.body * textScale,
          fontWeight: theme.font.strong,
        }}
      >
        Add a tip
      </Text>

      {sentView !== undefined ? (
        <Text
          testID="rider-tip-sent"
          accessibilityLiveRegion="polite"
          style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}
        >
          {`Tip sent: ${sentView.label}`}
        </Text>
      ) : (
        <>
          {presets.length > 0 ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
              {presets.map((preset) => {
                const selected = selectedPresetCents === preset.cents;
                return (
                  <Button
                    key={preset.cents}
                    testID={`rider-tip-amount-${preset.cents}`}
                    label={preset.label}
                    variant={selected ? 'primary' : 'secondary'}
                    density="compact"
                    accessibilityState={{ selected }}
                    onPress={() => handleSelectPreset(preset.cents)}
                    disabled={busy}
                    textScale={textScale}
                  />
                );
              })}
            </View>
          ) : null}

          <TextField
            label={currencyCode !== undefined ? `Custom tip (${currencyCode})` : 'Custom tip'}
            testID="rider-tip-custom"
            value={customInput}
            onChangeText={handleCustomChange}
            placeholder="Enter amount"
            keyboardType="numeric"
            autoCapitalize="none"
            autoCorrect={false}
            density="compact"
            textScale={textScale}
          />

          {presets.length === 0 ? (
            <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
              Enter an amount greater than 0.
            </Text>
          ) : null}

          {error !== undefined ? (
            <ErrorRow
              testID="rider-tip-error"
              message={error}
              variant="banner"
              density="compact"
            />
          ) : null}

          <Button
            testID="rider-tip-submit"
            label={busy ? 'Sending tip…' : 'Add tip'}
            icon="check"
            variant="secondary"
            density="compact"
            onPress={() => void handleSubmit()}
            disabled={busy}
            textScale={textScale}
          />
        </>
      )}
    </View>
  );
}
