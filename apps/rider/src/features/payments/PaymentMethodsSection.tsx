import { useCallback, useRef, useState } from 'react';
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
import { stacksAtTextScale, useTextScale } from '../a11y/textScale';
import {
  paymentMethodDetail,
  paymentMethodFromApi,
  paymentMethodLabel,
  paymentMethodRequestBody,
} from './payments';
import { usePaymentMethods } from './usePaymentMethods';

type MethodType = 'card' | 'wallet';

/**
 * Profile payment-method management: list/add/delete against the persisted
 * rider endpoints. Only safe display metadata is entered or rendered.
 */
export default function PaymentMethodsSection() {
  const theme = useTheme();
  const textScale = useTextScale();
  const stacked = stacksAtTextScale(textScale);
  const { methods, loading, error: loadError, reload, updateMethods } = usePaymentMethods(true);
  const [methodType, setMethodType] = useState<MethodType>('card');
  const [brand, setBrand] = useState('');
  const [last4, setLast4] = useState('');
  const [expMonth, setExpMonth] = useState('');
  const [expYear, setExpYear] = useState('');
  const [busy, setBusy] = useState(false);
  const [deletingId, setDeletingId] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const inFlightRef = useRef(false);

  const handleAdd = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setActionError(undefined);
    try {
      const response = await riderApi.addPaymentMethod(
        paymentMethodRequestBody({ methodType, brand, last4, expMonth, expYear }),
      );
      const created = paymentMethodFromApi(response.payment_method);
      if (created) {
        updateMethods((current) => [created, ...current.filter((item) => item.id !== created.id)]);
      } else {
        reload();
      }
      setBrand('');
      setLast4('');
      setExpMonth('');
      setExpYear('');
      setMethodType('card');
    } catch (cause) {
      setActionError(apiFailureMessage(cause));
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  }, [brand, expMonth, expYear, last4, methodType, reload, updateMethods]);

  const handleRemove = useCallback(async (id: string): Promise<void> => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setDeletingId(id);
    setActionError(undefined);
    try {
      await riderApi.deletePaymentMethod(id);
      updateMethods((current) => current.filter((item) => item.id !== id));
    } catch (cause) {
      // 409 CONFLICT (in use) keeps the row and shows the public message verbatim.
      setActionError(apiFailureMessage(cause));
    } finally {
      inFlightRef.current = false;
      setBusy(false);
      setDeletingId(undefined);
    }
  }, [updateMethods]);

  const switchType = (next: MethodType): void => {
    setMethodType(next);
    if (next === 'wallet') {
      setLast4('');
      setExpMonth('');
      setExpYear('');
    }
  };

  return (
    <View testID="rider-payment-methods" style={{ gap: theme.space[3] }}>
      <SectionHeader title="Payment methods" eyebrow="PAYMENTS" textScale={textScale} />

      {loading ? (
        <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
          Loading payment methods…
        </Text>
      ) : null}

      {!loading && loadError ? (
        <ErrorRow testID="rider-payment-error" message={loadError} onRetry={reload} />
      ) : null}

      {!loading && !loadError ? (
        <>
          {methods.length === 0 ? (
            <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
              No payment methods saved.
            </Text>
          ) : (
            <View
              style={{
                backgroundColor: theme.color.surface,
                borderColor: theme.color.line,
                borderWidth: theme.border.width,
                borderRadius: theme.radius.md,
              }}
            >
              {methods.map((method) => (
                <View
                  key={method.id}
                  testID={`rider-payment-method-${method.id}`}
                  style={{
                    flexDirection: stacked ? 'column' : 'row',
                    alignItems: stacked ? 'stretch' : 'center',
                    gap: theme.space[2],
                    paddingHorizontal: theme.space[2],
                    paddingVertical: theme.space[2],
                    borderBottomColor: theme.color.line,
                    borderBottomWidth: theme.border.width,
                  }}
                >
                  <View
                    style={{
                      flex: stacked ? undefined : 1,
                      minWidth: 0,
                      width: stacked ? '100%' : undefined,
                      gap: theme.space[1],
                    }}
                  >
                    <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                      {paymentMethodLabel(method)}
                    </Text>
                    {paymentMethodDetail(method) ? (
                      <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                        {paymentMethodDetail(method)}
                      </Text>
                    ) : null}
                  </View>
                  <Button
                    testID="rider-payment-method-remove"
                    label={deletingId === method.id ? 'Removing…' : 'Remove'}
                    icon="x"
                    variant="quiet"
                    density="compact"
                    onPress={() => void handleRemove(method.id)}
                    disabled={busy}
                    textScale={textScale}
                  />
                </View>
              ))}
            </View>
          )}

          {actionError ? <ErrorRow testID="rider-payment-error" message={actionError} /> : null}

          <View style={{ gap: theme.space[2] }}>
            <Text
              style={{
                color: theme.color.fg,
                ...bodyText(theme),
                fontSize: theme.font.body * textScale,
                fontWeight: theme.font.strong,
              }}
            >
              Add payment method
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
              <Button
                testID="rider-payment-method-type-card"
                label="Card"
                variant={methodType === 'card' ? 'primary' : 'secondary'}
                density="compact"
                accessibilityState={{ selected: methodType === 'card' }}
                onPress={() => switchType('card')}
                disabled={busy}
                textScale={textScale}
              />
              <Button
                testID="rider-payment-method-type-wallet"
                label="Wallet"
                variant={methodType === 'wallet' ? 'primary' : 'secondary'}
                density="compact"
                accessibilityState={{ selected: methodType === 'wallet' }}
                onPress={() => switchType('wallet')}
                disabled={busy}
                textScale={textScale}
              />
            </View>
            <TextField
              label={methodType === 'card' ? 'Card brand' : 'Wallet brand (optional)'}
              testID="rider-payment-method-brand"
              value={brand}
              onChangeText={setBrand}
              placeholder={methodType === 'card' ? 'visa' : 'wallet'}
              autoCapitalize="none"
              autoCorrect={false}
              density="compact"
              textScale={textScale}
            />
            {methodType === 'card' ? (
              <>
                <TextField
                  label="Last 4 digits"
                  testID="rider-payment-method-last4"
                  value={last4}
                  onChangeText={setLast4}
                  placeholder="4242"
                  keyboardType="numeric"
                  autoCapitalize="none"
                  autoCorrect={false}
                  density="compact"
                  textScale={textScale}
                />
                <TextField
                  label="Expiry month"
                  testID="rider-payment-method-exp-month"
                  value={expMonth}
                  onChangeText={setExpMonth}
                  placeholder="12"
                  keyboardType="numeric"
                  autoCapitalize="none"
                  autoCorrect={false}
                  density="compact"
                  textScale={textScale}
                />
                <TextField
                  label="Expiry year"
                  testID="rider-payment-method-exp-year"
                  value={expYear}
                  onChangeText={setExpYear}
                  placeholder="2030"
                  keyboardType="numeric"
                  autoCapitalize="none"
                  autoCorrect={false}
                  density="compact"
                  textScale={textScale}
                />
              </>
            ) : null}
            <Button
              testID="rider-payment-method-add"
              label={busy && deletingId === undefined ? 'Adding…' : 'Add payment method'}
              icon="card"
              onPress={() => void handleAdd()}
              disabled={busy}
              textScale={textScale}
            />
          </View>
        </>
      ) : null}
    </View>
  );
}
