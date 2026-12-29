import { useCallback, useEffect, useRef, useState } from 'react';
import { SafeAreaView, ScrollView, Text, View } from 'react-native';
import { Button, ErrorRow, SectionHeader, Sheet, TierRow, useTheme } from '@poc/ui';
import { driverApi } from '../../api/client';
import { retainOnNotModified } from '../../core/conditional';
import { publicMessage } from '../../core/errors';
import { formatEarningAmount } from '../../core/honesty';
import { earningsFrom, type EarningsSnapshot } from '../../core/receipt';
import { earningsAfterWithdrawal, newWithdrawKey, withdrawableCents } from '../../core/earnings';

export function EarningsScreen() {
  const theme = useTheme();
  const [earnings, setEarnings] = useState<EarningsSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [withdrawKey, setWithdrawKey] = useState<string | undefined>(undefined);
  const [withdrawBusy, setWithdrawBusy] = useState(false);
  const [withdrawError, setWithdrawError] = useState<string | undefined>(undefined);
  const [withdrawNotice, setWithdrawNotice] = useState<string | undefined>(undefined);
  const requestRef = useRef(0);
  const mountedRef = useRef(true);

  const loadEarnings = useCallback(async (): Promise<void> => {
    const requestId = ++requestRef.current;
    setLoading(true);
    setError(undefined);
    try {
      const result = await driverApi.getEarningsConditional();
      if (!mountedRef.current || requestId !== requestRef.current) return;
      const incoming = earningsFrom(result.data);
      setEarnings((current) => retainOnNotModified(current, incoming, result.notModified));
    } catch (cause) {
      if (!mountedRef.current || requestId !== requestRef.current) return;
      setError(publicMessage(cause));
    } finally {
      if (mountedRef.current && requestId === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadEarnings();
    return () => {
      mountedRef.current = false;
    };
  }, [loadEarnings]);

  const currency = earnings?.currency;
  const today = earnings?.todayCents !== undefined
    ? formatEarningAmount(earnings.todayCents, currency)
    : 'Not reported';
  const available = formatEarningAmount(earnings?.availableCents, currency);
  const monthTotal = formatEarningAmount(earnings?.monthTotalCents, currency);
  const monthDetail = earnings?.monthTrips !== undefined ? `${earnings.monthTrips} trips` : undefined;
  const monthAccessibility = earnings?.monthTrips !== undefined
    ? `This month earnings: ${monthTotal}, ${earnings.monthTrips} trips`
    : `This month earnings: ${monthTotal}`;
  const canWithdraw = withdrawableCents(earnings?.availableCents) > 0;

  const openWithdraw = (): void => {
    setWithdrawKey(newWithdrawKey());
    setWithdrawError(undefined);
    setWithdrawNotice(undefined);
    setWithdrawOpen(true);
  };

  const cancelWithdraw = (): void => {
    if (withdrawBusy) return;
    setWithdrawOpen(false);
    setWithdrawKey(undefined);
    setWithdrawError(undefined);
  };

  const confirmWithdraw = async (): Promise<void> => {
    if (withdrawBusy) return;
    const amountCents = withdrawableCents(earnings?.availableCents);
    if (amountCents <= 0) return;
    const key = withdrawKey ?? newWithdrawKey();
    if (key !== withdrawKey) setWithdrawKey(key);
    setWithdrawBusy(true);
    setWithdrawError(undefined);
    setWithdrawNotice(undefined);
    try {
      const response = await driverApi.withdrawEarnings(amountCents, key);
      if (!mountedRef.current) return;
      setEarnings(earningsAfterWithdrawal(response));
      setWithdrawOpen(false);
      setWithdrawKey(undefined);
      setWithdrawNotice('Withdrawal requested');
    } catch (cause) {
      if (!mountedRef.current) return;
      setWithdrawError(publicMessage(cause));
    } finally {
      if (mountedRef.current) setWithdrawBusy(false);
    }
  };

  const shownError = error ?? withdrawError;
  const retryError = (): void => {
    if (error) {
      void loadEarnings();
      return;
    }
    if (withdrawError) void confirmWithdraw();
  };

  return (
    <SafeAreaView testID="driver-earnings-screen" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: theme.space[3], padding: theme.space[3] }}
        keyboardShouldPersistTaps="handled"
      >
        <SectionHeader
          title="Earnings"
          eyebrow="LEDGER"
          density="comfortable"
          trailing={
            <Button
              testID="driver-earnings-refresh"
              label="Refresh"
              icon="refresh"
              variant="secondary"
              density="compact"
              disabled={loading || withdrawBusy}
              onPress={() => void loadEarnings()}
            />
          }
        />

        <Sheet title="Ledger" density="comfortable">
          <View style={{ gap: theme.space[2] }}>
            <TierRow
              label="Today"
              total={today}
              variant="static"
              density="compact"
              testID="driver-earnings-today"
              accessibilityLabel={`Today earnings: ${today}`}
            />
            <TierRow
              label="Available"
              total={available}
              variant="static"
              density="compact"
              testID="driver-earnings"
              accessibilityLabel={`Available earnings: ${available}`}
            />
            <TierRow
              label="This month"
              detail={monthDetail}
              total={monthTotal}
              variant="static"
              density="compact"
              testID="driver-earnings-month"
              accessibilityLabel={monthAccessibility}
            />
          </View>
        </Sheet>

        {loading && earnings === null ? (
          <Text style={{ color: theme.color.muted, fontSize: theme.font.base }}>Loading…</Text>
        ) : null}

        {withdrawNotice ? (
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: theme.color.fg, fontSize: theme.font.base }}
          >
            {withdrawNotice}
          </Text>
        ) : null}

        {canWithdraw ? (
          withdrawOpen ? (
            <Sheet title="Confirm withdrawal" density="comfortable" variant="flat">
              <View style={{ gap: theme.space[2] }}>
                <Text style={{ color: theme.color.fg, fontSize: theme.font.base }}>
                  Withdraw {available} from your available balance?
                </Text>
                <Button
                  label={withdrawBusy ? 'Withdrawing…' : 'Confirm withdrawal'}
                  icon="check"
                  density="comfortable"
                  disabled={withdrawBusy}
                  onPress={() => void confirmWithdraw()}
                />
                <Button
                  label="Cancel"
                  variant="quiet"
                  density="comfortable"
                  disabled={withdrawBusy}
                  onPress={cancelWithdraw}
                />
              </View>
            </Sheet>
          ) : (
            <Button
              label="Withdraw"
              icon="card"
              density="comfortable"
              disabled={withdrawBusy || loading}
              onPress={openWithdraw}
            />
          )
        ) : null}

        {shownError ? (
          <ErrorRow
            testID="driver-earnings-error"
            message={shownError}
            onRetry={retryError}
            retryLabel="Retry"
            variant="banner"
            density="comfortable"
          />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
