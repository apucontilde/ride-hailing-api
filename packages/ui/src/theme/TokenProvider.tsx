import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { View } from 'react-native';
import { themeFor, type TokenMode, type UiTheme } from './tokens';

const ThemeContext = createContext<UiTheme>(themeFor('rider'));

export interface TokenProviderProps {
  /** Name of the token set, not of an app. Identity enters only through tokens. */
  mode?: TokenMode;
  appearance?: 'light' | 'dark';
  children: ReactNode;
}

export function TokenProvider({ mode = 'rider', appearance = 'light', children }: TokenProviderProps) {
  const theme = useMemo(() => themeFor(mode, appearance), [mode, appearance]);
  return (
    <ThemeContext.Provider value={theme}>
      <View
        dataSet={{ tokenMode: mode, appearance }}
        style={{ flex: 1, width: '100%', backgroundColor: theme.color.bg, minHeight: '100%' }}
      >
        {children}
      </View>
    </ThemeContext.Provider>
  );
}

/** Components may accept a `mode` prop; otherwise they inherit the provider. */
export function useTheme(override?: TokenMode): UiTheme {
  const inherited = useContext(ThemeContext);
  return override ? themeFor(override) : inherited;
}
