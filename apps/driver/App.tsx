import { StatusBar } from 'expo-status-bar';
import { Text, View, type TextStyle } from 'react-native';
import { TokenProvider, useTheme } from '@poc/ui';

function DriverShell() {
  const theme = useTheme();

  return (
    <View
      testID="driver-app-root"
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
        Driver shell
      </Text>
      <StatusBar style="light" />
    </View>
  );
}

export default function App() {
  return (
    <TokenProvider mode="driver">
      <DriverShell />
    </TokenProvider>
  );
}
