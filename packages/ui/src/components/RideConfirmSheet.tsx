import { Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, headingText, metaText, numericText } from '../theme/style';
import { Button } from './Button';
import { ErrorRow } from './ErrorRow';
import { Sheet } from './Sheet';
import {
  canSubmitRideConfirmSheet,
  rideConfirmStopTestID,
  resolveRideConfirmTestIDs,
  type RideConfirmBreakdownRow,
  type RideConfirmSheetProps,
  type RideConfirmStopView,
} from './rideConfirm';

/**
 * Role-agnostic final review sheet built on the shared Sheet surface. Copy,
 * money and selectors are supplied by the caller as props; no role branching
 * or client arithmetic happens here.
 */
export function RideConfirmSheet({
  title,
  eyebrow,
  pickupLabel,
  pickup,
  dropoffLabel,
  dropoff,
  stops,
  stopsLabel = 'Stops',
  stopsEmptyLabel = 'No stops',
  routeSummary,
  routeSummaryLabel = 'Route summary',
  tierHeading = 'Vehicle',
  tierLabel,
  tierCaveat,
  breakdown,
  totalLabel = 'Total',
  total,
  totalNote,
  paymentHeading = 'Payment',
  paymentMethod,
  paymentDetail,
  error,
  stale = false,
  staleMessage = 'Your ride details changed. Refresh to review the latest request.',
  refreshLabel = 'Refresh',
  onRefresh,
  loading = false,
  loadingLabel = 'Loading quote…',
  busy = false,
  submitLabel = 'Request ride',
  busyLabel = 'Requesting…',
  dismissLabel = 'Back',
  onConfirm,
  onDismiss,
  canSubmit = true,
  textScale = 1,
  density = 'comfortable',
  mode,
  testIDPrefix,
  testIDs,
}: RideConfirmSheetProps) {
  const theme = useTheme(mode);
  const resolved = resolveRideConfirmTestIDs(testIDPrefix, testIDs);
  const submitDisabled = !canSubmitRideConfirmSheet({
    busy,
    stale,
    loading,
    canSubmit,
  });
  const rowLabelStyle = {
    color: theme.color.muted,
    ...metaText(theme),
    fontSize: theme.font.meta * textScale,
  };
  const rowValueStyle = {
    color: theme.color.fg,
    ...bodyText(theme),
    fontSize: theme.font.body * textScale,
  };

  return (
    <View testID={resolved.root}>
      <Sheet title={title} eyebrow={eyebrow} density={density} mode={mode}>
        <View style={{ gap: theme.space[2] }}>
          <View testID={resolved.pickup} style={{ gap: theme.space[1] }}>
            <Text style={rowLabelStyle}>{pickupLabel}</Text>
            <Text style={rowValueStyle}>{pickup}</Text>
          </View>

          <View testID={resolved.stops} style={{ gap: theme.space[1] }}>
            <Text style={rowLabelStyle}>{stopsLabel}</Text>
            {stops.length === 0 ? (
              <Text style={rowValueStyle}>{stopsEmptyLabel}</Text>
            ) : (
              stops.map((stop: RideConfirmStopView, index: number) => {
                const accessibilityLabel = stop.detail
                  ? `${stop.label}: ${stop.detail}`
                  : stop.label;
                return (
                  <View
                    key={`${stop.label}-${String(index)}`}
                    testID={rideConfirmStopTestID(resolved, index)}
                    accessibilityLabel={accessibilityLabel}
                    style={{ gap: theme.space[1] }}
                  >
                    <Text style={rowLabelStyle}>{stop.label}</Text>
                    {stop.detail ? <Text style={rowValueStyle}>{stop.detail}</Text> : null}
                  </View>
                );
              })
            )}
          </View>

          <View testID={resolved.dropoff} style={{ gap: theme.space[1] }}>
            <Text style={rowLabelStyle}>{dropoffLabel}</Text>
            <Text style={rowValueStyle}>{dropoff}</Text>
          </View>

          {routeSummary ? (
            <View
              style={{
                gap: theme.space[1],
                paddingTop: theme.space[2],
                borderTopColor: theme.color.line,
                borderTopWidth: theme.border.width,
              }}
            >
              <Text style={rowLabelStyle}>{routeSummaryLabel}</Text>
              <Text style={rowValueStyle}>{routeSummary}</Text>
            </View>
          ) : null}
        </View>

        <View
          testID={resolved.tier}
          style={{
            gap: theme.space[1],
            paddingTop: theme.space[2],
            borderTopColor: theme.color.line,
            borderTopWidth: theme.border.width,
          }}
        >
          <Text
            style={{
              color: theme.color.fg,
              ...headingText(theme),
              fontSize: theme.font.heading * textScale,
            }}
          >
            {tierHeading}
          </Text>
          <Text style={{ ...rowValueStyle, fontWeight: theme.font.strong }}>{tierLabel}</Text>
          <Text style={rowLabelStyle}>{tierCaveat}</Text>
          <View style={{ gap: theme.space[1], paddingTop: theme.space[1] }}>
            {breakdown.map((row: RideConfirmBreakdownRow, index: number) => (
              <View
                key={`${row.label}-${String(index)}`}
                style={{
                  flexDirection: 'row',
                  justifyContent: 'space-between',
                  gap: theme.space[2],
                }}
              >
                <Text style={rowLabelStyle}>{row.label}</Text>
                <Text style={{ ...rowLabelStyle, color: theme.color.fg }}>{row.value}</Text>
              </View>
            ))}
          </View>
        </View>

        <View
          testID={resolved.payment}
          style={{
            gap: theme.space[1],
            paddingTop: theme.space[2],
            borderTopColor: theme.color.line,
            borderTopWidth: theme.border.width,
          }}
        >
          <Text
            style={{
              color: theme.color.fg,
              ...headingText(theme),
              fontSize: theme.font.heading * textScale,
            }}
          >
            {paymentHeading}
          </Text>
          <Text style={rowValueStyle}>{paymentMethod}</Text>
          {paymentDetail ? <Text style={rowLabelStyle}>{paymentDetail}</Text> : null}
        </View>

        <View
          testID={resolved.total}
          style={{
            gap: theme.space[1],
            padding: theme.space[2],
            backgroundColor: theme.color.bg,
            borderRadius: theme.radius.md,
          }}
        >
          <Text style={rowLabelStyle}>{totalLabel}</Text>
          <Text
            style={{
              color: theme.color.fg,
              ...numericText(theme),
              fontSize: theme.font.title * textScale,
            }}
          >
            {total}
          </Text>
          {totalNote ? <Text style={rowLabelStyle}>{totalNote}</Text> : null}
          {loading ? (
            <Text accessibilityLiveRegion="polite" style={rowLabelStyle}>
              {loadingLabel}
            </Text>
          ) : null}
        </View>

        {stale ? (
          <View style={{ gap: theme.space[2] }} accessibilityLiveRegion="polite">
            <Text style={rowValueStyle}>{staleMessage}</Text>
            {onRefresh ? (
              <Button
                label={refreshLabel}
                icon="refresh"
                variant="secondary"
                density={density}
                onPress={onRefresh}
                disabled={busy}
                textScale={textScale}
                mode={mode}
              />
            ) : null}
          </View>
        ) : null}

        {error ? (
          <ErrorRow
            testID={resolved.error}
            message={error}
            variant="banner"
            density={density}
            mode={mode}
          />
        ) : null}

        <Button
          testID={resolved.submit}
          label={busy ? busyLabel : submitLabel}
          icon="check"
          variant="primary"
          onPress={onConfirm}
          disabled={submitDisabled}
          accessibilityState={{ disabled: submitDisabled, busy }}
          density={density}
          textScale={textScale}
          mode={mode}
        />
        <Button
          testID={resolved.dismiss}
          label={dismissLabel}
          variant="secondary"
          onPress={onDismiss}
          disabled={busy}
          density={density}
          textScale={textScale}
          mode={mode}
        />
      </Sheet>
    </View>
  );
}
