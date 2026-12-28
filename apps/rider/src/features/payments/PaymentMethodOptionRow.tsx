import { Pressable, Text, View } from 'react-native';
import { Icon, bodyText, metaText, useTheme } from '@poc/ui';

export interface PaymentMethodOptionRowProps {
  readonly label: string;
  readonly detail?: string | undefined;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
  readonly testID?: string;
}

/** Token-only selectable payment row shared by request and trip surfaces. */
export function PaymentMethodOptionRow({
  label,
  detail,
  selected = false,
  disabled = false,
  onPress,
  testID,
}: PaymentMethodOptionRowProps) {
  const theme = useTheme();
  const ink = disabled ? theme.color.muted : selected ? theme.color.action : theme.color.fg;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: theme.size.touchMin,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space[2],
        paddingHorizontal: theme.space[2],
        paddingVertical: theme.space[2],
        backgroundColor: theme.color.surface,
        borderColor: theme.color.line,
        borderWidth: theme.border.width,
        borderRadius: theme.radius.md,
      }}
    >
      <View style={{ flex: 1, gap: theme.space[1] }}>
        <Text style={{ color: ink, ...bodyText(theme) }}>{label}</Text>
        {detail ? (
          <Text style={{ color: theme.color.muted, ...metaText(theme) }}>{detail}</Text>
        ) : null}
      </View>
      {selected ? (
        <View accessibilityLabel="Selected" accessibilityRole="image">
          <Icon name="check" size={theme.font.body} color={theme.color.action} />
        </View>
      ) : null}
    </Pressable>
  );
}
