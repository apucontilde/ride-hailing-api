import { useCallback, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { toApiFailure } from '@poc/core';
import {
  Button,
  ErrorRow,
  StatusChip,
  TextField,
  bodyText,
  metaText,
  useTheme,
} from '@poc/ui';
import { apiFailureMessage, riderApi } from '../../services/api';
import { stacksAtTextScale, useTextScale } from '../a11y/textScale';
import { runSetDefaultPaymentMethod } from './defaultPaymentFlow';
import {
  applyDefaultPaymentMethod,
  paymentMethodDetail,
  paymentMethodFromApi,
  paymentMethodLabel,
  paymentMethodRequestBody,
  type RiderPaymentMethodView,
} from './payments';
import { usePaymentMethods } from './usePaymentMethods';

type MethodType = 'card' | 'wallet';

type PendingPaymentAction =
  | { readonly kind: 'add' }
  | { readonly kind: 'delete'; readonly id: string }
  | { readonly kind: 'default'; readonly id: string };

type PaymentActionRetry =
  | { readonly kind: 'reload' }
  | { readonly kind: 'default'; readonly id: string };

export interface PaymentMethodsSectionViewProps {
  readonly methods: readonly RiderPaymentMethodView[];
  readonly loading: boolean;
  readonly loadError: string | undefined;
  readonly actionError: string | undefined;
  readonly defaultStatus: string | undefined;
  readonly pendingAction: PendingPaymentAction | undefined;
  readonly methodType: MethodType;
  readonly brand: string;
  readonly last4: string;
  readonly expMonth: string;
  readonly expYear: string;
  readonly onRetryLoad: () => void;
  readonly onRetryAction?: (() => void) | undefined;
  readonly onSwitchType: (type: MethodType) => void;
  readonly onBrandChange: (value: string) => void;
  readonly onLast4Change: (value: string) => void;
  readonly onExpMonthChange: (value: string) => void;
  readonly onExpYearChange: (value: string) => void;
  readonly onAdd: () => void;
  readonly onRemove: (id: string) => void;
  readonly onSetDefault: (id: string) => void;
}

/**
 * Presentational payment-method list/add/delete/default surface. Safe metadata
 * only; the Default marker comes strictly from API is_default state.
 */
export function PaymentMethodsSectionView({
  methods,
  loading,
  loadError,
  actionError,
  defaultStatus,
  pendingAction,
  methodType,
  brand,
  last4,
  expMonth,
  expYear,
  onRetryLoad,
  onRetryAction,
  onSwitchType,
  onBrandChange,
  onLast4Change,
  onExpMonthChange,
  onExpYearChange,
  onAdd,
  onRemove,
  onSetDefault,
}: PaymentMethodsSectionViewProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const stacked = stacksAtTextScale(textScale);
  const busy = pendingAction !== undefined;
  const adding = pendingAction?.kind === 'add';
  const bodyStyle = {
    color: theme.color.fg,
    ...bodyText(theme),
    fontSize: theme.font.body * textScale,
  };
  const mutedStyle = {
    color: theme.color.muted,
    ...metaText(theme),
    fontSize: theme.font.meta * textScale,
  };

  return (
    <View testID="rider-payment-methods" style={{ gap: theme.space[3] }}>
      {loading ? (
        <Text style={mutedStyle}>Loading payment methods…</Text>
      ) : null}

      {!loading && loadError ? (
        <ErrorRow testID="rider-payment-error" message={loadError} onRetry={onRetryLoad} />
      ) : null}

      {!loading && !loadError ? (
        <>
          {methods.length === 0 ? (
            <Text style={mutedStyle}>No payment methods saved.</Text>
          ) : (
            <View
              style={{
                backgroundColor: theme.color.surface,
                borderColor: theme.color.line,
                borderWidth: theme.border.width,
                borderRadius: theme.radius.md,
              }}
            >
              {methods.map((method) => {
                const removing = pendingAction?.kind === 'delete' && pendingAction.id === method.id;
                const settingDefault = pendingAction?.kind === 'default'
                  && pendingAction.id === method.id;
                return (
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
                      <View
                        style={{
                          flexDirection: 'row',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          gap: theme.space[2],
                        }}
                      >
                        <Text style={bodyStyle}>{paymentMethodLabel(method)}</Text>
                        {method.isDefault ? (
                          <StatusChip
                            testID={`rider-payment-method-default-badge-${method.id}`}
                            label="Default"
                            tone="accent"
                            density="compact"
                            textScale={textScale}
                          />
                        ) : null}
                      </View>
                      {paymentMethodDetail(method) ? (
                        <Text style={mutedStyle}>{paymentMethodDetail(method)}</Text>
                      ) : null}
                    </View>
                    <View
                      style={{
                        flexDirection: stacked ? 'column' : 'row',
                        flexWrap: 'wrap',
                        alignItems: stacked ? 'stretch' : 'center',
                        gap: theme.space[2],
                        width: stacked ? '100%' : undefined,
                      }}
                    >
                      <Button
                        testID={`rider-payment-method-default-${method.id}`}
                        label={settingDefault ? 'Setting default…' : 'Set as default'}
                        icon="check"
                        variant="secondary"
                        density="compact"
                        onPress={() => onSetDefault(method.id)}
                        disabled={busy || method.isDefault}
                        accessibilityLabel={method.isDefault
                          ? `Default payment method: ${paymentMethodLabel(method)}`
                          : `Set ${paymentMethodLabel(method)} as default`}
                        textScale={textScale}
                      />
                      <Button
                        testID="rider-payment-method-remove"
                        label={removing ? 'Removing…' : 'Remove'}
                        icon="x"
                        variant="quiet"
                        density="compact"
                        onPress={() => onRemove(method.id)}
                        disabled={busy}
                        accessibilityLabel={`Remove ${paymentMethodLabel(method)}`}
                        textScale={textScale}
                      />
                    </View>
                  </View>
                );
              })}
            </View>
          )}

          {defaultStatus ? (
            <Text
              testID="rider-payment-default-status"
              accessibilityLiveRegion="polite"
              style={bodyStyle}
            >
              {defaultStatus}
            </Text>
          ) : null}

          {actionError ? (
            <ErrorRow
              testID="rider-payment-error"
              message={actionError}
              onRetry={onRetryAction}
            />
          ) : null}

          <View style={{ gap: theme.space[2] }}>
            <Text
              style={{
                ...bodyStyle,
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
                onPress={() => onSwitchType('card')}
                disabled={busy}
                textScale={textScale}
              />
              <Button
                testID="rider-payment-method-type-wallet"
                label="Wallet"
                variant={methodType === 'wallet' ? 'primary' : 'secondary'}
                density="compact"
                accessibilityState={{ selected: methodType === 'wallet' }}
                onPress={() => onSwitchType('wallet')}
                disabled={busy}
                textScale={textScale}
              />
            </View>
            <TextField
              label={methodType === 'card' ? 'Card brand' : 'Wallet brand (optional)'}
              testID="rider-payment-method-brand"
              value={brand}
              onChangeText={onBrandChange}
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
                  onChangeText={onLast4Change}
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
                  onChangeText={onExpMonthChange}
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
                  onChangeText={onExpYearChange}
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
              label={adding ? 'Adding…' : 'Add payment method'}
              icon="card"
              onPress={onAdd}
              disabled={busy}
              textScale={textScale}
            />
          </View>
        </>
      ) : null}
    </View>
  );
}

/**
 * Rider payment-method management: list/add/delete plus explicit default
 * selection against the persisted rider endpoints. Only safe display metadata
 * is entered or rendered; the default is applied only from the server reply.
 */
export default function PaymentMethodsSection() {
  const { methods, loading, error: loadError, reload, updateMethods } = usePaymentMethods(true);
  const [methodType, setMethodType] = useState<MethodType>('card');
  const [brand, setBrand] = useState('');
  const [last4, setLast4] = useState('');
  const [expMonth, setExpMonth] = useState('');
  const [expYear, setExpYear] = useState('');
  const [pendingAction, setPendingAction] = useState<PendingPaymentAction | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const [actionRetry, setActionRetry] = useState<PaymentActionRetry | undefined>(undefined);
  const [defaultStatus, setDefaultStatus] = useState<string | undefined>(undefined);
  const inFlightRef = useRef(false);

  const handleAdd = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setPendingAction({ kind: 'add' });
    setActionError(undefined);
    setActionRetry(undefined);
    setDefaultStatus(undefined);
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
      setPendingAction(undefined);
    }
  }, [brand, expMonth, expYear, last4, methodType, reload, updateMethods]);

  const handleRemove = useCallback(async (id: string): Promise<void> => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setPendingAction({ kind: 'delete', id });
    setActionError(undefined);
    setActionRetry(undefined);
    setDefaultStatus(undefined);
    try {
      await riderApi.deletePaymentMethod(id);
      updateMethods((current) => current.filter((item) => item.id !== id));
    } catch (cause) {
      // 409 CONFLICT (in use) keeps the row and shows the public message verbatim.
      setActionError(apiFailureMessage(cause));
    } finally {
      inFlightRef.current = false;
      setPendingAction(undefined);
    }
  }, [updateMethods]);

  const handleSetDefault = useCallback(async (id: string): Promise<void> => {
    if (inFlightRef.current) return;
    const target = methods.find((method) => method.id === id);
    // Repeating the current default is an explicit no-op.
    if (!target || target.isDefault) return;
    inFlightRef.current = true;
    setPendingAction({ kind: 'default', id });
    setActionError(undefined);
    setActionRetry(undefined);
    setDefaultStatus(undefined);
    try {
      const outcome = await runSetDefaultPaymentMethod(id, {
        setDefault: () => riderApi.setDefaultPaymentMethod(id),
        failureFrom: toApiFailure,
        isCurrent: () => true,
      });
      if (outcome.kind === 'stale') return;
      if (outcome.kind === 'updated') {
        if (methods.some((method) => method.id === outcome.method.id)) {
          updateMethods((current) => applyDefaultPaymentMethod(current, outcome.method));
          setDefaultStatus(`${paymentMethodLabel(outcome.method)} is now your default payment method.`);
        } else {
          reload();
        }
        return;
      }
      if (outcome.kind === 'reload') {
        // 404/409 (or malformed reply): re-read authoritative server state.
        if (outcome.message !== undefined) setActionError(outcome.message);
        setActionRetry({ kind: 'reload' });
        reload();
        return;
      }
      setActionError(outcome.message);
      setActionRetry({ kind: 'default', id });
    } finally {
      inFlightRef.current = false;
      setPendingAction(undefined);
    }
  }, [methods, reload, updateMethods]);

  const handleRetryAction = useCallback((): void => {
    if (!actionRetry) return;
    if (actionRetry.kind === 'reload') {
      setActionError(undefined);
      setActionRetry(undefined);
      reload();
      return;
    }
    void handleSetDefault(actionRetry.id);
  }, [actionRetry, handleSetDefault, reload]);

  const switchType = (next: MethodType): void => {
    setMethodType(next);
    if (next === 'wallet') {
      setLast4('');
      setExpMonth('');
      setExpYear('');
    }
  };

  return (
    <PaymentMethodsSectionView
      methods={methods}
      loading={loading}
      loadError={loadError}
      actionError={actionError}
      defaultStatus={defaultStatus}
      pendingAction={pendingAction}
      methodType={methodType}
      brand={brand}
      last4={last4}
      expMonth={expMonth}
      expYear={expYear}
      onRetryLoad={reload}
      onRetryAction={actionRetry ? handleRetryAction : undefined}
      onSwitchType={switchType}
      onBrandChange={setBrand}
      onLast4Change={setLast4}
      onExpMonthChange={setExpMonth}
      onExpYearChange={setExpYear}
      onAdd={() => void handleAdd()}
      onRemove={(id) => void handleRemove(id)}
      onSetDefault={(id) => void handleSetDefault(id)}
    />
  );
}
