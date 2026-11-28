// In Expo, `react-native` is the native renderer. In Storybook/Vite it is
// aliased to `react-native-web`, which ships no type declarations. This file
// describes only the primitives the shared library uses, so the same source
// type-checks for both renderers without pulling in the native SDK.
declare module 'react-native' {
  type Style = Record<string, unknown>;

  export type ViewStyle = Style;
  export type TextStyle = Style;

  interface CommonProps {
    style?: Style | readonly Style[];
    children?: import('react').ReactNode;
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: string;
    accessibilityHint?: string;
    [key: string]: unknown;
  }

  export const View: import('react').ComponentType<CommonProps & { dataSet?: Record<string, string> }>;
  export const Text: import('react').ComponentType<CommonProps>;
  export const Pressable: import('react').ComponentType<
    CommonProps & {
      onPress?: () => void;
      disabled?: boolean;
      hitSlop?: number;
      style?: Style | ((state: { pressed: boolean }) => Style) | readonly Style[];
    }
  >;
  export const TextInput: import('react').ComponentType<
    CommonProps & {
      value?: string;
      defaultValue?: string;
      placeholder?: string;
      placeholderTextColor?: string;
      onChangeText?: (text: string) => void;
      secureTextEntry?: boolean;
      keyboardType?: string;
      autoCapitalize?: string;
      autoCorrect?: boolean;
      editable?: boolean;
      multiline?: boolean;
      onFocus?: () => void;
      onBlur?: () => void;
      returnKeyType?: string;
      onSubmitEditing?: () => void;
    }
  >;
}
