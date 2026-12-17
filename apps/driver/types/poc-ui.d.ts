declare module '@poc/ui' {
  import type { ReactNode } from 'react';
  import type { TextStyle } from 'react-native';

  export type TokenMode = 'rider' | 'driver';
  export type Density = 'compact' | 'default' | 'comfortable';

  export interface UiTheme {
    mode: TokenMode;
    appearance: 'light' | 'dark';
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
    radius: { sm: number; md: number; lg: number };
    border: { width: number; style: string };
    shadow: { surface: string };
    size: { touchMin: number; routeWidth: number };
    duration: { fast: string; normal: string };
    easing: string;
  }

  export interface TokenProviderProps {
    mode?: TokenMode;
    appearance?: 'light' | 'dark';
    children: ReactNode;
  }
  export function TokenProvider(props: TokenProviderProps): JSX.Element;
  export function useTheme(override?: TokenMode): UiTheme;
  export function themeFor(mode: TokenMode): UiTheme;
  export function numericText(theme: UiTheme): TextStyle;
  export function microLabelText(theme: UiTheme): TextStyle;

  export type AppearancePreference = 'system' | 'light' | 'dark';
  export interface AppearanceControlProps {
    value: AppearancePreference;
    onChange: (value: AppearancePreference) => void;
    testID?: string;
    choiceTestIDPrefix?: string;
  }
  export function AppearanceControl(props: AppearanceControlProps): JSX.Element;

  export type ButtonVariant = 'primary' | 'secondary' | 'quiet';
  export interface ButtonProps {
    label: string;
    onPress?: () => void;
    variant?: ButtonVariant;
    density?: Density;
    mode?: TokenMode;
    disabled?: boolean;
    accessibilityLabel?: string;
    testID?: string;
  }
  export function Button(props: ButtonProps): JSX.Element;

  export type TextFieldVariant = 'default' | 'error';
  export interface TextFieldProps {
    label: string;
    value: string;
    onChangeText?: (value: string) => void;
    placeholder?: string;
    helperText?: string;
    variant?: TextFieldVariant;
    density?: Density;
    mode?: TokenMode;
    testID?: string;
  }
  export function TextField(props: TextFieldProps): JSX.Element;

  export type SheetVariant = 'raised' | 'flat';
  export interface SheetProps {
    title?: string;
    eyebrow?: string;
    children: ReactNode;
    variant?: SheetVariant;
    density?: Density;
    mode?: TokenMode;
  }
  export function Sheet(props: SheetProps): JSX.Element;

  export type TierRowVariant = 'selectable' | 'static';
  export interface TierRowProps {
    label: string;
    total: string;
    detail?: string;
    badge?: string;
    selected?: boolean;
    etaLabel?: string;
    onPress?: () => void;
    variant?: TierRowVariant;
    density?: Density;
    mode?: TokenMode;
    testID?: string;
  }
  export function TierRow(props: TierRowProps): JSX.Element;

  export type StatusChipTone = 'neutral' | 'accent' | 'quiet';
  export interface StatusChipProps {
    label: string;
    tone?: StatusChipTone;
    density?: Density;
    mode?: TokenMode;
    testID?: string;
  }
  export function StatusChip(props: StatusChipProps): JSX.Element;

  export type MapOverlayTone = 'ready' | 'estimate' | 'error';
  export interface MapOverlayProps {
    children?: ReactNode;
    caption?: string;
    tone?: MapOverlayTone;
    position?: 'top' | 'bottom';
    floating?: boolean;
    density?: Density;
    mode?: TokenMode;
  }
  export function MapOverlay(props: MapOverlayProps): JSX.Element;

  export interface OfferCardProps {
    pickup: string;
    dropoff: string;
    estimate: string;
    etaLabel?: string;
    secondsRemaining?: number;
    totalSeconds?: number;
    onAccept?: () => void;
    onPass?: () => void;
    variant?: 'full' | 'compact';
    density?: Density;
    mode?: TokenMode;
  }
  export function OfferCard(props: OfferCardProps): JSX.Element;

  export type EmptyStateVariant = 'default' | 'compact';
  export interface EmptyStateProps {
    title: string;
    message: string;
    actionLabel?: string;
    onAction?: () => void;
    variant?: EmptyStateVariant;
    density?: Density;
    mode?: TokenMode;
  }
  export function EmptyState(props: EmptyStateProps): JSX.Element;

  export type ErrorRowVariant = 'inline' | 'banner';
  export interface ErrorRowProps {
    message: string;
    onRetry?: () => void;
    retryLabel?: string;
    variant?: ErrorRowVariant;
    density?: Density;
    mode?: TokenMode;
    testID?: string;
  }
  export function ErrorRow(props: ErrorRowProps): JSX.Element;

  export interface SectionHeaderProps {
    title: string;
    eyebrow?: string;
    trailing?: ReactNode;
    density?: Density;
    mode?: TokenMode;
  }
  export function SectionHeader(props: SectionHeaderProps): JSX.Element;

  export type BackButtonVariant = 'default' | 'quiet';
  export interface BackButtonProps {
    label?: string;
    onPress?: () => void;
    variant?: BackButtonVariant;
    density?: Density;
    mode?: TokenMode;
    testID?: string;
  }
  export function BackButton(props: BackButtonProps): JSX.Element;
}
