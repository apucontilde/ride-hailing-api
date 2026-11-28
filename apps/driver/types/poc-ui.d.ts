declare module '@poc/ui' {
  import type { ReactNode } from 'react';

  export type TokenMode = 'rider' | 'driver';
  export interface UiTheme {
    mode: TokenMode;
    color: {
      bg: string;
      surface: string;
      fg: string;
      muted: string;
      action: string;
      actionInk: string;
      line: string;
      mapBg: string;
      mapGrid: string;
      route: string;
    };
    font: {
      base: number;
      micro: number;
      strong: number;
      trackingNumeric: string;
      trackingMicro: string;
    };
    space: { 1: number; 2: number; 3: number; 4: number; 5: number };
    size: { touchMin: number; routeWidth: number };
  }

  export function TokenProvider(props: { mode?: TokenMode; children: ReactNode }): JSX.Element;
  export function useTheme(override?: TokenMode): UiTheme;
}
