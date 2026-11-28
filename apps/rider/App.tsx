import { StatusBar } from 'expo-status-bar';
import { Text, View, type TextStyle } from 'react-native';
import { TokenProvider, useTheme } from '@poc/ui';

function RiderShell() {
  const theme = useTheme();

  return (
    <View
      testID="rider-app-root"
      style={{
        flex: 1,
        backgroundColor: theme.color.bg,
        alignItems: 'center',
        justifyContent: 'center',
        padding: theme.space[4],
      }}
    >
      <Text
        style={{
          color: theme.color.fg,
          fontSize: theme.font.base,
          fontWeight: theme.font.strong as TextStyle['fontWeight'],
        }}
      >
        Rider shell
      </Text>
      <StatusBar style="auto" />
    </View>
  );
}

export default function App() {
  return (
    <TokenProvider mode="rider">
      <RiderShell />
    </TokenProvider>
  );
}
