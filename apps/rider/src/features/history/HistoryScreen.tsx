import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import type { HandlerRideReceiptResponse, ModelRide } from '@ride-hailing/api-client';
import {
  Button,
  EmptyState,
  ErrorRow,
  SectionHeader,
  StatusChip,
  TierRow,
  bodyText,
  metaText,
  numericText,
  useTheme,
} from '@poc/ui';
import { apiFailureMessage, riderApi } from '../../services/api';
import { ScreenFrame } from '../a11y/ScreenFrame';
import { useTextScale } from '../a11y/textScale';
import { CancellationReceiptSection } from '../ride/CancellationReceiptSection';
import {
  receiptBreakdown,
  type ReceiptCancellationSummary,
} from '../ride/receiptBreakdown';
import {
  HISTORY_PAGE_LIMIT,
  appendHistoryRides,
  beginHistoryLoadMore,
  beginHistoryReset,
  cancelHistoryRequests,
  canLoadMoreHistory,
  createHistoryRequestState,
  endHistoryLoadMore,
  historyPaginationView,
  historyRowFromRide,
  isCurrentHistoryRequest,
  parseHistoryPage,
  resolveHistoryReceiptResult,
  resolveHistoryResetResult,
  type RideHistoryRowView,
} from './history';

function ReceiptDetail({
  rideId,
  ride,
  receipt,
  loading,
  error,
  onRetry,
  onOpenPaymentMethods,
  onCancellationUpdated,
}: {
  readonly rideId: string | undefined;
  readonly ride: RideHistoryRowView | undefined;
  readonly receipt: HandlerRideReceiptResponse | undefined;
  readonly loading: boolean;
  readonly error: string | undefined;
  readonly onRetry: () => void;
  readonly onOpenPaymentMethods?: (() => void) | undefined;
  readonly onCancellationUpdated?: (summary: ReceiptCancellationSummary) => void;
}) {
  const theme = useTheme();
  const textScale = useTextScale();
  const breakdown = receiptBreakdown(receipt?.receipt);

  return (
    <View testID="rider-history-detail" style={{ gap: theme.space[3] }}>
      {ride ? (
        <View style={{ gap: theme.space[1] }}>
          <StatusChip label={ride.status} tone="neutral" density="compact" textScale={textScale} />
          <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
            {ride.pickup}
          </Text>
          <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
            {ride.dropoff}
          </Text>
          <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
            {ride.date}
          </Text>
        </View>
      ) : null}

      {loading ? (
        <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
          Loading receipt…
        </Text>
      ) : null}

      {!loading && error ? (
        <View style={{ gap: theme.space[2] }}>
          <ErrorRow testID="rider-history-error" message={error} />
          <Button
            testID="rider-history-retry"
            label="Retry"
            icon="refresh"
            variant="secondary"
            onPress={onRetry}
            textScale={textScale}
          />
        </View>
      ) : null}

      {!loading && !error ? (
        <>
          <View style={{ gap: theme.space[1] }}>
            <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
              Final charge
            </Text>
            <Text
              testID="rider-receipt-total"
              style={{
                color: theme.color.fg,
                fontSize: theme.font.title * textScale,
                ...numericText(theme),
              }}
            >
              {breakdown.total}
            </Text>
          </View>
          {breakdown.rows.length > 0 ? (
            <View
              style={{
                backgroundColor: theme.color.surface,
                borderColor: theme.color.line,
                borderWidth: theme.border.width,
                borderRadius: theme.radius.md,
              }}
            >
              {breakdown.rows.map((row) => (
                <TierRow
                  key={row.testID}
                  testID={row.testID}
                  label={row.label}
                  detail={row.detail}
                  total={row.value}
                  variant="static"
                  density="compact"
                  textScale={textScale}
                />
              ))}
            </View>
          ) : null}
          {breakdown.context ? (
            <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
              {breakdown.context}
            </Text>
          ) : null}
          {breakdown.cancellation ? (
            <CancellationReceiptSection
              rideId={rideId}
              cancellation={breakdown.cancellation}
              hasPaymentMethod={ride?.hasPaymentMethod}
              onOpenPaymentMethods={onOpenPaymentMethods}
              onCancellationUpdated={onCancellationUpdated}
            />
          ) : null}
        </>
      ) : null}
    </View>
  );
}

/** Read-only ride history with a per-row receipt detail fetched on demand. */
export default function HistoryScreen({
  onOpenPaymentMethods,
}: {
  readonly onOpenPaymentMethods?: (() => void) | undefined;
} = {}) {
  const theme = useTheme();
  const textScale = useTextScale();
  const [rides, setRides] = useState<readonly ModelRide[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loadMoreError, setLoadMoreError] = useState<string | undefined>(undefined);
  const [version, setVersion] = useState(0);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [receipt, setReceipt] = useState<HandlerRideReceiptResponse | undefined>(undefined);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState<string | undefined>(undefined);
  const [receiptVersion, setReceiptVersion] = useState(0);
  const [cancellationByRide, setCancellationByRide] = useState<
    Readonly<Record<string, ReceiptCancellationSummary>>
  >({});
  const requestStateRef = useRef(createHistoryRequestState());
  const hasPageRef = useRef(false);
  const receiptLoadedIdRef = useRef<string | undefined>(undefined);
  const cancellationFetchRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const requests = requestStateRef.current;
    const generation = beginHistoryReset(requests);
    const hadPage = hasPageRef.current;
    if (!hadPage) setLoading(true);
    setLoadingMore(false);
    setError(undefined);
    setLoadMoreError(undefined);
    riderApi.rideHistoryResult({ limit: HISTORY_PAGE_LIMIT })
      .then((result) => {
        if (!isCurrentHistoryRequest(requests, generation)) return;
        // A 304 for the already-loaded current page preserves the existing
        // rows, cursor metadata, scroll position and receipt selection.
        const outcome = resolveHistoryResetResult(hadPage, result);
        if (outcome.preserve) return;
        setRides(outcome.page.rides);
        setNextCursor(outcome.page.nextCursor);
        setHasMore(outcome.page.hasMore);
        hasPageRef.current = true;
      })
      .catch((cause: unknown) => {
        if (!isCurrentHistoryRequest(requests, generation)) return;
        setRides([]);
        setNextCursor(undefined);
        setHasMore(false);
        hasPageRef.current = false;
        setError(apiFailureMessage(cause));
      })
      .finally(() => {
        if (isCurrentHistoryRequest(requests, generation)) setLoading(false);
      });
    return () => {
      cancelHistoryRequests(requests);
    };
  }, [version]);

  useEffect(() => {
    if (!selectedId) {
      setReceipt(undefined);
      setReceiptError(undefined);
      setReceiptLoading(false);
      receiptLoadedIdRef.current = undefined;
      return;
    }
    let alive = true;
    const hadReceipt = receiptLoadedIdRef.current === selectedId;
    if (!hadReceipt) {
      setReceipt(undefined);
      setReceiptLoading(true);
      receiptLoadedIdRef.current = undefined;
    }
    setReceiptError(undefined);
    riderApi.receiptResult(selectedId)
      .then((result) => {
        if (!alive) return;
        const application = resolveHistoryReceiptResult(hadReceipt, result);
        if (application.preserve) {
          // 304: keep the rendered receipt values/selection without flashing
          // the loading state.
          receiptLoadedIdRef.current = selectedId;
          return;
        }
        // 200, or a cache-hit 304 on a fresh screen, materializes the data.
        setReceipt(application.receipt);
        const loadedCancellation = receiptBreakdown(application.receipt.receipt).cancellation;
        if (loadedCancellation !== undefined) {
          setCancellationByRide((current) => ({ ...current, [selectedId]: loadedCancellation }));
        }
        receiptLoadedIdRef.current = selectedId;
      })
      .catch((cause: unknown) => {
        if (alive) setReceiptError(apiFailureMessage(cause));
      })
      .finally(() => {
        if (alive) setReceiptLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [selectedId, receiptVersion]);

  // Owner-rider fee payment summaries live on receipt.cancellation, so fetch
  // them lazily for charged cancelled rows (never for free rows) and cache the
  // result for the list row and the receipt detail.
  useEffect(() => {
    let alive = true;
    for (const ride of rides) {
      const id = ride.id;
      if (!id || ride.status !== 'cancelled') continue;
      const feeCents = ride.cancellation_fee_cents;
      if (typeof feeCents !== 'number' || feeCents <= 0) continue;
      if (cancellationByRide[id] !== undefined || cancellationFetchRef.current.has(id)) continue;
      cancellationFetchRef.current.add(id);
      riderApi.receiptResult(id)
        .then((result) => {
          if (!alive) return;
          const summary = receiptBreakdown(result.data.receipt).cancellation;
          if (summary === undefined) return;
          setCancellationByRide((current) => (
            current[id] !== undefined ? current : { ...current, [id]: summary }
          ));
        })
        .catch(() => {
          // The dedicated receipt detail fetch still surfaces receipt errors on tap.
        });
    }
    return () => {
      alive = false;
    };
  }, [rides, cancellationByRide]);

  const rows = useMemo(
    () => rides.map((ride) => ({
      ride,
      row: historyRowFromRide(
        ride,
        ride.id !== undefined ? cancellationByRide[ride.id] : undefined,
      ),
    })),
    [rides, cancellationByRide],
  );
  const selectedRow = rows.find((entry) => entry.row.id === selectedId)?.row;
  const retry = useCallback(() => setVersion((value) => value + 1), []);
  const loadMore = useCallback(async (): Promise<void> => {
    if (loading || !canLoadMoreHistory(hasMore, nextCursor) || nextCursor === undefined) return;
    const requests = requestStateRef.current;
    const generation = beginHistoryLoadMore(requests);
    if (generation === undefined) return;
    const cursor = nextCursor;
    setLoadingMore(true);
    setLoadMoreError(undefined);
    try {
      const result = await riderApi.rideHistoryResult({ cursor, limit: HISTORY_PAGE_LIMIT });
      if (!isCurrentHistoryRequest(requests, generation)) return;
      // On 304 the helper returns the cached page; appending is idempotent by
      // ride id and preserves existing rows/cursor metadata.
      const page = parseHistoryPage(result.data);
      setRides((current) => appendHistoryRides(current, page.rides));
      setNextCursor(page.nextCursor);
      setHasMore(page.hasMore);
      hasPageRef.current = true;
    } catch (cause: unknown) {
      if (!isCurrentHistoryRequest(requests, generation)) return;
      setLoadMoreError(apiFailureMessage(cause));
    } finally {
      if (endHistoryLoadMore(requests, generation)) setLoadingMore(false);
    }
  }, [hasMore, loading, nextCursor]);
  const pagination = historyPaginationView({ hasMore, nextCursor, loadingMore, loadMoreError });
  const closeReceipt = useCallback(() => {
    setSelectedId(undefined);
    setReceipt(undefined);
    setReceiptError(undefined);
    setReceiptVersion(0);
    receiptLoadedIdRef.current = undefined;
  }, []);

  return (
    <ScreenFrame testID="rider-history" keyboard={false}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: theme.space[4],
          gap: theme.space[3],
          maxWidth: theme.size.touchMin * 12,
          width: '100%',
          alignSelf: 'center',
        }}
      >
        <SectionHeader title="Ride history" eyebrow="PAST TRIPS" textScale={textScale} />

        {selectedId ? (
          <>
            <Button
              testID="rider-history-back"
              label="Back to history"
              variant="quiet"
              icon="arrow-left"
              onPress={closeReceipt}
              textScale={textScale}
            />
            <ReceiptDetail
              rideId={selectedId}
              ride={selectedRow}
              receipt={receipt}
              loading={receiptLoading}
              error={receiptError}
              onRetry={() => setReceiptVersion((value) => value + 1)}
              onOpenPaymentMethods={onOpenPaymentMethods}
              onCancellationUpdated={(summary) => {
                if (selectedId === undefined) return;
                setCancellationByRide((current) => ({ ...current, [selectedId]: summary }));
              }}
            />
          </>
        ) : (
          <>
            {loading ? (
              <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                Loading ride history…
              </Text>
            ) : null}

            {!loading && error ? (
              <View style={{ gap: theme.space[2] }}>
                <ErrorRow testID="rider-history-error" message={error} />
                <Button
                  testID="rider-history-retry"
                  label="Retry"
                  icon="refresh"
                  variant="secondary"
                  onPress={retry}
                  textScale={textScale}
                />
              </View>
            ) : null}

            {!loading && !error && rows.length === 0 ? (
              <View testID="rider-history-empty">
                <EmptyState
                  title="No rides yet"
                  message="Completed rides and their receipts will appear here."
                  icon="clock"
                />
              </View>
            ) : null}

            {!loading && !error && rows.length > 0 ? (
              <View style={{ gap: theme.space[3] }}>
                <View style={{ gap: theme.space[2] }}>
                  {rows.map(({ row }) => (
                    <Pressable
                      key={row.id}
                      testID={`rider-history-row-${row.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={`Ride ${row.status}, ${row.pickup} to ${row.dropoff}`}
                      onPress={() => setSelectedId(row.id)}
                      style={{
                        minHeight: theme.size.touchMin,
                        padding: theme.space[3],
                        gap: theme.space[2],
                        backgroundColor: theme.color.surface,
                        borderColor: theme.color.line,
                        borderWidth: theme.border.width,
                        borderRadius: theme.radius.md,
                      }}
                    >
                      <View
                        style={{
                          flexDirection: 'row',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: theme.space[2],
                        }}
                      >
                        <StatusChip label={row.status} tone="neutral" density="compact" textScale={textScale} />
                        <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                          {row.date}
                        </Text>
                      </View>
                      <View style={{ gap: theme.space[1] }}>
                        <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                          {row.pickup}
                        </Text>
                        <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                          {row.dropoff}
                        </Text>
                      </View>
                      {row.cancellation ? (
                        <View
                          testID="rider-history-cancel-fee"
                          style={{ gap: theme.space[1] }}
                        >
                          <View
                            style={{
                              flexDirection: 'row',
                              flexWrap: 'wrap',
                              alignItems: 'center',
                              gap: theme.space[2],
                            }}
                          >
                            {row.cancellation.reasonLabel ? (
                              <Text
                                style={{
                                  color: theme.color.fg,
                                  ...bodyText(theme),
                                  fontSize: theme.font.body * textScale,
                                  flexShrink: 1,
                                }}
                              >
                                {row.cancellation.reasonLabel}
                              </Text>
                            ) : null}
                            <StatusChip
                              label={row.cancellation.free ? 'Free' : row.cancellation.feeLabel}
                              tone={row.cancellation.free ? 'neutral' : 'accent'}
                              density="compact"
                              textScale={textScale}
                            />
                          </View>
                          {row.cancellation.cancelledByLabel ? (
                            <Text
                              style={{
                                color: theme.color.muted,
                                ...metaText(theme),
                                fontSize: theme.font.meta * textScale,
                              }}
                            >
                              {row.cancellation.cancelledByLabel}
                            </Text>
                          ) : null}
                          {row.cancellation.payment ? (
                            <Text
                              style={{
                                color: theme.color.muted,
                                ...metaText(theme),
                                fontSize: theme.font.meta * textScale,
                              }}
                            >
                              {row.cancellation.payment.amountLabel
                                ? `${row.cancellation.payment.statusLabel} · ${row.cancellation.payment.amountLabel}`
                                : row.cancellation.payment.statusLabel}
                            </Text>
                          ) : null}
                        </View>
                      ) : null}
                      <Text
                        style={{
                          color: theme.color.fg,
                          fontSize: theme.font.base * textScale,
                          ...numericText(theme),
                        }}
                      >
                        {row.fare}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                {pagination.showLoadingMore ? (
                  <Text
                    testID="rider-history-loading-more"
                    accessibilityLiveRegion="polite"
                    style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}
                  >
                    Loading more rides…
                  </Text>
                ) : null}

                {pagination.showLoadMoreError && loadMoreError ? (
                  <View style={{ gap: theme.space[2] }}>
                    <ErrorRow testID="rider-history-load-more-error" message={loadMoreError} />
                    <Button
                      testID="rider-history-load-more-retry"
                      label="Retry loading more"
                      icon="refresh"
                      variant="secondary"
                      onPress={() => void loadMore()}
                      textScale={textScale}
                    />
                  </View>
                ) : null}

                {pagination.showLoadMore ? (
                  <Button
                    testID="rider-history-load-more"
                    label="Load more"
                    variant="secondary"
                    accessibilityHint="Loads older rides"
                    accessibilityState={{ busy: loadingMore }}
                    disabled={loadingMore}
                    onPress={() => void loadMore()}
                    textScale={textScale}
                  />
                ) : null}

                {pagination.showEnd ? (
                  <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                    No more rides
                  </Text>
                ) : null}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </ScreenFrame>
  );
}
