import { useCallback, useEffect, useRef, useState } from 'react';
import { PixelRatio, SafeAreaView, ScrollView, Text, View } from 'react-native';
import { Button, ErrorRow, SectionHeader, Sheet, TierRow, useTheme } from '@poc/ui';
import { driverApi } from '../../api/client';
import { retainOnNotModified } from '../../core/conditional';
import { publicMessage } from '../../core/errors';
import { formatEarningAmount } from '../../core/honesty';
import { earningsFrom, type EarningsSnapshot } from '../../core/receipt';
import {
  CASH_EARNINGS_PAID_NOTE,
  CASH_EARNINGS_SUPPORTING_COPY,
  earningsAfterWithdrawal,
  hasCashEarnings,
  newWithdrawKey,
  withdrawableCents,
  type CashEarningsSnapshot,
} from '../../core/earnings';

export interface EarningsScreenProps {
  /** Optional explicit scale for tests/stories; defaults to the OS font scale. */
  readonly textScale?: number;
}

export function EarningsScreen({ textScale: textScaleProp }: EarningsScreenProps = {}) {
  const theme = useTheme();
  const textScale = Math.max(1, textScaleProp ?? PixelRatio.getFontScale());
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
  const cash = hasCashEarnings(earnings) ? earnings?.cash : undefined;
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
              textScale={textScale}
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
              textScale={textScale}
            />
            <TierRow
              label="Available"
              total={available}
              variant="static"
              density="compact"
              testID="driver-earnings"
              accessibilityLabel={`Available earnings: ${available}`}
              textScale={textScale}
            />
            <TierRow
              label="This month"
              detail={monthDetail}
              total={monthTotal}
              variant="static"
              density="compact"
              testID="driver-earnings-month"
              accessibilityLabel={monthAccessibility}
              textScale={textScale}
            />
          </View>
        </Sheet>

        {cash ? (
          <Sheet title="Earnings" density="comfortable" variant="flat">
            <EarningsCashSection cash={cash} textScale={textScale} />
          </Sheet>
        ) : null}

        {loading && earnings === null ? (
          <Text style={{ color: theme.color.muted, fontSize: theme.font.base * textScale }}>Loading…</Text>
        ) : null}

        {withdrawNotice ? (
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: theme.color.fg, fontSize: theme.font.base * textScale }}
          >
            {withdrawNotice}
          </Text>
        ) : null}

        {canWithdraw ? (
          withdrawOpen ? (
            <Sheet title="Confirm withdrawal" density="comfortable" variant="flat">
              <View style={{ gap: theme.space[2] }}>
                <Text style={{ color: theme.color.fg, fontSize: theme.font.base * textScale }}>
                  Withdraw {available} from your available balance?
                </Text>
                <Button
                  label={withdrawBusy ? 'Withdrawing…' : 'Confirm withdrawal'}
                  icon="check"
                  density="comfortable"
                  disabled={withdrawBusy}
                  onPress={() => void confirmWithdraw()}
                  textScale={textScale}
                />
                <Button
                  label="Cancel"
                  variant="quiet"
                  density="comfortable"
                  disabled={withdrawBusy}
                  onPress={cancelWithdraw}
                  textScale={textScale}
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
              textScale={textScale}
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

export interface EarningsCashSectionProps {
  readonly cash: CashEarningsSnapshot;
  readonly textScale?: number;
}

/**
 * Cash earnings split (paid directly to the driver). Presentation only; the
 * strict all-or-nothing parser in core/earnings decides whether it renders.
 */
export function EarningsCashSection({ cash, textScale = 1 }: EarningsCashSectionProps) {
  const theme = useTheme();
  const total = formatEarningAmount(cash.totalCents, cash.currency);
  const pending = formatEarningAmount(cash.pendingCents, cash.currency);
  const confirmed = formatEarningAmount(cash.confirmedCents, cash.currency);
  return (
    <View
      testID="driver-earnings-cash-section"
      accessibilityLabel="Cash"
      style={{ gap: theme.space[2] }}
    >
      <Text
        style={{
          color: theme.color.fg,
          fontSize: theme.font.base * textScale,
          fontWeight: theme.font.strong,
        }}
      >
        Cash
      </Text>
      <Text style={{ color: theme.color.muted, fontSize: theme.font.micro * textScale }}>
        {CASH_EARNINGS_SUPPORTING_COPY}
      </Text>
      <Text style={{ color: theme.color.muted, fontSize: theme.font.micro * textScale }}>
        {CASH_EARNINGS_PAID_NOTE}
      </Text>
      <TierRow
        label="Cash total"
        total={total}
        variant="static"
        density="compact"
        testID="driver-earnings-cash-total"
        accessibilityLabel={`Cash total: ${total}`}
        textScale={textScale}
      />
      <TierRow
        label="Pending"
        total={pending}
        variant="static"
        density="compact"
        testID="driver-earnings-cash-pending"
        accessibilityLabel={`Cash pending: ${pending}`}
        textScale={textScale}
      />
      <TierRow
        label="Confirmed"
        total={confirmed}
        variant="static"
        density="compact"
        testID="driver-earnings-cash-confirmed"
        accessibilityLabel={`Cash confirmed: ${confirmed}`}
        textScale={textScale}
      />
    </View>
  );
}
