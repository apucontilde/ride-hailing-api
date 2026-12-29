import { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import type {
  HandlerApplyPromotionResponse,
  ModelRide,
  ModelRideStop,
} from '@ride-hailing/api-client';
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
import { newIdempotencyKey } from '../../services/idempotency';
import { useTextScale } from '../a11y/textScale';
import {
  buildQuotePromotionEvaluationRequest,
  buildRidePromotionApplyRequest,
  promotionApplyKey,
  promotionBreakdownLabels,
  promotionCode,
  promotionDescription,
  promotionKey,
  promotionMinFareLabel,
  promotionRideContext,
  promotionTitle,
  promotionValueLabel,
  type PromotionApplyMemo,
  type PromotionQuoteContext,
} from './promotions';
import { usePromotionsList } from './usePromotionsList';

export type PromotionsPanelProps =
  | {
      readonly kind: 'ride';
      readonly ride: ModelRide | null;
      readonly onRideSynced?: (
        ride: ModelRide,
        stops?: readonly ModelRideStop[],
      ) => void;
    }
  | {
      readonly kind: 'quote';
      readonly context: PromotionQuoteContext | undefined;
      readonly contextKey: string;
    };

interface EvaluationState {
  readonly key: string;
  readonly response: HandlerApplyPromotionResponse;
}

function resultMoneyLine(
  response: Pick<
    HandlerApplyPromotionResponse,
    'base_fare_cents' | 'discount_cents' | 'final_fare_cents' | 'currency'
  >,
): string | undefined {
  const labels = promotionBreakdownLabels(response);
  const parts: string[] = [];
  if (labels.base !== undefined) parts.push(`Base ${labels.base}`);
  if (labels.discount !== undefined) parts.push(`Discount ${labels.discount}`);
  if (labels.final !== undefined) parts.push(`Final ${labels.final}`);
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/**
 * Rider promotions surface: available-promotion cursor list plus either a
 * ride redemption form (active/matching ride) or a non-mutating quote
 * evaluation (Home). Rendered only behind the global promotions capability;
 * all money/messages come from API responses, and every apply uses one
 * Idempotency-Key per logical request.
 */
export default function PromotionsPanel(props: PromotionsPanelProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const kind = props.kind;
  const ride = kind === 'ride' ? props.ride : null;
  const rideId = ride?.id ?? '';
  const quoteContext = kind === 'quote' ? props.context : undefined;
  const quoteContextKey = kind === 'quote' ? props.contextKey : '';

  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const [applied, setApplied] = useState<HandlerApplyPromotionResponse | undefined>(undefined);
  const [evaluation, setEvaluation] = useState<EvaluationState | undefined>(undefined);

  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const requestRef = useRef(0);
  const memoRef = useRef<PromotionApplyMemo | undefined>(undefined);
  const contextKeyRef = useRef(quoteContextKey);
  contextKeyRef.current = quoteContextKey;

  const rideContext = promotionRideContext(ride);
  const filters = kind === 'ride'
    ? {
        ...(rideContext?.regionId !== undefined ? { regionId: rideContext.regionId } : {}),
        ...(rideContext?.vehicleType !== undefined ? { vehicleType: rideContext.vehicleType } : {}),
      }
    : {
        ...(quoteContext?.regionId !== undefined ? { regionId: quoteContext.regionId } : {}),
        ...(quoteContext?.vehicleType !== undefined ? { vehicleType: quoteContext.vehicleType } : {}),
      };
  const list = usePromotionsList(true, filters);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
      busyRef.current = false;
    };
  }, []);

  // Switching rides (or mode) clears every piece of stale promo/apply state.
  useEffect(() => {
    requestRef.current += 1;
    busyRef.current = false;
    setBusy(false);
    setCode('');
    setActionError(undefined);
    setApplied(undefined);
    setEvaluation(undefined);
    memoRef.current = undefined;
  }, [kind, rideId]);

  // Quote inputs changed: invalidate the evaluation and ignore stale replies.
  useEffect(() => {
    requestRef.current += 1;
    if (busyRef.current) {
      busyRef.current = false;
      setBusy(false);
    }
    setEvaluation(undefined);
    setActionError(undefined);
  }, [kind, quoteContextKey]);

  const syncRideAfter = useCallback(
    async (targetRideId: string, requestId: number): Promise<void> => {
      try {
        const response = await riderApi.getRide(targetRideId);
        if (!mountedRef.current || requestRef.current !== requestId) return;
        if (props.kind !== 'ride' || props.ride?.id !== targetRideId) return;
        if (!response.ride) return;
        props.onRideSynced?.(response.ride, response.stops);
      } catch {
        // The authoritative apply response still owns the displayed message;
        // a later ride refresh/WS update converges the ride snapshot.
      }
    },
    [props],
  );

  const handleChangeCode = useCallback((value: string): void => {
    setCode(value);
    setActionError(undefined);
    setApplied(undefined);
    setEvaluation(undefined);
    memoRef.current = undefined;
  }, []);

  const handleClear = useCallback((): void => {
    if (busyRef.current) return;
    requestRef.current += 1;
    memoRef.current = undefined;
    setCode('');
    setActionError(undefined);
    setApplied(undefined);
    setEvaluation(undefined);
  }, []);

  const handleApply = useCallback(async (): Promise<void> => {
    if (busyRef.current) return;
    const built = props.kind === 'ride'
      ? buildRidePromotionApplyRequest(code, props.ride)
      : buildQuotePromotionEvaluationRequest(code, props.context);
    if (!built.ok) {
      setApplied(undefined);
      setEvaluation(undefined);
      setActionError(built.error);
      return;
    }

    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    busyRef.current = true;
    setBusy(true);
    setActionError(undefined);
    setApplied(undefined);
    setEvaluation(undefined);

    if (props.kind === 'quote') {
      const keyAtRequest = props.contextKey;
      try {
        const response = await riderApi.applyPromotion(built.body);
        if (!mountedRef.current || requestRef.current !== requestId) return;
        if (contextKeyRef.current !== keyAtRequest) return;
        setEvaluation({ key: keyAtRequest, response });
      } catch (cause: unknown) {
        if (!mountedRef.current || requestRef.current !== requestId) return;
        setActionError(apiFailureMessage(cause));
      } finally {
        busyRef.current = false;
        if (mountedRef.current && requestRef.current === requestId) setBusy(false);
      }
      return;
    }

    const targetRideId = typeof built.body.ride_id === 'string' ? built.body.ride_id : '';
    const memo = promotionApplyKey(memoRef.current, built.fingerprint, newIdempotencyKey);
    memoRef.current = memo;
    try {
      const response = await riderApi.applyPromotion(built.body, memo.key);
      if (!mountedRef.current || requestRef.current !== requestId) return;
      if (response.redeemed !== true) {
        setActionError('The server did not confirm the promotion redemption.');
        return;
      }
      setApplied(response);
      await syncRideAfter(targetRideId, requestId);
    } catch (cause: unknown) {
      if (!mountedRef.current || requestRef.current !== requestId) return;
      const failureMessage = apiFailureMessage(cause);
      setActionError(failureMessage);
      // A state/ride conflict means the server ride moved on; re-read it so
      // the active-ride screen converges instead of staying stale.
      const status = typeof cause === 'object' && cause !== null && 'status' in cause
        ? (cause as { status?: unknown }).status
        : undefined;
      if (status === 409 || status === 404) {
        await syncRideAfter(targetRideId, requestId);
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current && requestRef.current === requestId) setBusy(false);
    }
  }, [code, props, syncRideAfter]);

  const rideClosed = props.kind === 'ride' && !(rideContext?.open ?? false);
  const applyDisabled = busy || (props.kind === 'quote' && props.context === undefined) || rideClosed;
  const helperText = props.kind === 'quote'
    ? props.context === undefined
      ? 'Choose a price tier to evaluate a promo code.'
      : 'Evaluates the code for this quote only; it is not reserved or applied to a booking.'
    : rideClosed
      ? 'Promotions can only be applied to an open ride.'
      : undefined;
  const actionErrorRow = actionError ?? list.error ?? list.loadMoreError;
  const actionRetry = actionError !== undefined
    ? () => void handleApply()
    : list.error !== undefined
      ? list.retry
      : list.loadMoreError !== undefined
        ? list.retryLoadMore
        : undefined;
  const activeEvaluation = evaluation !== undefined && evaluation.key === quoteContextKey
    ? evaluation.response
    : undefined;
  const appliedMoney = applied !== undefined ? resultMoneyLine(applied) : undefined;
  const evaluationMoney = activeEvaluation !== undefined ? resultMoneyLine(activeEvaluation) : undefined;

  return (
    <View testID="rider-promo" style={{ gap: theme.space[2] }}>
      <SectionHeader title="Promotions" eyebrow="PROMO CODES" textScale={textScale} />

      <TextField
        label="Promo code"
        testID="rider-promo-input"
        value={code}
        onChangeText={handleChangeCode}
        placeholder="Enter promo code"
        helperText={helperText}
        editable={!busy}
        autoCapitalize="characters"
        autoCorrect={false}
        density="compact"
        textScale={textScale}
      />

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
        <Button
          testID="rider-promo-apply"
          label={busy
            ? props.kind === 'ride' ? 'Applying…' : 'Evaluating…'
            : props.kind === 'ride' ? 'Apply code' : 'Evaluate code'}
          icon="check"
          density="compact"
          onPress={() => void handleApply()}
          disabled={applyDisabled}
          accessibilityState={{ busy }}
          textScale={textScale}
        />
        <Button
          testID="rider-promo-clear"
          label="Clear"
          icon="x"
          variant="secondary"
          density="compact"
          onPress={handleClear}
          disabled={busy}
          textScale={textScale}
        />
      </View>

      {applied !== undefined ? (
        <View
          testID="rider-promo-applied"
          accessibilityLiveRegion="polite"
          style={{
            gap: theme.space[1],
            padding: theme.space[2],
            backgroundColor: theme.color.surface,
            borderColor: theme.color.line,
            borderWidth: theme.border.width,
            borderRadius: theme.radius.md,
          }}
        >
          <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
            {applied.message}
          </Text>
          {appliedMoney !== undefined ? (
            <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
              {appliedMoney}
            </Text>
          ) : null}
        </View>
      ) : null}

      {activeEvaluation !== undefined ? (
        <View
          testID="rider-promo-evaluation"
          accessibilityLiveRegion="polite"
          style={{
            gap: theme.space[1],
            padding: theme.space[2],
            backgroundColor: theme.color.surface,
            borderColor: theme.color.line,
            borderWidth: theme.border.width,
            borderRadius: theme.radius.md,
          }}
        >
          <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
            Quote evaluation · not reserved or applied
          </Text>
          <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
            {activeEvaluation.message}
          </Text>
          {evaluationMoney !== undefined ? (
            <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
              {evaluationMoney}
            </Text>
          ) : null}
        </View>
      ) : null}

      {actionErrorRow !== undefined ? (
        <ErrorRow
          testID="rider-promo-error"
          message={actionErrorRow}
          {...(actionRetry !== undefined ? { onRetry: actionRetry } : {})}
          variant="inline"
          density="compact"
        />
      ) : null}

      <View testID="rider-promo-list" style={{ gap: theme.space[2] }}>
        {list.loading ? (
          <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
            Loading promotions…
          </Text>
        ) : null}
        {!list.loading && list.promotions.length === 0 && list.error === undefined ? (
          <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
            No promotions available.
          </Text>
        ) : null}
        {list.promotions.map((promotion, index) => {
          const valueLabel = promotionValueLabel(promotion);
          const minFare = promotionMinFareLabel(promotion);
          const promoCode = promotionCode(promotion);
          const description = promotionDescription(promotion);
          return (
            <View
              key={promotionKey(promotion, index)}
              style={{
                gap: theme.space[1],
                padding: theme.space[2],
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
                <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                  {promotionTitle(promotion)}
                </Text>
                {valueLabel !== undefined ? (
                  <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                    {valueLabel}
                  </Text>
                ) : null}
              </View>
              {promoCode !== undefined ? (
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  {promoCode}
                </Text>
              ) : null}
              {description !== undefined ? (
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  {description}
                </Text>
              ) : null}
              {minFare !== undefined ? (
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  {`Min fare ${minFare}`}
                </Text>
              ) : null}
            </View>
          );
        })}
        {list.loadingMore ? (
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}
          >
            Loading more promotions…
          </Text>
        ) : null}
        {!list.loading && !list.loadingMore && list.hasMore && list.nextCursor !== undefined ? (
          <Button
            testID="rider-promo-load-more"
            label="Load more"
            variant="secondary"
            density="compact"
            accessibilityHint="Loads more available promotions"
            accessibilityState={{ busy: list.loadingMore }}
            onPress={list.loadMore}
            textScale={textScale}
          />
        ) : null}
      </View>
    </View>
  );
}
