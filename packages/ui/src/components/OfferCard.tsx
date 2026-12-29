import type { ReactNode } from 'react';
import { Text, View, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { numericText } from '../theme/style';
import type { Density, TokenMode } from '../theme/types';
import { Icon } from '../icons/Icon';
import { Button } from './Button';
import { SectionHeader } from './SectionHeader';
import {
  countdownStateFrom,
  offerCountdownCopy,
  type OfferCountdownState,
} from './OfferCountdown';

export type OfferCardVariant = 'full' | 'compact';
export type { OfferCountdownState } from './OfferCountdown';

export interface OfferCardProps {
  pickup: string;
  dropoff: string;
  /** Already formatted from API major units + currency. */
  estimate: string;
  etaLabel?: string;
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
  passTestID?: string;
  acceptTestID?: string;
  dismissTestID?: string;
  etaTestID?: string;
}

export function OfferCard({
  pickup,
  dropoff,
  estimate,
  etaLabel,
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
  passTestID,
  acceptTestID,
  dismissTestID,
  etaTestID,
}: OfferCardProps) {
  const t = useTheme(mode);
  const total = totalSeconds && totalSeconds > 0 ? totalSeconds : 0;
  const remaining = secondsRemaining ?? total;
  const ratio = total > 0 ? Math.max(0, Math.min(1, remaining / total)) : 0;
  const derivedState = countdownStateFrom(remaining, total);
  const state = countdownState ?? derivedState;
  const { countdownText, stateLabel, liveLabel } = offerCountdownCopy(state, countdownLabel);
  const expiresUnavailable = state === undefined;
  const countdownStyle = {
    width: `${ratio * 100}%`,
    transitionProperty: 'width',
    transitionDuration: t.duration.fast,
    transitionTimingFunction: 'linear',
  } as unknown as ViewStyle;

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

      <View testID={countdownTestID} style={{ gap: t.space[2] }}>
        {expiresUnavailable ? (
          <Text
            accessibilityLabel={liveLabel}
            accessibilityLiveRegion="polite"
            style={{
              color: t.color.muted,
              fontSize: t.font.base,
              ...numericText(t),
            }}
          >
            {countdownText}
          </Text>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.space[2] }}>
            <Text
              accessibilityLabel={liveLabel}
              accessibilityLiveRegion="polite"
              style={{
                color: t.color.muted,
                fontSize: t.font.micro,
                ...numericText(t),
              }}
            >
              {stateLabel}
            </Text>
            <Text
              accessibilityLabel={`${liveLabel} ${countdownText}`}
              style={{
                color: state === '0' ? t.color.muted : t.color.fg,
                fontSize: t.font.base * 2,
                ...numericText(t),
              }}
            >
              {countdownText}
            </Text>
          </View>
        )}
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

      <View style={{ gap: t.space[2] }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space[2] }}>
          <Icon name="circle-dot" size={t.font.heading} color={t.color.action} />
          <Text style={{ color: t.color.fg, fontSize: t.font.base, flex: 1, ...numericText(t) }}>{pickup}</Text>
        </View>
        {variant === 'compact' ? null : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space[2] }}>
            <Icon name="map-pin" size={t.font.heading} color={t.color.muted} />
            <Text style={{ color: t.color.muted, fontSize: t.font.base, flex: 1, ...numericText(t) }}>{dropoff}</Text>
          </View>
        )}
      </View>

      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: t.space[3] }}>
        <View testID={etaTestID} style={{ flexDirection: 'row', alignItems: 'center', gap: t.space[1] }}>
          {etaLabel ? (
            <>
              <Icon name="clock" size={t.font.body} color={t.color.muted} />
              <Text style={{ color: t.color.muted, fontSize: t.font.base, ...numericText(t) }}>{etaLabel}</Text>
            </>
          ) : null}
        </View>
        <Text style={{ color: t.color.fg, fontSize: t.font.base, ...numericText(t) }}>{estimate}</Text>
      </View>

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
              disabled={disabled}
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
              disabled={disabled}
              testID={acceptTestID}
            />
          </View>
        </View>
      )}
    </View>
  );
}
