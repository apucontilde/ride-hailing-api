import { Pressable, Text, View } from 'react-native';
import { Icon, bodyText, metaText, useTheme } from '@poc/ui';
import { useTextScale } from '../a11y/textScale';

export interface PaymentMethodOptionRowProps {
  readonly label: string;
  readonly detail?: string | undefined;
  /** Small visible marker (e.g. Default) supplied only from server state. */
  readonly badge?: string | undefined;
  readonly selected?: boolean;
  readonly disabled?: boolean;
  readonly onPress: () => void;
  readonly testID?: string;
}

/** Token-only selectable payment row shared by request and trip surfaces. */
export function PaymentMethodOptionRow({
  label,
  detail,
  badge,
  selected = false,
  disabled = false,
  onPress,
  testID,
}: PaymentMethodOptionRowProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const ink = disabled ? theme.color.muted : selected ? theme.color.action : theme.color.fg;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={badge ? `${label}, ${badge}` : label}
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
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: theme.space[2],
          }}
        >
          <Text style={{ color: ink, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
            {label}
          </Text>
          {badge ? (
            <Text
              style={{
                color: disabled ? theme.color.muted : theme.color.action,
                ...metaText(theme),
                fontSize: theme.font.meta * textScale,
                fontWeight: theme.font.strong,
              }}
            >
              {badge}
            </Text>
          ) : null}
        </View>
        {detail ? (
          <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
            {detail}
          </Text>
        ) : null}
      </View>
      {selected ? (
        <View accessibilityLabel="Selected" accessibilityRole="image">
          <Icon name="check" size={Math.round(theme.font.body * textScale)} color={theme.color.action} />
        </View>
      ) : null}
    </Pressable>
  );
}
