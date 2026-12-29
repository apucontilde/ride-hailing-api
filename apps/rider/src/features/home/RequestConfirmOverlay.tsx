import React, { useEffect } from 'react';
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import { RideConfirmSheet, useTheme } from '@poc/ui';
import { useTextScale } from '../a11y/textScale';
import { canSubmitRequestConfirmation } from './requestConfirmation';
import type { RequestConfirmationSnapshot } from './requestConfirmation';

export interface RequestConfirmOverlayProps {
  readonly snapshot: RequestConfirmationSnapshot;
  readonly stale: boolean;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly onConfirm: () => void;
  readonly onDismiss: () => void;
  readonly onRefresh: () => void;
}

/**
 * Rider composition over the shared RideConfirmSheet primitive: captures the
 * locked review copy/selectors and renders the sheet as an overlay above Home
 * without hiding the underlying map or request draft.
 */
export function RequestConfirmOverlay({
  snapshot,
  stale,
  busy,
  error,
  onConfirm,
  onDismiss,
  onRefresh,
}: RequestConfirmOverlayProps) {
  const theme = useTheme();
  const textScale = useTextScale();

  useEffect(() => {
    const subscription = BackHandler?.addEventListener?.('hardwareBackPress', () => {
      if (!busy) onDismiss();
      return true;
    });
    return () => {
      subscription?.remove?.();
    };
  }, [busy, onDismiss]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onDismiss();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [busy, onDismiss]);

  return (
    <View
      style={{
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: 20,
        justifyContent: 'flex-end',
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close confirmation"
        onPress={() => {
          if (!busy) onDismiss();
        }}
        disabled={busy}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          backgroundColor: theme.color.bg,
          opacity: 0.8,
        }}
      />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ maxHeight: '92%', width: '100%' }}
      >
        <View style={{ padding: theme.space[3], paddingBottom: theme.space[4] }}>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            style={{ flexGrow: 0 }}
            contentContainerStyle={{ paddingBottom: theme.space[2] }}
          >
            <RideConfirmSheet
              title="Review your ride"
              eyebrow="CONFIRM REQUEST"
              pickupLabel="Pickup"
              pickup={snapshot.pickupLabel}
              dropoffLabel="Dropoff"
              dropoff={snapshot.dropoffLabel}
              stops={snapshot.stopRows}
              stopsLabel="Stops"
              stopsEmptyLabel="No stops"
              routeSummary={snapshot.routeSummary}
              routeSummaryLabel="Route summary"
              tierHeading="Vehicle"
              tierLabel={snapshot.tierLabel}
              tierCaveat="Price tier only — dispatch does not guarantee this vehicle class."
              breakdown={snapshot.breakdown}
              totalLabel="Total"
              total={snapshot.totalText}
              totalNote="Quoted total from the server, not a charged final fare."
              paymentHeading="Payment"
              paymentMethod={snapshot.paymentLabel}
              paymentDetail={snapshot.paymentDetail}
              stale={stale}
              staleMessage="Your ride details changed. Refresh to review the latest quote."
              refreshLabel="Refresh"
              onRefresh={onRefresh}
              busy={busy}
              submitLabel="Request ride"
              busyLabel="Requesting…"
              dismissLabel="Back"
              error={error}
              onConfirm={onConfirm}
              onDismiss={() => {
                if (!busy) onDismiss();
              }}
              canSubmit={canSubmitRequestConfirmation({
                snapshot,
                open: true,
                stale,
                busy,
              })}
              textScale={textScale}
              density="comfortable"
              testIDPrefix="rider-request-confirm"
            />
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}
