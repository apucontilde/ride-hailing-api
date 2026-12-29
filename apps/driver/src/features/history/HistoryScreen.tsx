import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, Text, View } from 'react-native';
import { Button, EmptyState, ErrorRow, SectionHeader, Sheet, TierRow, useTheme } from '@poc/ui';
import { driverApi } from '../../api/client';
import { publicMessage } from '../../core/errors';
import {
  HISTORY_PAGE_LIMIT,
  applyHistoryPageState,
  beginHistoryLoadMore,
  beginHistoryReset,
  cancelHistoryRequests,
  canLoadMoreHistory,
  createHistoryRequestState,
  endHistoryLoadMore,
  formatHistoryDate,
  historyPaginationView,
  historyPageFrom,
  isCurrentHistoryRequest,
  type HistoryPageState,
  type HistoryRide,
} from '../../core/history';
import { formatRideAmount, formatRideMinor } from '../../core/honesty';
import { receiptFrom, type ReceiptSnapshot } from '../../core/receipt';
import { CancellationSummary } from '../cancel/CancellationSummary';

const INITIAL_PAGE: HistoryPageState = {
  rides: [],
  nextCursor: undefined,
  hasMore: false,
  loaded: false,
};

export function HistoryScreen() {
  const theme = useTheme();
  const [page, setPage] = useState<HistoryPageState>(INITIAL_PAGE);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loadMoreError, setLoadMoreError] = useState<string | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [receipt, setReceipt] = useState<ReceiptSnapshot | null>(null);
  const [receiptLoading, setReceiptLoading] = useState(false);
  const [receiptError, setReceiptError] = useState<string | undefined>(undefined);
  const requestStateRef = useRef(createHistoryRequestState());
  const receiptRequestRef = useRef(0);
  const mountedRef = useRef(true);
  const selectedIdRef = useRef<string | undefined>(undefined);
  const receiptRideIdRef = useRef<string | undefined>(undefined);

  const loadHistory = useCallback(async (): Promise<void> => {
    const requests = requestStateRef.current;
    const generation = beginHistoryReset(requests);
    setLoading(true);
    setLoadingMore(false);
    setError(undefined);
    setLoadMoreError(undefined);
    try {
      const result = await driverApi.getDriverHistoryConditional({ limit: HISTORY_PAGE_LIMIT });
      if (!mountedRef.current || !isCurrentHistoryRequest(requests, generation)) return;
      const incoming = historyPageFrom(result.data);
      setPage((current) => applyHistoryPageState(current, incoming, {
        append: false,
        notModified: result.notModified,
      }));
    } catch (cause) {
      if (!mountedRef.current || !isCurrentHistoryRequest(requests, generation)) return;
      setError(publicMessage(cause));
      setPage((current) => (current.loaded ? current : { ...current, loaded: true }));
    } finally {
      if (mountedRef.current && isCurrentHistoryRequest(requests, generation)) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void loadHistory();
    return () => {
      mountedRef.current = false;
      cancelHistoryRequests(requestStateRef.current);
      receiptRequestRef.current += 1;
    };
  }, [loadHistory]);

  const loadMore = useCallback(async (): Promise<void> => {
    if (loading || !canLoadMoreHistory(page.hasMore, page.nextCursor) || page.nextCursor === undefined) return;
    const requests = requestStateRef.current;
    const generation = beginHistoryLoadMore(requests);
    if (generation === undefined) return;
    const cursor = page.nextCursor;
    setLoadingMore(true);
    setLoadMoreError(undefined);
    try {
      const result = await driverApi.getDriverHistoryConditional({ cursor, limit: HISTORY_PAGE_LIMIT });
      if (!mountedRef.current || !isCurrentHistoryRequest(requests, generation)) return;
      const incoming = historyPageFrom(result.data);
      setPage((current) => applyHistoryPageState(current, incoming, {
        append: true,
        notModified: result.notModified,
      }));
    } catch (cause) {
      if (!mountedRef.current || !isCurrentHistoryRequest(requests, generation)) return;
      setLoadMoreError(publicMessage(cause));
    } finally {
      if (mountedRef.current && endHistoryLoadMore(requests, generation)) setLoadingMore(false);
    }
  }, [loading, page.hasMore, page.nextCursor]);

  const openReceipt = async (ride: HistoryRide): Promise<void> => {
    const requestId = ++receiptRequestRef.current;
    const switching = selectedIdRef.current !== ride.id;
    selectedIdRef.current = ride.id;
    setSelectedId(ride.id);
    if (switching) {
      receiptRideIdRef.current = undefined;
      setReceipt(null);
    }
    setReceiptError(undefined);
    setReceiptLoading(true);
    try {
      const result = await driverApi.getReceiptConditional(ride.id);
      if (!mountedRef.current || requestId !== receiptRequestRef.current) return;
      if (result.notModified && receiptRideIdRef.current === ride.id) return;
      setReceipt(receiptFrom(result.data));
      receiptRideIdRef.current = ride.id;
    } catch (cause) {
      if (!mountedRef.current || requestId !== receiptRequestRef.current) return;
      setReceiptError(publicMessage(cause));
    } finally {
      if (mountedRef.current && requestId === receiptRequestRef.current) setReceiptLoading(false);
    }
  };

  const selectedRide = page.rides.find((ride) => ride.id === selectedId);
  const selectedCancellation = selectedRide?.cancellation ?? receipt?.cancellation;
  const showEmpty = page.loaded && !loading && error === undefined && page.rides.length === 0;
  const pagination = historyPaginationView({
    hasMore: page.hasMore,
    nextCursor: page.nextCursor,
    loadingMore,
    loadMoreError,
  });

  return (
    <SafeAreaView testID="driver-history" style={{ flex: 1, backgroundColor: theme.color.bg }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: theme.space[3], padding: theme.space[3] }}
        keyboardShouldPersistTaps="handled"
      >
        <SectionHeader title="Trip history" eyebrow="HISTORY" density="comfortable" />

        {loading && !page.loaded ? (
          <Text style={{ color: theme.color.muted, fontSize: theme.font.base }}>Loading…</Text>
        ) : null}

        {error ? (
          <View testID="driver-history-error" style={{ gap: theme.space[2] }}>
            <ErrorRow message={error} variant="banner" density="comfortable" />
            <Button
              testID="driver-history-retry"
              label="Retry"
              icon="refresh"
              variant="secondary"
              density="comfortable"
              onPress={() => void loadHistory()}
            />
          </View>
        ) : null}

        {showEmpty ? (
          <View testID="driver-history-empty">
            <EmptyState
              title="No trips yet"
              message="Completed trips will appear here."
              icon="clock"
              variant="compact"
              density="comfortable"
            />
          </View>
        ) : null}

        {!error && page.rides.length > 0 ? (
          <Sheet title="Past trips" density="comfortable">
            <View style={{ gap: theme.space[2] }}>
              <View>
                {page.rides.map((ride) => {
                  const fare = formatRideAmount(ride.fareMajor, ride.currency);
                  const date = formatHistoryDate(ride.date);
                  const selected = ride.id === selectedId;
                  return (
                    <Pressable
                      key={ride.id}
                      testID={`driver-history-row-${ride.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={`${ride.status}, ${ride.pickupAddress ?? 'Pickup not provided'} to ${ride.dropoffAddress ?? 'Dropoff not provided'}, ${date}, ${fare}`}
                      accessibilityState={{ selected }}
                      onPress={() => void openReceipt(ride)}
                      style={{
                        minHeight: theme.size.touchMin,
                        gap: theme.space[1],
                        paddingHorizontal: theme.space[2],
                        paddingVertical: theme.space[2],
                        borderBottomWidth: theme.border.width,
                        borderBottomColor: theme.color.line,
                        backgroundColor: selected ? theme.color.bg : theme.color.surface,
                      }}
                    >
                      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.space[2] }}>
                        <Text style={{ color: theme.color.fg, fontSize: theme.font.base, fontWeight: theme.font.strong }}>
                          {ride.status}
                        </Text>
                        <Text style={{ color: theme.color.fg, fontSize: theme.font.body, fontWeight: theme.font.strong }}>
                          {fare}
                        </Text>
                      </View>
                      <Text style={{ color: theme.color.fg, fontSize: theme.font.body }}>
                        {ride.pickupAddress ?? 'Pickup not provided'}
                      </Text>
                      <Text style={{ color: theme.color.fg, fontSize: theme.font.body }}>
                        {ride.dropoffAddress ?? 'Dropoff not provided'}
                      </Text>
                      <Text style={{ color: theme.color.muted, fontSize: theme.font.meta }}>{date}</Text>
                    </Pressable>
                  );
                })}
              </View>

              {pagination.showLoadingMore ? (
                <Text
                  testID="driver-history-loading-more"
                  accessibilityLiveRegion="polite"
                  style={{ color: theme.color.muted, fontSize: theme.font.base }}
                >
                  Loading more trips…
                </Text>
              ) : null}

              {pagination.showLoadMoreError && loadMoreError ? (
                <View
                  testID="driver-history-load-more-error"
                  accessibilityLiveRegion="polite"
                  style={{ gap: theme.space[2] }}
                >
                  <ErrorRow message={loadMoreError} variant="banner" density="comfortable" />
                  <Button
                    testID="driver-history-load-more-retry"
                    label="Retry loading more"
                    icon="refresh"
                    variant="secondary"
                    density="comfortable"
                    onPress={() => void loadMore()}
                  />
                </View>
              ) : null}

              {pagination.showLoadMore ? (
                <Button
                  testID="driver-history-load-more"
                  label="Load more"
                  icon="refresh"
                  variant="secondary"
                  density="comfortable"
                  disabled={loadingMore}
                  accessibilityState={{ busy: loadingMore }}
                  onPress={() => void loadMore()}
                />
              ) : null}

              {pagination.showEnd ? (
                <Text style={{ color: theme.color.muted, fontSize: theme.font.meta }}>No more trips</Text>
              ) : null}
            </View>
          </Sheet>
        ) : null}

        {selectedRide ? (
          <Sheet title="Fare breakdown" density="comfortable" variant="flat">
            {selectedCancellation ? (
              <CancellationSummary
                snapshot={selectedCancellation}
                currency={selectedCancellation.currency ?? receipt?.currency ?? selectedRide.currency}
                exponent={receipt?.minorUnitExponent}
                testID="driver-history-cancellation"
                feeTestID="driver-history-cancel-fee"
              />
            ) : null}
            {receiptLoading && receipt === null ? (
              <Text style={{ color: theme.color.muted, fontSize: theme.font.base }}>Loading receipt…</Text>
            ) : receiptError ? (
              <View style={{ gap: theme.space[2] }}>
                <ErrorRow message={receiptError} variant="banner" density="comfortable" />
                <Button
                  label="Retry receipt"
                  icon="refresh"
                  variant="secondary"
                  density="comfortable"
                  onPress={() => void openReceipt(selectedRide)}
                />
              </View>
            ) : (
              <View style={{ gap: theme.space[2] }}>
                <TierRow
                  label="Total"
                  total={formatRideMinor(
                    receipt?.totalMinor,
                    receipt?.currency ?? selectedRide.currency,
                    receipt?.minorUnitExponent,
                  )}
                  variant="static"
                  density="comfortable"
                />
                <TierRow
                  label="Base fare"
                  total={formatRideMinor(
                    receipt?.baseMinor,
                    receipt?.currency ?? selectedRide.currency,
                    receipt?.minorUnitExponent,
                  )}
                  variant="static"
                  density="compact"
                />
                <TierRow
                  label="Distance"
                  total={formatRideMinor(
                    receipt?.distanceMinor,
                    receipt?.currency ?? selectedRide.currency,
                    receipt?.minorUnitExponent,
                  )}
                  variant="static"
                  density="compact"
                />
                <TierRow
                  label="Time"
                  total={formatRideMinor(
                    receipt?.timeMinor,
                    receipt?.currency ?? selectedRide.currency,
                    receipt?.minorUnitExponent,
                  )}
                  variant="static"
                  density="compact"
                />
              </View>
            )}
          </Sheet>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}
