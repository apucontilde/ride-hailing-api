import { Text, TextInput, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { Density, TokenMode } from '../theme/types';

export type TextFieldVariant = 'default' | 'error';

export interface TextFieldProps {
  label: string;
  value: string;
  onChangeText?: (value: string) => void;
  placeholder?: string;
  helperText?: string;
  secureTextEntry?: boolean;
  keyboardType?: 'default' | 'email-address' | 'numeric' | 'phone-pad';
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  autoCorrect?: boolean;
  textScale?: number;
  variant?: TextFieldVariant;
  density?: Density;
  mode?: TokenMode;
  testID?: string;
}

export function TextField({
  label,
  value,
  onChangeText,
  placeholder,
  helperText,
  secureTextEntry = false,
  keyboardType = 'default',
  autoCapitalize = 'sentences',
  autoCorrect = true,
  textScale = 1,
  variant = 'default',
  density = 'default',
  mode,
  testID,
}: TextFieldProps) {
  const t = useTheme(mode);
  const padding = density === 'compact' ? t.space[2] : t.space[3];

  return (
    <View style={{ gap: t.space[1] }}>
      <Text style={{ color: t.color.fg, fontSize: t.font.base * textScale }}>{label}</Text>
      <TextInput
        testID={testID}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={t.color.muted}
        accessibilityLabel={label}
        secureTextEntry={secureTextEntry}
        keyboardType={keyboardType}
        autoCapitalize={autoCapitalize}
        autoCorrect={autoCorrect}
        style={{
          minHeight: t.size.touchMin,
          paddingHorizontal: padding,
          paddingVertical: t.space[2],
          color: t.color.fg,
          fontSize: t.font.base * textScale,
          backgroundColor: t.color.surface,
          borderColor: variant === 'error' ? t.color.fg : t.color.line,
          borderWidth: t.border.width,
          borderRadius: t.radius.md,
        }}
      />
      {helperText ? (
        <Text style={{ color: variant === 'error' ? t.color.fg : t.color.muted, fontSize: t.font.base * textScale }}>
          {helperText}
        </Text>
      ) : null}
    </View>
  );
}
