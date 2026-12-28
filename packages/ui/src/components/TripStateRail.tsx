import { Text, View } from 'react-native';
import { microLabelText } from '../theme/style';
import { useTheme } from '../theme/TokenProvider';
import type { TokenMode } from '../theme/tokens';
import { SectionHeader } from './SectionHeader';
import {
  tripStateRailCopy,
  tripStateRailIndex,
  tripStateRailLabels,
  type TripStateRailStage,
} from './TripStateRailModel';

export type { TripStateRailStage } from './TripStateRailModel';

export interface TripStateRailProps {
  readonly stage: TripStateRailStage;
  readonly testID?: string;
  readonly mode?: TokenMode;
}


export function TripStateRail({ stage, testID, mode }: TripStateRailProps) {
  const theme = useTheme(mode);
  const copy = tripStateRailCopy(stage);
  const activeIndex = tripStateRailIndex(stage);
  const labels = tripStateRailLabels();

  return (
    <View testID={testID} style={{ gap: theme.space[2] }}>
      <SectionHeader title={copy.primary} eyebrow={copy.eyebrow} density="comfortable" mode={mode} />
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={`${copy.primary}. ${labels[activeIndex]} is current.`}
        style={{ flexDirection: 'row', alignItems: 'flex-start' }}
      >
        {labels.map((label, index) => {
          const active = index === activeIndex;
          const reached = index <= activeIndex;
          return (
            <View key={label} style={{ flex: 1, alignItems: 'center', gap: theme.space[1] }}>
              <View
                style={{
                  width: theme.space[2],
                  height: theme.space[2],
                  borderRadius: theme.radius.lg,
                  borderWidth: theme.border.width,
                  borderColor: reached ? theme.color.action : theme.color.line,
                  backgroundColor: active ? theme.color.action : reached ? theme.color.surface : theme.color.bg,
                }}
              />
              <Text
                style={{
                  color: active ? theme.color.fg : theme.color.muted,
                  textAlign: 'center',
                  ...microLabelText(theme),
                }}
              >
                {label}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}
