import { Pressable, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, metaText } from '../theme/style';
import type { TokenMode } from '../theme/types';

export interface PlaceResultRowProps {
  name: string;
  address?: string;
  onPress: () => void;
  testID?: string;
  mode?: TokenMode;
}

export function PlaceResultRow({ name, address, onPress, testID, mode }: PlaceResultRowProps) {
  const t = useTheme(mode);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={address ? `${name}, ${address}` : name}
      onPress={onPress}
      style={{
        minHeight: t.size.touchMin,
        flexDirection: 'row',
        alignItems: 'center',
        gap: t.space[3],
        paddingHorizontal: t.space[2],
        paddingVertical: t.space[3],
        borderBottomColor: t.color.line,
        borderBottomWidth: t.border.width,
      }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no"
        style={{
          width: t.size.marker,
          height: t.size.marker,
          borderRadius: t.radius.lg,
          borderWidth: t.border.width,
          borderColor: t.color.line,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <View
          style={{
            width: t.size.marker / 2,
            height: t.size.marker / 2,
            borderRadius: t.radius.sm,
            backgroundColor: t.color.action,
          }}
        />
      </View>
      <View style={{ flex: 1, gap: t.space[1] }}>
        <Text style={{ color: t.color.fg, fontWeight: t.font.strong, ...bodyText(t) }}>{name}</Text>
        {address ? <Text style={{ color: t.color.muted, ...metaText(t) }}>{address}</Text> : null}
      </View>
    </Pressable>
  );
}
