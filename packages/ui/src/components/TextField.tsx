import { Text, TextInput, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { Density, TokenMode } from '../theme/types';
import { Icon, type IconName } from '../icons/Icon';

export type TextFieldVariant = 'default' | 'error';

export interface TextFieldProps {
  label: string;
  value: string;
  onChangeText?: (value: string) => void;
  placeholder?: string;
  helperText?: string;
  icon?: IconName;
  secureTextEntry?: boolean;
  editable?: boolean;
  keyboardType?: 'default' | 'email-address' | 'numeric' | 'phone-pad';
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  autoCorrect?: boolean;
  multiline?: boolean;
  maxLength?: number;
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
  icon,
  secureTextEntry = false,
  editable = true,
  keyboardType = 'default',
  autoCapitalize = 'sentences',
  autoCorrect = true,
  multiline = false,
  maxLength,
  textScale = 1,
  variant = 'default',
  density = 'default',
  mode,
  testID,
}: TextFieldProps) {
  const t = useTheme(mode);
  const padding = density === 'compact' ? t.space[2] : t.space[3];

  return (
    <View style={{ gap: t.space[1], width: '100%', minWidth: 0 }}>
      <Text style={{ color: t.color.fg, fontSize: t.font.base * textScale }}>{label}</Text>
      <View
        style={{
          minHeight: t.size.touchMin,
          minWidth: 0,
          maxWidth: '100%',
          flexDirection: 'row',
          alignItems: 'center',
          gap: t.space[2],
          paddingHorizontal: padding,
          backgroundColor: t.color.surface,
          borderColor: variant === 'error' ? t.color.fg : t.color.line,
          borderWidth: t.border.width,
          borderRadius: t.radius.md,
        }}
      >
        {icon ? (
          <Icon name={icon} size={Math.round(t.font.heading * textScale)} color={t.color.muted} />
        ) : null}
        <TextInput
          testID={testID}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={t.color.muted}
          accessibilityLabel={label}
          editable={editable}
          secureTextEntry={secureTextEntry}
          keyboardType={keyboardType}
          autoCapitalize={autoCapitalize}
          autoCorrect={autoCorrect}
          multiline={multiline}
          maxLength={maxLength}
          textAlignVertical={multiline ? 'top' : 'center'}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: t.size.touchMin,
            paddingVertical: t.space[2],
            color: t.color.fg,
            fontSize: t.font.base * textScale,
          }}
        />
      </View>
      {helperText ? (
        <Text style={{ color: variant === 'error' ? t.color.fg : t.color.muted, fontSize: t.font.base * textScale }}>
          {helperText}
        </Text>
      ) : null}
    </View>
  );
}
