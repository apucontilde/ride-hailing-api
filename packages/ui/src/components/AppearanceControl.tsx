import { Pressable, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { AppearancePreference } from '../theme/types';

export interface AppearanceControlProps {
  readonly value: AppearancePreference;
  readonly onChange: (value: AppearancePreference) => void;
  readonly testID?: string;
  readonly choiceTestIDPrefix?: string;
}

const choices: readonly { value: AppearancePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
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
            <Pressable
              key={choice.value}
              testID={`${choicePrefix}-${choice.value}`}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => onChange(choice.value)}
              style={{
                flex: 1,
                minHeight: theme.size.touchMin,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: theme.radius.md,
                borderWidth: theme.border.width,
                borderColor: selected ? theme.color.action : theme.color.line,
                backgroundColor: selected ? theme.color.action : theme.color.surface,
                paddingHorizontal: theme.space[2],
              }}
            >
              <Text
                style={{
                  color: selected ? theme.color.actionInk : theme.color.fg,
                  fontSize: theme.font.base,
                  fontWeight: theme.font.strong,
                }}
              >
                {choice.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
