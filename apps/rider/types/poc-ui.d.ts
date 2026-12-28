declare module '@poc/ui' {
  import type { ReactElement, ReactNode } from 'react';
  import type { TextStyle } from 'react-native';

  export type TokenMode = 'rider' | 'driver';
  export type AppearancePreference = 'system' | 'light' | 'dark';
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
    space: { 1: number; 2: number; 3: number; 4: number; 5: number };
    radius: { sm: number; md: number; lg: number };
    border: { width: number; style: string };
    shadow: { surface: string };
    size: { touchMin: number; routeWidth: number; marker: number; vehicle: number };
    font: {
      display: number;
      title: number;
      heading: number;
      body: number;
      meta: number;
      base: number;
      micro: number;
      strong: number;
      trackingNumeric: string;
      trackingMicro: string;
    };
    duration: { fast: string; normal: string };
    easing: string;
  }

  export function TokenProvider(props: { mode?: TokenMode; appearance?: 'light' | 'dark'; children: ReactNode }): ReactElement;
  export function useTheme(override?: TokenMode): UiTheme;
  export function themeFor(mode: TokenMode): UiTheme;
  export function numericText(theme: UiTheme): TextStyle;
  export function displayText(theme: UiTheme): TextStyle;
  export function titleText(theme: UiTheme): TextStyle;
  export function headingText(theme: UiTheme): TextStyle;
  export function bodyText(theme: UiTheme): TextStyle;
  export function metaText(theme: UiTheme): TextStyle;
  export function microLabelText(theme: UiTheme): TextStyle;

  export interface AppearanceControlProps {
    value: AppearancePreference;
    onChange: (value: AppearancePreference) => void;
  }
  export function AppearanceControl(props: AppearanceControlProps): ReactElement;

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
  export function Button(props: ButtonProps): ReactElement;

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
    variant?: TextFieldVariant;
    density?: Density;
    mode?: TokenMode;
    testID?: string;
  }
  export function TextField(props: TextFieldProps): ReactElement;

  export type SheetVariant = 'raised' | 'flat';
  export interface SheetProps {
    title?: string;
    eyebrow?: string;
    children: ReactNode;
    variant?: SheetVariant;
    density?: Density;
    mode?: TokenMode;
  }
  export function Sheet(props: SheetProps): ReactElement;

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
  export function TierRow(props: TierRowProps): ReactElement;

  export type StatusChipTone = 'neutral' | 'accent' | 'quiet';
  export interface StatusChipProps {
    label: string;
    tone?: StatusChipTone;
    density?: Density;
    mode?: TokenMode;
    testID?: string;
  }
  export function StatusChip(props: StatusChipProps): ReactElement;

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
  export function MapOverlay(props: MapOverlayProps): ReactElement;

  export type LocatorControlIcon = 'map-pin' | 'route' | 'alert-circle' | 'refresh';
  export interface LocatorControlCopy {
    readonly label: string;
    readonly hint: string;
    readonly icon: LocatorControlIcon;
    readonly selected: boolean;
    readonly busy: boolean;
    readonly unavailable: boolean;
  }
  export interface LocatorControlProps {
    readonly testID: string;
    readonly copy: LocatorControlCopy;
    readonly onPress: () => void;
    readonly mode?: TokenMode;
  }
  export function LocatorControl(props: LocatorControlProps): ReactElement;

  export type OfferCardVariant = 'full' | 'compact';
  export interface OfferCardProps {
    pickup: string;
    dropoff: string;
    estimate: string;
    etaLabel?: string;
    secondsRemaining?: number;
    totalSeconds?: number;
    onAccept?: () => void;
    onPass?: () => void;
    acceptLabel?: string;
    passLabel?: string;
    dismissLabel?: string;
    onDismiss?: () => void;
    disabled?: boolean;
    countdownLabel?: string;
    countdownState?: '100' | '50' | '0';
    honestyContent?: ReactNode;
    variant?: OfferCardVariant;
    density?: Density;
    mode?: TokenMode;
    testID?: string;
    countdownTestID?: string;
    passTestID?: string;
    acceptTestID?: string;
    dismissTestID?: string;
    etaTestID?: string;
  }
  export function OfferCard(props: OfferCardProps): ReactElement;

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
  export function EmptyState(props: EmptyStateProps): ReactElement;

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
  export function ErrorRow(props: ErrorRowProps): ReactElement;

  export type ToastTone = 'error' | 'info';
  export interface ToastProps {
    message?: string;
    tone?: ToastTone;
    durationMs?: number;
    onDismiss?: () => void;
    position?: 'top' | 'bottom';
    density?: Density;
    mode?: TokenMode;
    testID?: string;
  }
  export function Toast(props: ToastProps): ReactElement;

  export interface SectionHeaderProps {
    title: string;
    eyebrow?: string;
    trailing?: ReactNode;
    density?: Density;
    mode?: TokenMode;
  }
  export function SectionHeader(props: SectionHeaderProps): ReactElement;

  export type BackButtonVariant = 'bordered' | 'plain';
  export interface BackButtonProps {
    onPress?: () => void;
    label?: string;
    variant?: BackButtonVariant;
    density?: Density;
    mode?: TokenMode;
    testID?: string;
  }
  export function BackButton(props: BackButtonProps): ReactElement;

  export interface PlaceResultRowProps {
    name: string;
    address?: string;
    onPress: () => void;
    testID?: string;
    mode?: TokenMode;
  }
  export function PlaceResultRow(props: PlaceResultRowProps): ReactElement;

  export const RATING_SCORES: readonly [1, 2, 3, 4, 5];
  export const RATING_COPY_DEFAULTS: {
    eyebrow: string;
    commentLabel: string;
    commentPlaceholder: string;
    submitLabel: string;
    busyLabel: string;
    submittedLabel: string;
    scoreAccessibilityLabel: (score: RatingScore) => string;
  };
  export type RatingScore = 1 | 2 | 3 | 4 | 5;
  export interface RatingRequestBody {
    readonly score: number;
    readonly comment?: string;
  }
  export interface RatingSubmitGate {
    tryLock(): boolean;
    release(): void;
    isLocked(): boolean;
  }
  export interface RatingTestIDs {
    root?: string;
    scorePrefix?: string;
    comment?: string;
    submit?: string;
    submitted?: string;
    error?: string;
  }
  export interface ResolvedRatingTestIDs {
    readonly root?: string;
    readonly scorePrefix?: string;
    readonly comment?: string;
    readonly submit?: string;
    readonly submitted?: string;
    readonly error?: string;
  }
  export interface RatingCopyProps {
    readonly title: string;
    readonly eyebrow?: string;
    readonly commentLabel?: string;
    readonly commentPlaceholder?: string;
    readonly submitLabel?: string;
    readonly busyLabel?: string;
    readonly submittedLabel?: string;
    readonly scoreAccessibilityLabel?: (score: RatingScore) => string;
  }
  export interface ResolvedRatingCopy {
    readonly title: string;
    readonly eyebrow: string;
    readonly commentLabel: string;
    readonly commentPlaceholder: string;
    readonly submitLabel: string;
    readonly busyLabel: string;
    readonly submittedLabel: string;
    readonly scoreAccessibilityLabel: (score: RatingScore) => string;
  }
  export interface RatingSheetProps extends RatingCopyProps {
    readonly testIDPrefix?: string;
    readonly testIDs?: RatingTestIDs;
    readonly busy?: boolean;
    readonly error?: string | undefined;
    readonly submitted?: boolean;
    readonly submittedScore?: number | undefined;
    readonly onSubmit: (
      score: number,
      comment?: string,
    ) => Promise<boolean | void> | boolean | void;
    readonly density?: Density;
    readonly textScale?: number;
    readonly mode?: TokenMode;
  }
  export function RatingSheet(props: RatingSheetProps): ReactElement;
  export function isValidRatingScore(score: unknown): score is RatingScore;
  export function normalizeRatingComment(comment: string | undefined): string | undefined;
  export function ratingRequestBody(score: number, comment?: string): RatingRequestBody;
  export function canSubmitRating(
    score: number | undefined,
    busy: boolean,
    submitted: boolean,
  ): boolean;
  export function ratingSubmitSucceeded(result: boolean | void): boolean;
  export function createRatingSubmitGate(): RatingSubmitGate;
  export function resolveRatingTestIDs(
    testIDPrefix: string | undefined,
    testIDs: RatingTestIDs | undefined,
  ): ResolvedRatingTestIDs;
  export function ratingScoreTestID(
    testIDs: ResolvedRatingTestIDs,
    score: RatingScore,
  ): string | undefined;
  export function resolveRatingCopy(copy: RatingCopyProps): ResolvedRatingCopy;
}
