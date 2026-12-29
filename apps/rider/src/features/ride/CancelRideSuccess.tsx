import React from 'react';
import { Text, View } from 'react-native';
import { Button, bodyText, headingText, metaText, numericText, useTheme } from '@poc/ui';
import { useTextScale } from '../a11y/textScale';
import type { CancellationResultView } from './cancelFlow';

export interface CancelRideSuccessProps {
  readonly result: CancellationResultView;
  readonly onDismiss: () => void;
}

/** Explicit server-confirmed cancellation result (reason/fee/waiver snapshot). */
export function CancelRideSuccess({ result, onDismiss }: CancelRideSuccessProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const feeLabel = result.free
    ? result.waiverLabel ?? result.feeLabel
    : result.feeLabel;

  return (
    <View
      testID="rider-cancel-success"
      style={{
        gap: theme.space[2],
        padding: theme.space[3],
        backgroundColor: theme.color.surface,
        borderColor: theme.color.line,
        borderWidth: theme.border.width,
        borderRadius: theme.radius.md,
      }}
    >
      <Text
        accessibilityLiveRegion="polite"
        style={{
          color: theme.color.fg,
          ...headingText(theme),
          fontSize: theme.font.heading * textScale,
        }}
      >
        Ride cancelled
      </Text>
      {result.reasonLabel ? (
        <Text
          style={{
            color: theme.color.fg,
            ...bodyText(theme),
            fontSize: theme.font.body * textScale,
          }}
        >
          {result.reasonLabel}
        </Text>
      ) : null}
      {result.cancelledByLabel ? (
        <Text
          style={{
            color: theme.color.muted,
            ...metaText(theme),
            fontSize: theme.font.meta * textScale,
          }}
        >
          {result.cancelledByLabel}
        </Text>
      ) : null}
      <Text
        style={{
          color: theme.color.fg,
          ...numericText(theme),
          fontSize: theme.font.body * textScale,
        }}
      >
        {result.free ? feeLabel : `Cancellation fee ${feeLabel}`}
      </Text>
      {result.note ? (
        <Text
          style={{
            color: theme.color.muted,
            ...bodyText(theme),
            fontSize: theme.font.body * textScale,
          }}
        >
          {result.note}
        </Text>
      ) : null}
      <Button
        testID="rider-cancel-continue"
        label="Continue"
        variant="secondary"
        density="compact"
        onPress={onDismiss}
        textScale={textScale}
      />
    </View>
  );
}
