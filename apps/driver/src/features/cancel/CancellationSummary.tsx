import { PixelRatio, Text, View } from 'react-native';
import { Button, Sheet, TierRow, bodyText, useTheme } from '@poc/ui';
import {
  type DriverCancellationSnapshot,
  type DriverCancellationSuccess,
} from '../../core/cancellation';
import {
  RIDER_CANCELLED_NOTICE_TEXT,
  type RiderCancelledNotice,
} from '../../core/riderCancelledNotice';
import { driverCancellationSnapshotCopy } from './cancellationShared';

interface CancellationSummaryProps {
  readonly snapshot: DriverCancellationSnapshot;
  readonly currency?: string;
  readonly exponent?: number;
  readonly testID: string;
  readonly feeTestID?: string;
  readonly title?: string;
}

/**
 * Driver-safe cancellation summary: reason/fee/waiver/fault/note only. Never
 * renders rider payment summary, failure detail, or tip.
 */
export function CancellationSummary({
  snapshot,
  currency,
  exponent,
  testID,
  feeTestID,
  title = 'Cancellation',
}: CancellationSummaryProps) {
  const theme = useTheme();
  const textScale = Math.max(1, PixelRatio.getFontScale());
  const copy = driverCancellationSnapshotCopy(snapshot, { currency, exponent });
  const feeRowTestID = feeTestID ?? `${testID}-fee`;
  const waiverRow = snapshot.waiverReason !== undefined
    && snapshot.feeCents !== undefined
    && snapshot.feeCents > 0
    ? copy.waiver
    : undefined;
  return (
    <Sheet title={title} density="comfortable" variant="flat">
      <View testID={testID} style={{ gap: theme.space[2] }}>
        <TierRow
          label="Reason"
          total={copy.reason}
          variant="static"
          density="compact"
          testID={`${testID}-reason`}
          accessibilityLabel={`Cancellation reason: ${copy.reason}`}
          textScale={textScale}
        />
        <TierRow
          label="Cancellation fee"
          total={copy.fee}
          variant="static"
          density="compact"
          testID={feeRowTestID}
          accessibilityLabel={`Cancellation fee: ${copy.fee}`}
          textScale={textScale}
        />
        {copy.fault ? (
          <TierRow
            label="Fault"
            total={copy.fault}
            variant="static"
            density="compact"
            testID={`${testID}-fault`}
            accessibilityLabel={`Cancellation fault: ${copy.fault}`}
            textScale={textScale}
          />
        ) : null}
        {waiverRow ? (
          <TierRow
            label="Waiver"
            total={waiverRow}
            variant="static"
            density="compact"
            testID={`${testID}-waiver`}
            accessibilityLabel={`Cancellation waiver: ${waiverRow}`}
            textScale={textScale}
          />
        ) : null}
        {copy.note ? (
          <Text
            testID={`${testID}-note`}
            style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.meta * textScale }}
          >
            {copy.note}
          </Text>
        ) : null}
      </View>
    </Sheet>
  );
}

interface DriverRiderCancelledNoticeProps {
  readonly notice: Pick<RiderCancelledNotice, 'reasonLabel'>;
  readonly onContinue: () => void;
}

/**
 * Post-cancellation notice shown when the rider cancels the driver's active
 * ride. Displays actor and server catalog reason label only; never rider notes,
 * payment details or fee/charge data.
 */
export function DriverRiderCancelledNotice({
  notice,
  onContinue,
}: DriverRiderCancelledNoticeProps) {
  const theme = useTheme();
  const textScale = Math.max(1, PixelRatio.getFontScale());
  return (
    <View
      testID="driver-rider-cancelled-notice"
      accessibilityLiveRegion="polite"
      style={{ gap: theme.space[1] }}
    >
      <Sheet title={RIDER_CANCELLED_NOTICE_TEXT} density="comfortable" variant="flat">
        <View style={{ gap: theme.space[2] }}>
          {notice.reasonLabel ? (
            <Text
              testID="driver-rider-cancelled-reason"
              style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}
            >
              {notice.reasonLabel}
            </Text>
          ) : null}
          <Button
            testID="driver-rider-cancelled-continue"
            label="Continue"
            onPress={onContinue}
            variant="secondary"
            density="comfortable"
            textScale={textScale}
          />
        </View>
      </Sheet>
    </View>
  );
}

interface DriverCancellationSuccessNoticeProps {
  readonly success: DriverCancellationSuccess;
  readonly locale?: string;
}

/** Post-cancel success confirmation, sourced only from server values. */
export function DriverCancellationSuccessNotice({
  success,
  locale,
}: DriverCancellationSuccessNoticeProps) {
  const theme = useTheme();
  const textScale = Math.max(1, PixelRatio.getFontScale());
  const snapshot: DriverCancellationSnapshot = {
    reasonCode: success.reasonCode,
    reasonLabel: success.reasonLabel,
    note: success.note,
    feeCents: success.feeCents,
    currency: success.currency,
    waiverReason: success.waiverReason,
    faultParty: success.faultParty,
  };
  const copy = driverCancellationSnapshotCopy(snapshot, { locale });
  return (
    <Sheet title="Ride cancelled" density="comfortable" variant="flat">
      <View
        testID="driver-cancel-success"
        accessibilityLiveRegion="polite"
        style={{ gap: theme.space[1] }}
      >
        <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
          {copy.reason}
        </Text>
        <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.meta * textScale }}>
          {copy.fee}
        </Text>
        {copy.fault ? (
          <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.meta * textScale }}>
            Fault: {copy.fault}
          </Text>
        ) : null}
      </View>
    </Sheet>
  );
}
