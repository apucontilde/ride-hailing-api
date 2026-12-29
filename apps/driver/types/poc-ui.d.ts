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
  export function metaText(theme: UiTheme): TextStyle;
  export function bodyText(theme: UiTheme): TextStyle;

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
    accessibilityHint?: string;
    accessibilityState?: object;
    testID?: string;
    textScale?: number;
  }
  export function Button(props: ButtonProps): JSX.Element;

  export type TextFieldVariant = 'default' | 'error';
  export interface TextFieldProps {
    label: string;
    value: string;
    onChangeText?: (value: string) => void;
    placeholder?: string;
    helperText?: string;
    secureTextEntry?: boolean;
    editable?: boolean;
    keyboardType?: 'default' | 'email-address' | 'numeric' | 'phone-pad';
    autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
    autoCorrect?: boolean;
    textScale?: number;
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
    accessibilityLabel?: string;
    detail?: string;
    badge?: string;
    selected?: boolean;
    etaLabel?: string;
    onPress?: () => void;
    variant?: TierRowVariant;
    density?: Density;
    mode?: TokenMode;
    testID?: string;
    textScale?: number;
  }
  export function TierRow(props: TierRowProps): JSX.Element;

  export type StatusChipTone = 'neutral' | 'accent' | 'quiet';
  export interface StatusChipProps {
    label: string;
    tone?: StatusChipTone;
    density?: Density;
    mode?: TokenMode;
    testID?: string;
    textScale?: number;
  }
  export function StatusChip(props: StatusChipProps): JSX.Element;

  export type TripStateRailStage = 'enroute' | 'arrived' | 'in_progress' | 'completed';
  export interface TripStateRailProps {
    stage: TripStateRailStage;
    testID?: string;
    mode?: TokenMode;
  }
  export function TripStateRail(props: TripStateRailProps): JSX.Element;
  export function tripStateRailCopy(stage: TripStateRailStage): { primary: string; eyebrow: string };
  export function tripStateRailIndex(stage: TripStateRailStage): number;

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
  export function LocatorControl(props: LocatorControlProps): JSX.Element;

  export type OfferCountdownState = '100' | '50' | '0';
  export interface OfferCardProps {
    pickupArea?: string;
    pickupDistance?: string;
    pickupEta?: string;
    dropoffArea?: string;
    tripDistance?: string;
    tripEta?: string;
    stopsLabel?: string;
    payoutLabel?: string;
    payout?: string;
    loading?: boolean;
    secondsRemaining?: number;
    totalSeconds?: number;
    countdownLabel?: string;
    countdownState?: OfferCountdownState;
    onAccept?: () => void;
    onPass?: () => void;
    acceptLabel?: string;
    passLabel?: string;
    dismissLabel?: string;
    onDismiss?: () => void;
    disabled?: boolean;
    honestyContent?: ReactNode;
    variant?: 'full' | 'compact';
    density?: Density;
    mode?: TokenMode;
    title?: string;
    eyebrow?: string;
    testID?: string;
    countdownTestID?: string;
    expiryTestID?: string;
    pickupAreaTestID?: string;
    pickupDistanceTestID?: string;
    pickupEtaTestID?: string;
    dropoffAreaTestID?: string;
    tripDistanceTestID?: string;
    tripEtaTestID?: string;
    stopsTestID?: string;
    payoutTestID?: string;
    passTestID?: string;
    acceptTestID?: string;
    dismissTestID?: string;
  }
  export function OfferCard(props: OfferCardProps): JSX.Element;
  export function countdownStateFrom(secondsRemaining: number | undefined, totalSeconds: number | undefined): OfferCountdownState | undefined;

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
  export function Toast(props: ToastProps): JSX.Element;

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

  export type RatingScore = 1 | 2 | 3 | 4 | 5;
  export const RATING_SCORES: readonly RatingScore[];
  export interface RatingTestIDs {
    root?: string;
    scorePrefix?: string;
    comment?: string;
    submit?: string;
    submitted?: string;
    error?: string;
  }
  export interface RatingSheetProps {
    title: string;
    eyebrow?: string;
    commentLabel?: string;
    commentPlaceholder?: string;
    submitLabel?: string;
    busyLabel?: string;
    submittedLabel?: string;
    scoreAccessibilityLabel?: (score: RatingScore) => string;
    testIDPrefix?: string;
    testIDs?: RatingTestIDs;
    busy?: boolean;
    error?: string;
    submitted?: boolean;
    onSubmit: (score: number, comment?: string) => Promise<boolean | void> | boolean | void;
    density?: Density;
    textScale?: number;
    mode?: TokenMode;
  }
  export function RatingSheet(props: RatingSheetProps): JSX.Element;
  export function resolveRatingTestIDs(
    testIDPrefix: string | undefined,
    testIDs: RatingTestIDs | undefined,
  ): RatingTestIDs;
  export function ratingScoreTestID(
    testIDs: RatingTestIDs,
    score: RatingScore,
  ): string | undefined;

  export interface CancellationOptionView {
    readonly reasonCode: string;
    readonly label: string;
    readonly faultParty: string;
    readonly chargeable: boolean;
    readonly feeCents: number;
    readonly currency: string;
    readonly waiverReason: string;
    readonly freeCancelUntil?: string | null;
    readonly waitThresholdUntil?: string | null;
    readonly policyCode?: string;
  }
  export interface CancellationPreviewView {
    readonly rideId: string;
    readonly status: string;
    readonly actor: string;
    readonly asOf?: string;
    readonly currency?: string;
    readonly cancellable: boolean;
    readonly options: readonly CancellationOptionView[];
  }
  export interface CancellationRequestBody {
    readonly reason_code: string;
    readonly note?: string;
  }
  export interface CancellationTestIDs {
    readonly root?: string;
    readonly loading?: string;
    readonly reasonPrefix?: string;
    readonly note?: string;
    readonly fee?: string;
    readonly confirm?: string;
    readonly dismiss?: string;
    readonly error?: string;
  }
  export interface ResolvedCancellationTestIDs extends CancellationTestIDs {
    readonly root?: string;
    readonly loading?: string;
    readonly reasonPrefix?: string;
    readonly note?: string;
    readonly fee?: string;
    readonly confirm?: string;
    readonly dismiss?: string;
    readonly error?: string;
  }
  export interface CancellationSheetProps {
    readonly title: string;
    readonly eyebrow?: string;
    readonly description?: string;
    readonly loading?: boolean;
    readonly loadingLabel?: string;
    readonly previewError?: string | undefined;
    readonly onRetryPreview?: (() => void) | undefined;
    readonly retryLabel?: string;
    readonly options: readonly CancellationOptionView[];
    readonly selectedReasonCode: string | undefined;
    readonly onSelectReason: (reasonCode: string) => void;
    readonly note: string;
    readonly onNoteChange: (note: string) => void;
    readonly noteLabel?: string;
    readonly notePlaceholder?: string;
    readonly noteMaxLength?: number;
    readonly optionCost: (option: CancellationOptionView) => { readonly primary: string; readonly detail?: string };
    readonly deadlineHint?: (option: CancellationOptionView) => string | undefined;
    readonly submitError?: string | undefined;
    readonly busy?: boolean;
    readonly confirmLabel?: string;
    readonly busyLabel?: string;
    readonly dismissLabel?: string;
    readonly onConfirm: () => void;
    readonly onDismiss: () => void;
    readonly dismissDisabled?: boolean;
    readonly emptyLabel?: string;
    readonly textScale?: number;
    readonly density?: Density;
    readonly mode?: TokenMode;
    readonly testIDPrefix?: string;
    readonly testIDs?: CancellationTestIDs;
  }
  export function CancellationSheet(props: CancellationSheetProps): JSX.Element;
  export function parseCancellationOption(value: unknown): CancellationOptionView | undefined;
  export function parseCancellationPreview(value: unknown): CancellationPreviewView;
  export function cancellationWaiverLabel(waiverReason: string | undefined): string;
  export function cancellationFaultLabel(faultParty: string | undefined): string | undefined;
  export function cancellationDeadlineHint(
    option: Pick<CancellationOptionView, 'freeCancelUntil' | 'waitThresholdUntil'>,
    nowMs: number,
  ): string | undefined;
  export function cancellationRequestBody(reasonCode: string, note?: string): CancellationRequestBody;
  export function normalizeCancellationNote(note: string | undefined): string | undefined;
  export function canConfirmCancellation(input: {
    readonly loading: boolean;
    readonly busy: boolean;
    readonly cancellable: boolean;
    readonly optionCount: number;
    readonly selectedReasonCode: string | undefined;
  }): boolean;
  export function resolveCancellationTestIDs(
    prefix: string | undefined,
    overrides: CancellationTestIDs | undefined,
  ): ResolvedCancellationTestIDs;
  export function cancellationReasonTestID(
    testIDs: ResolvedCancellationTestIDs,
    reasonCode: string,
  ): string | undefined;
}
