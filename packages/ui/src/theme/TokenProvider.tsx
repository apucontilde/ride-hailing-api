import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { View } from 'react-native';
import { themeFor, type TokenMode, type UiTheme } from './tokens';

const ThemeContext = createContext<UiTheme>(themeFor('rider'));

export interface TokenProviderProps {
  /** Name of the token set, not of an app. Identity enters only through tokens. */
  mode?: TokenMode;
  children: ReactNode;
}

export function TokenProvider({ mode = 'rider', children }: TokenProviderProps) {
  const theme = useMemo(() => themeFor(mode), [mode]);
  return (
    <ThemeContext.Provider value={theme}>
      <View
        dataSet={{ tokenMode: mode }}
        style={{ backgroundColor: theme.color.bg, minHeight: '100%' }}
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
