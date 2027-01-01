import React from 'react';
import { Text, View } from 'react-native';
import { SectionHeader, bodyText, useTheme } from '@poc/ui';
import { useStableLiveStatus, type LiveStatusCopy } from './liveStatus';

export interface LiveStatusHeaderProps {
  readonly copy: LiveStatusCopy;
  readonly testID?: string;
  readonly textScale?: number;
}

/**
 * One polite, header-semantic live region for ride status. Matching, active
 * trip, and completed receipt all use it so status changes announce once while
 * location refreshes keep the region stable.
 */
export function LiveStatusHeader({
  copy,
  testID,
  textScale = 1,
}: LiveStatusHeaderProps) {
  const theme = useTheme();
  const status = useStableLiveStatus(copy);
  return (
    <View testID={testID} accessibilityRole="header" accessibilityLiveRegion="polite">
      <SectionHeader
        title={status.primary}
        {...(status.eyebrow === undefined ? {} : { eyebrow: status.eyebrow })}
        textScale={textScale}
      />
      {status.supporting ? (
        <Text
          style={{
            color: theme.color.muted,
            ...bodyText(theme),
            fontSize: theme.font.body * textScale,
            marginTop: theme.space[1],
          }}
        >
          {status.supporting}
        </Text>
      ) : null}
    </View>
  );
}
