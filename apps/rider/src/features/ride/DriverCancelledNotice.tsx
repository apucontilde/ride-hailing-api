import React from 'react';
import { Text, View } from 'react-native';
import { Button, bodyText, headingText, useTheme } from '@poc/ui';
import { useTextScale } from '../a11y/textScale';
import {
  DRIVER_CANCELLED_ACTOR_LINE,
  DRIVER_CANCELLED_GENERIC_LINE,
  type RiderDriverCancelledNotice,
} from './state';

export interface DriverCancelledNoticeProps {
  readonly notice: RiderDriverCancelledNotice;
  readonly onDismiss: () => void;
}

/**
 * Home inline notice shown when the assigned driver cancels the ride.
 * Actor + server catalog reason label only; never driver note or fee details.
 */
export function DriverCancelledNotice({ notice, onDismiss }: DriverCancelledNoticeProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const reasonLine = notice.reasonLabel ?? DRIVER_CANCELLED_GENERIC_LINE;

  return (
    <View
      testID="rider-driver-cancelled-notice"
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
        testID="rider-driver-cancelled-actor"
        accessibilityLiveRegion="polite"
        style={{
          color: theme.color.fg,
          ...headingText(theme),
          fontSize: theme.font.heading * textScale,
        }}
      >
        {DRIVER_CANCELLED_ACTOR_LINE}
      </Text>
      <Text
        testID="rider-driver-cancelled-reason"
        style={{
          color: theme.color.fg,
          ...bodyText(theme),
          fontSize: theme.font.body * textScale,
        }}
      >
        {reasonLine}
      </Text>
      <Button
        testID="rider-driver-cancelled-continue"
        label="Continue"
        variant="secondary"
        density="compact"
        onPress={onDismiss}
        textScale={textScale}
      />
    </View>
  );
}
