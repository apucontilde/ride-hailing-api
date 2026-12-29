declare module '@poc/ui' {
  import type { ReactElement, ReactNode } from 'react';
  import type { AccessibilityState, TextStyle, ViewStyle } from 'react-native';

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

  export function TokenProvider(props: {
    mode?: TokenMode;
    appearance?: 'light' | 'dark';
    children: ReactNode;
  }): ReactElement;
  export function useTheme(override?: TokenMode): UiTheme;
  export function themeFor(mode: TokenMode): UiTheme;
  export function numericText(theme: UiTheme): TextStyle;
  export function displayText(theme: UiTheme): TextStyle;
  export function titleText(theme: UiTheme): TextStyle;
  export function headingText(theme: UiTheme): TextStyle;
  export function bodyText(theme: UiTheme): TextStyle;
  export function metaText(theme: UiTheme): TextStyle;
  export function microLabelText(theme: UiTheme): TextStyle;

  export type IconName = string;
  export interface IconProps {
    name: IconName;
    size?: number;
    width?: number;
    height?: number;
    color?: string;
    filled?: boolean;
  }
  export function Icon(props: IconProps): ReactElement;

  export interface AppearanceControlProps {
    value: AppearancePreference;
    onChange: (value: AppearancePreference) => void;
    testID?: string;
    choiceTestIDPrefix?: string;
  }
  export function AppearanceControl(props: AppearanceControlProps): ReactElement;

  export interface IconButtonProps {
    name: IconName;
    accessibilityLabel: string;
    onPress?: () => void;
    variant?: 'primary' | 'secondary' | 'quiet';
    density?: Density;
    mode?: TokenMode;
    disabled?: boolean;
    selected?: boolean;
    filled?: boolean;
    size?: number;
    textScale?: number;
    accessibilityHint?: string;
    accessibilityState?: AccessibilityState;
    testID?: string;
    style?: ViewStyle;
  }
  export function IconButton(props: IconButtonProps): ReactElement;

  export type ButtonVariant = 'primary' | 'secondary' | 'quiet';
  export interface ButtonProps {
    label: string;
    onPress?: () => void;
    variant?: ButtonVariant;
    density?: Density;
    mode?: TokenMode;
    disabled?: boolean;
    icon?: IconName;
    iconFilled?: boolean;
    accessibilityLabel?: string;
    accessibilityHint?: string;
    accessibilityState?: AccessibilityState;
    testID?: string;
    textScale?: number;
  }
  export function Button(props: ButtonProps): ReactElement;

  export type TextFieldVariant = 'default' | 'error';
  export interface TextFieldProps {
    label: string;
    value: string;
    onChangeText?: (value: string) => void;
    placeholder?: string;
    helperText?: string;
    icon?: IconName;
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
    accessibilityLabel?: string;
    detail?: string;
    badge?: string;
    selected?: boolean;
    etaLabel?: string;
    onPress?: () => void;
    variant?: TierRowVariant;
    density?: Density;
    mode?: TokenMode;
    textScale?: number;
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
    textScale?: number;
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
    textScale?: number;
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
  export function OfferCard(props: OfferCardProps): ReactElement;

  export type EmptyStateVariant = 'default' | 'compact';
  export interface EmptyStateProps {
    title: string;
    message: string;
    icon?: IconName;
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
    textScale?: number;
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
    textScale?: number;
  }
  export function PlaceResultRow(props: PlaceResultRowProps): ReactElement;

  export interface MenuButtonProps {
    readonly onPress: () => void;
    readonly open?: boolean;
    readonly label?: string;
    readonly testID?: string;
    readonly mode?: TokenMode;
  }
  export function MenuButton(props: MenuButtonProps): ReactElement;

  export interface SidebarMenuItem {
    readonly id: string;
    readonly label: string;
    readonly description?: string;
    readonly icon?: IconName;
    readonly state?: 'available' | 'planned';
    readonly active?: boolean;
    readonly onPress?: () => void;
    readonly testID?: string;
  }

  export interface SidebarMenuProps {
    readonly open: boolean;
    readonly items: readonly SidebarMenuItem[];
    readonly onClose: () => void;
    readonly title?: string;
    readonly eyebrow?: string;
    readonly footer?: ReactNode;
    readonly testID?: string;
    readonly closeTestID?: string;
    readonly mode?: TokenMode;
  }
  export function SidebarMenu(props: SidebarMenuProps): ReactElement;

  export interface TopBarProps {
    readonly leading?: ReactNode;
    readonly title?: string;
    readonly eyebrow?: string;
    readonly trailing?: ReactNode;
    readonly density?: Density;
    readonly mode?: TokenMode;
    readonly testID?: string;
    readonly textScale?: number;
  }
  export function TopBar(props: TopBarProps): ReactElement;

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
  export interface ResolvedCancellationTestIDs {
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
  export function CancellationSheet(props: CancellationSheetProps): ReactElement;
  export function parseCancellationOption(value: unknown): CancellationOptionView | undefined;
  export function parseCancellationPreview(value: unknown): CancellationPreviewView;
  export function cancellationWaiverLabel(waiverReason: string | undefined): string;
  export function cancellationFaultLabel(faultParty: string | undefined): string | undefined;
  export function cancellationDeadlineHint(
    option: Pick<CancellationOptionView, 'freeCancelUntil' | 'waitThresholdUntil'>,
    nowMs: number,
  ): string | undefined;
  export function normalizeCancellationNote(note: string | undefined): string | undefined;
  export function cancellationRequestBody(reasonCode: string, note?: string): CancellationRequestBody;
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

  export interface RideConfirmStopView {
    readonly label: string;
    readonly detail?: string;
  }
  export interface RideConfirmBreakdownRow {
    readonly label: string;
    readonly value: string;
  }
  export interface RideConfirmTestIDs {
    readonly root?: string;
    readonly pickup?: string;
    readonly dropoff?: string;
    readonly stops?: string;
    readonly stopPrefix?: string;
    readonly tier?: string;
    readonly payment?: string;
    readonly total?: string;
    readonly submit?: string;
    readonly dismiss?: string;
    readonly error?: string;
  }
  export interface ResolvedRideConfirmTestIDs {
    readonly root?: string;
    readonly pickup?: string;
    readonly dropoff?: string;
    readonly stops?: string;
    readonly stopPrefix?: string;
    readonly tier?: string;
    readonly payment?: string;
    readonly total?: string;
    readonly submit?: string;
    readonly dismiss?: string;
    readonly error?: string;
  }
  export interface RideConfirmSheetProps {
    readonly title: string;
    readonly eyebrow?: string;
    readonly pickupLabel: string;
    readonly pickup: string;
    readonly dropoffLabel: string;
    readonly dropoff: string;
    readonly stops: readonly RideConfirmStopView[];
    readonly stopsLabel?: string;
    readonly stopsEmptyLabel?: string;
    readonly routeSummary?: string | undefined;
    readonly routeSummaryLabel?: string;
    readonly tierHeading?: string;
    readonly tierLabel: string;
    readonly tierCaveat: string;
    readonly breakdown: readonly RideConfirmBreakdownRow[];
    readonly totalLabel?: string;
    readonly total: string;
    readonly totalNote?: string | undefined;
    readonly paymentHeading?: string;
    readonly paymentMethod: string;
    readonly paymentDetail?: string | undefined;
    readonly error?: string | undefined;
    readonly stale?: boolean;
    readonly staleMessage?: string;
    readonly refreshLabel?: string;
    readonly onRefresh?: (() => void) | undefined;
    readonly loading?: boolean;
    readonly loadingLabel?: string;
    readonly busy?: boolean;
    readonly submitLabel?: string;
    readonly busyLabel?: string;
    readonly dismissLabel?: string;
    readonly onConfirm: () => void;
    readonly onDismiss: () => void;
    readonly canSubmit?: boolean;
    readonly textScale?: number;
    readonly density?: Density;
    readonly mode?: TokenMode;
    readonly testIDPrefix?: string;
    readonly testIDs?: RideConfirmTestIDs;
  }
  export function RideConfirmSheet(props: RideConfirmSheetProps): ReactElement;
  export function resolveRideConfirmTestIDs(
    prefix: string | undefined,
    overrides: RideConfirmTestIDs | undefined,
  ): ResolvedRideConfirmTestIDs;
  export function rideConfirmStopTestID(
    testIDs: ResolvedRideConfirmTestIDs,
    index: number,
  ): string | undefined;
  export function canSubmitRideConfirmSheet(input: {
    readonly busy: boolean;
    readonly stale: boolean;
    readonly loading: boolean;
    readonly canSubmit: boolean;
  }): boolean;
}
