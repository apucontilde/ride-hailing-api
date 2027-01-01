import type { ReactNode } from 'react';
import { Text, View, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { numericText } from '../theme/style';
import type { Density, TokenMode } from '../theme/types';
import { Icon } from '../icons/Icon';
import { Button } from './Button';
import { SectionHeader } from './SectionHeader';
import { StatusChip } from './StatusChip';
import {
  countdownStateFrom,
  offerCountdownCopy,
  type OfferCountdownState,
} from './OfferCountdown';

export type OfferCardVariant = 'full' | 'compact';
export type { OfferCountdownState } from './OfferCountdown';

export interface OfferCardProps {
  /** Snapshot value props; each absent value collapses its row. */
  pickupArea?: string;
  pickupDistance?: string;
  pickupEta?: string;
  dropoffArea?: string;
  tripDistance?: string;
  tripEta?: string;
  stopsLabel?: string;
  payoutLabel?: string;
  /** Already formatted from server integer minor units + currency/exponent. */
  payout?: string;
  /** Show a short loading skeleton while the offer snapshot initialises. */
  loading?: boolean;
  secondsRemaining?: number;
  totalSeconds?: number;
  countdownLabel?: string;
  countdownState?: OfferCountdownState;
  onAccept?: () => void;
  onPass?: () => void;
  acceptLabel?: string;
  passLabel?: string;
  dismissLabel?: string;
  onDismiss?: () => void;
  disabled?: boolean;
  honestyContent?: ReactNode;
  variant?: OfferCardVariant;
  density?: Density;
  mode?: TokenMode;
  title?: string;
  eyebrow?: string;
  testID?: string;
  countdownTestID?: string;
  expiryTestID?: string;
  pickupAreaTestID?: string;
  pickupDistanceTestID?: string;
  pickupEtaTestID?: string;
  dropoffAreaTestID?: string;
  tripDistanceTestID?: string;
  tripEtaTestID?: string;
  stopsTestID?: string;
  payoutTestID?: string;
  passTestID?: string;
  acceptTestID?: string;
  dismissTestID?: string;
}

export function OfferCard({
  pickupArea,
  pickupDistance,
  pickupEta,
  dropoffArea,
  tripDistance,
  tripEta,
  stopsLabel,
  payoutLabel = 'Estimated earnings',
  payout,
  loading = false,
  secondsRemaining,
  totalSeconds,
  countdownLabel,
  countdownState,
  onAccept,
  onPass,
  acceptLabel = 'Accept',
  passLabel = 'Pass',
  dismissLabel = 'Dismiss',
  onDismiss,
  disabled = false,
  honestyContent,
  variant = 'full',
  density = 'comfortable',
  mode,
  title = 'New Ride Offer',
  eyebrow = 'OFFER',
  testID,
  countdownTestID,
  expiryTestID,
  pickupAreaTestID,
  pickupDistanceTestID,
  pickupEtaTestID,
  dropoffAreaTestID,
  tripDistanceTestID,
  tripEtaTestID,
  stopsTestID,
  payoutTestID,
  passTestID,
  acceptTestID,
  dismissTestID,
}: OfferCardProps) {
  const t = useTheme(mode);
  const total = totalSeconds && totalSeconds > 0 ? totalSeconds : 0;
  const remaining = secondsRemaining ?? total;
  const ratio = total > 0 ? Math.max(0, Math.min(1, remaining / total)) : 0;
  const derivedState = countdownStateFrom(remaining, total);
  const state = countdownState ?? derivedState;
  const countdown = state === undefined ? undefined : offerCountdownCopy(state, countdownLabel);
  const showPickup = Boolean(pickupArea || pickupDistance || pickupEta);
  const showDropoff = Boolean(dropoffArea || tripDistance || tripEta || stopsLabel);
  const countdownStyle = {
    width: `${ratio * 100}%`,
    transitionProperty: 'width',
    transitionDuration: t.duration.fast,
    transitionTimingFunction: 'linear',
  } as unknown as ViewStyle;
  const metaStyle = {
    color: t.color.muted,
    fontSize: t.font.meta,
    ...numericText(t),
  };
  const actionsDisabled = disabled || loading;

  return (
    <View
      testID={testID}
      style={{
        backgroundColor: t.color.surface,
        borderColor: t.color.line,
        borderWidth: t.border.width,
        borderRadius: t.radius.lg,
        padding: density === 'compact' ? t.space[3] : t.space[4],
        gap: t.space[3],
        ...(mode === 'driver' ? { boxShadow: t.shadow.surface } : {}),
      }}
    >
      <SectionHeader title={title} eyebrow={eyebrow} density={density} mode={mode} />

      {loading ? (
        <View
          accessibilityLabel="Loading offer details"
          accessibilityLiveRegion="polite"
          style={{ gap: t.space[3] }}
        >
          <View
            style={{
              height: t.space[1],
              width: '38%',
              backgroundColor: t.color.line,
              borderRadius: t.radius.sm,
            }}
          />
          {[0, 1].map((row) => (
            <View key={row} style={{ gap: t.space[1] }}>
              <View
                style={{
                  height: t.font.base,
                  width: row === 0 ? '58%' : '46%',
                  backgroundColor: t.color.line,
                  borderRadius: t.radius.sm,
                }}
              />
              <View
                style={{
                  height: t.font.meta,
                  width: row === 0 ? '36%' : '52%',
                  backgroundColor: t.color.line,
                  borderRadius: t.radius.sm,
                }}
              />
            </View>
          ))}
          <View
            style={{
              height: t.font.base,
              width: '40%',
              backgroundColor: t.color.line,
              borderRadius: t.radius.sm,
            }}
          />
        </View>
      ) : (
        <>
          {state !== undefined && countdown !== undefined ? (
            <View testID={expiryTestID} style={{ gap: t.space[2] }}>
              <View
                testID={countdownTestID}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: t.space[2],
                }}
              >
                <Text
                  accessibilityLabel={countdown.liveLabel}
                  accessibilityLiveRegion="polite"
                  style={{
                    color: t.color.muted,
                    fontSize: t.font.micro,
                    ...numericText(t),
                  }}
                >
                  {countdown.stateLabel}
                </Text>
                <Text
                  accessibilityLabel={`${countdown.liveLabel} ${countdown.countdownText}`}
                  style={{
                    color: state === '0' ? t.color.muted : t.color.fg,
                    fontSize: t.font.base * 2,
                    ...numericText(t),
                  }}
                >
                  {countdown.countdownText}
                </Text>
              </View>
              {total > 0 ? (
                <View style={{ height: t.space[1], backgroundColor: t.color.line, borderRadius: t.radius.sm }}>
                  <View
                    style={[
                      {
                        height: t.space[1],
                        backgroundColor: state === '0' ? t.color.muted : t.color.action,
                        borderRadius: t.radius.sm,
                      },
                      countdownStyle,
                    ]}
                  />
                </View>
              ) : null}
            </View>
          ) : null}

          {showPickup ? (
            <View style={{ gap: t.space[1] }}>
              {pickupArea ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space[2] }}>
                  <Icon name="circle-dot" size={t.font.heading} color={t.color.action} />
                  <Text
                    testID={pickupAreaTestID}
                    style={{ color: t.color.fg, fontSize: t.font.base, flex: 1, ...numericText(t) }}
                  >
                    {pickupArea}
                  </Text>
                </View>
              ) : null}
              {pickupDistance || pickupEta ? (
                <View
                  style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: t.space[2],
                    paddingLeft: pickupArea ? t.font.heading + t.space[2] : 0,
                  }}
                >
                  {pickupDistance ? (
                    <Text testID={pickupDistanceTestID} style={metaStyle}>{pickupDistance}</Text>
                  ) : null}
                  {pickupEta ? (
                    <Text testID={pickupEtaTestID} style={metaStyle}>{`Pickup ETA ${pickupEta}`}</Text>
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}

          {variant === 'compact' ? null : showDropoff ? (
            <View style={{ gap: t.space[1] }}>
              {dropoffArea ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space[2] }}>
                  <Icon name="map-pin" size={t.font.heading} color={t.color.muted} />
                  <Text
                    testID={dropoffAreaTestID}
                    style={{ color: t.color.fg, fontSize: t.font.base, flex: 1, ...numericText(t) }}
                  >
                    {dropoffArea}
                  </Text>
                </View>
              ) : null}
              {tripDistance || tripEta || stopsLabel ? (
                <View
                  style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: t.space[2],
                    paddingLeft: dropoffArea ? t.font.heading + t.space[2] : 0,
                  }}
                >
                  {tripDistance ? (
                    <Text testID={tripDistanceTestID} style={metaStyle}>{`Trip ${tripDistance}`}</Text>
                  ) : null}
                  {tripEta ? (
                    <Text testID={tripEtaTestID} style={metaStyle}>{`Trip ETA ${tripEta}`}</Text>
                  ) : null}
                  {stopsLabel ? (
                    <StatusChip
                      label={stopsLabel}
                      tone="quiet"
                      density="compact"
                      mode={mode}
                      testID={stopsTestID}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}

          {payout ? (
            <View
              testID={payoutTestID}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: t.space[3],
              }}
            >
              <Text style={{ color: t.color.muted, fontSize: t.font.base, ...numericText(t) }}>
                {payoutLabel}
              </Text>
              <Text
                style={{
                  color: t.color.fg,
                  fontSize: t.font.base * 1.5,
                  fontWeight: t.font.strong,
                  ...numericText(t),
                }}
              >
                {payout}
              </Text>
            </View>
          ) : null}
        </>
      )}

      {honestyContent}

      {state === '0' ? (
        <Button
          label={dismissLabel}
          icon="x"
          onPress={onDismiss}
          variant="secondary"
          density={density}
          mode={mode}
          testID={dismissTestID}
        />
      ) : (
        <View style={{ flexDirection: 'row', gap: t.space[2] }}>
          <View style={{ flex: 1 }}>
            <Button
              label={passLabel}
              icon="x"
              onPress={onPass}
              variant="secondary"
              fullWidth
              density={density}
              mode={mode}
              disabled={actionsDisabled}
              testID={passTestID}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Button
              label={acceptLabel}
              icon="check"
              onPress={onAccept}
              variant="primary"
              fullWidth
              density={density}
              mode={mode}
              disabled={actionsDisabled}
              testID={acceptTestID}
            />
          </View>
        </View>
      )}
    </View>
  );
}
