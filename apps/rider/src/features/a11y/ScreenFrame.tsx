import React, { type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  SafeAreaView,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useTheme } from '@poc/ui';

export interface ScreenFrameProps {
  readonly children: ReactNode;
  readonly testID?: string;
  readonly style?: StyleProp<ViewStyle>;
  /** Wrap content in keyboard avoidance for screens with focusable fields. */
  readonly keyboard?: boolean;
}

/**
 * App screen shell: safe-area background plus platform keyboard avoidance.
 * Screens keep their existing root testID and layout styles.
 */
export function ScreenFrame({
  children,
  testID,
  style,
  keyboard = true,
}: ScreenFrameProps) {
  const theme = useTheme();
  const content = (
    <View testID={testID} style={[{ flex: 1, backgroundColor: theme.color.bg }, style]}>
      {children}
    </View>
  );
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.color.bg }}>
      {keyboard ? (
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          {content}
        </KeyboardAvoidingView>
      ) : (
        content
      )}
    </SafeAreaView>
  );
}
