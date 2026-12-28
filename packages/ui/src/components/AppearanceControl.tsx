import { Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { AppearancePreference } from '../theme/types';
import type { IconName } from '../icons/Icon';
import { IconButton } from './IconButton';

export interface AppearanceControlProps {
  readonly value: AppearancePreference;
  readonly onChange: (value: AppearancePreference) => void;
  readonly testID?: string;
  readonly choiceTestIDPrefix?: string;
}

const choices: readonly {
  readonly value: AppearancePreference;
  readonly label: string;
  readonly icon: IconName;
}[] = [
  { value: 'system', label: 'System', icon: 'monitor' },
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
];

export function AppearanceControl({
  value,
  onChange,
  testID,
  choiceTestIDPrefix,
}: AppearanceControlProps) {
  const theme = useTheme();
  const rootTestID = testID ?? `${theme.mode}-appearance-settings`;
  const choicePrefix = choiceTestIDPrefix ?? `${theme.mode}-appearance`;
  return (
    <View testID={rootTestID} style={{ gap: theme.space[2] }}>
      <Text style={{ color: theme.color.fg, fontSize: theme.font.base }}>Appearance</Text>
      <View testID={choicePrefix} style={{ flexDirection: 'row', gap: theme.space[2] }}>
        {choices.map((choice) => {
          const selected = choice.value === value;
          return (
            <View key={choice.value} style={{ flex: 1 }}>
              <IconButton
                name={choice.icon}
                accessibilityLabel={choice.label}
                selected={selected}
                density="compact"
                testID={`${choicePrefix}-${choice.value}`}
                onPress={() => onChange(choice.value)}
              />
            </View>
          );
        })}
      </View>
    </View>
  );
}
