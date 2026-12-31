import type { ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  Pressable,
  SafeAreaView,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import type { UiTheme } from '../theme/tokens';
import { bodyText, metaText } from '../theme/style';
import { Icon, carIconWidthForHeight, type IconName } from '../icons/Icon';
import { BackButton } from './BackButton';
import { LocatorControl, type LocatorControlCopy } from './LocatorControl';
import { MapOverlay } from './MapOverlay';
import { MenuButton } from './SidebarMenu';
import { SectionHeader } from './SectionHeader';
import { StatusChip } from './StatusChip';
import { TopBar } from './TopBar';

/**
 * Story-only composition fixtures for the rider visual/a11y gate. They use
 * only shared tokens and role-agnostic primitives, with rider copy supplied as
 * props so no branch checks an app identity.
 */
export const MAP_FLEX = 58;
export const SHEET_FLEX = 42;

export type StoryRouteState = 'ready' | 'estimate' | 'error';

export interface StoryScreenFrameProps {
  readonly children: ReactNode;
  readonly safeArea?: boolean;
  readonly keyboardOpen?: boolean;
  readonly testID?: string;
  /** Clamp the composed screen to the viewport so inner ScrollViews scroll. */
  readonly constrainHeight?: boolean;
}

export function StoryScreenFrame({
  children,
  safeArea = true,
  keyboardOpen = false,
  testID,
  constrainHeight = false,
}: StoryScreenFrameProps) {
  const t = useTheme();
  const { height } = useWindowDimensions();
  const frameHeight = Math.max(height - t.space[4] * 2, t.size.touchMin * 12);
  const body = (
    <View style={{ flex: 1, backgroundColor: t.color.bg }}>
      <View
        testID={testID}
        style={{
          flex: 1,
          backgroundColor: t.color.bg,
          minHeight: frameHeight,
          ...(constrainHeight ? { height: frameHeight, maxHeight: frameHeight } : {}),
        }}
      >
        {children}
      </View>
      {keyboardOpen ? (
        <View
          accessibilityLabel="Keyboard open"
          accessibilityRole="image"
          style={{
            height: t.space[5] * 5,
            backgroundColor: t.color.surface,
            borderTopColor: t.color.line,
            borderTopWidth: t.border.width,
            padding: t.space[3],
            justifyContent: 'center',
          }}
        >
          <Text style={{ color: t.color.muted, ...metaText(t) }}>
            Keyboard open · primary actions and focused fields stay above the inset.
          </Text>
        </View>
      ) : null}
    </View>
  );

  if (!safeArea) return body;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.color.bg }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        {body}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export interface StoryTopBarProps {
  readonly variant?: 'home' | 'search' | 'section';
  readonly textScale?: number;
}

export function StoryTopBar({ variant = 'home', textScale = 1 }: StoryTopBarProps) {
  return (
    <TopBar
      testID="rider-top-bar"
      title="Rider"
      eyebrow="RIDE HAILING"
      textScale={textScale}
      leading={
        <>
          <MenuButton testID="rider-menu-open" onPress={() => undefined} />
          {variant === 'search' ? (
            <BackButton testID="rider-place-back" label="Back" />
          ) : variant === 'section' ? (
            <BackButton testID="rider-section-back" label="Back" />
          ) : null}
        </>
      }
    />
  );
}

export interface StoryAddressRowProps {
  readonly testID: string;
  readonly innerTestID?: string;
  readonly label: string;
  readonly value: string;
  readonly icon: IconName;
  readonly trailingIcon?: IconName;
  readonly textScale?: number;
}

export function StoryAddressRow({
  testID,
  innerTestID,
  label,
  value,
  icon,
  trailingIcon,
  textScale = 1,
}: StoryAddressRowProps) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      onPress={() => undefined}
      style={{
        minHeight: t.size.touchMin,
        flexDirection: 'row',
        alignItems: 'center',
        gap: t.space[2],
        paddingVertical: t.space[2],
        borderBottomColor: t.color.line,
        borderBottomWidth: t.border.width,
      }}
    >
      <Icon name={icon} size={t.font.heading} color={t.color.action} />
      <View testID={innerTestID} style={{ flex: 1, gap: t.space[1] }}>
        <Text style={{ color: t.color.muted, ...metaText(t) }}>{label}</Text>
        <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
          {value}
        </Text>
      </View>
      {trailingIcon ? (
        <Icon name={trailingIcon} size={t.font.body} color={t.color.muted} />
      ) : null}
    </Pressable>
  );
}

export interface StoryVehicleMarkerProps {
  readonly testID?: string;
  readonly accessibilityLabel?: string;
  readonly color?: string;
}

/**
 * Story mirror of the icon-only accent vehicle marker: height is the vehicle
 * token, width follows the shared 120×84 car artwork aspect.
 */
export function StoryVehicleMarker({
  testID,
  accessibilityLabel = 'Vehicle',
  color,
}: StoryVehicleMarkerProps) {
  const t = useTheme();
  const width = carIconWidthForHeight(t.size.vehicle);
  return (
    <View
      testID={testID}
      accessible
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      style={{
        width,
        height: t.size.vehicle,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Icon
        name="car"
        width={width}
        height={t.size.vehicle}
        color={color ?? t.color.action}
      />
    </View>
  );
}

export interface StoryMapCanvasProps {
  readonly testID?: string;
  readonly locatorTestID?: string;
  readonly routeState: StoryRouteState;
  readonly driver?: boolean;
  readonly rider?: boolean;
  readonly riderTestID?: string;
  readonly etaUnavailable?: boolean;
  readonly showEstimateBanner?: boolean;
  readonly textScale?: number;
  readonly children?: ReactNode;
  readonly locatorCopy?: Partial<LocatorControlCopy>;
}

const DEFAULT_LOCATOR_COPY: LocatorControlCopy = {
  label: 'Center on current location',
  hint: 'Centers the map on your current location.',
  icon: 'map-pin',
  selected: false,
  busy: false,
  unavailable: false,
};

export function StoryMapCanvas({
  testID,
  locatorTestID = 'rider-map-locator',
  routeState,
  driver = false,
  rider = false,
  riderTestID,
  etaUnavailable = false,
  showEstimateBanner = true,
  textScale = 1,
  children,
  locatorCopy,
}: StoryMapCanvasProps) {
  const t = useTheme();
  const copy = { ...DEFAULT_LOCATOR_COPY, ...locatorCopy };
  const hasRoute = routeState !== 'error';
  return (
    <View
      testID={testID}
      style={{
        flex: 1,
        backgroundColor: t.color.mapBg,
        padding: t.space[3],
        gap: t.space[3],
        justifyContent: 'center',
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space[1] }}>
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel="Pickup"
          style={{
            width: t.size.marker,
            height: t.size.marker,
            borderRadius: t.radius.lg,
            borderWidth: t.border.width * 2,
            borderColor: t.color.action,
            backgroundColor: t.color.surface,
          }}
        />
        <View
          style={{
            flex: 1,
            borderTopWidth: hasRoute ? t.size.routeWidth : 0,
            borderTopColor: t.color.route,
            borderStyle: routeState === 'estimate' ? 'dashed' : 'solid',
          }}
        />
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel="Destination"
          style={{
            width: t.space[2],
            height: t.space[2],
            borderRadius: t.radius.sm,
            backgroundColor: t.color.fg,
            borderWidth: t.border.width,
            borderColor: t.color.surface,
          }}
        />
      </View>
      {driver ? (
        <View style={{ alignItems: 'center' }}>
          <StoryVehicleMarker testID="rider-driver-marker" />
        </View>
      ) : null}
      {rider ? (
        <View
          testID={riderTestID}
          accessible
          accessibilityRole="image"
          accessibilityLabel="You"
          style={{
            width: t.size.vehicle,
            height: t.size.vehicle,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon name="person" size={t.size.vehicle} color={t.color.action} />
        </View>
      ) : null}
      {routeState === 'estimate' && showEstimateBanner ? (
        <View testID="rider-route-banner">
          <MapOverlay
            tone="estimate"
            caption="Estimated · not fully road-routed"
            floating={false}
            density="compact"
            textScale={textScale}
          />
        </View>
      ) : null}
      {etaUnavailable ? (
        <View style={{ alignItems: 'flex-start' }}>
          <StatusChip
            testID="rider-eta-unavailable"
            label="ETA unavailable"
            tone="neutral"
            density="compact"
            textScale={textScale}
          />
        </View>
      ) : null}
      {children}
      <View
        pointerEvents="none"
        style={{ alignItems: 'center' }}
      >
        <Text
          style={{
            color: t.color.fg,
            fontSize: t.font.meta,
            backgroundColor: t.color.surface,
            paddingHorizontal: t.space[1],
          }}
        >
          © OpenFreeMap · © OpenMapTiles · © OpenStreetMap contributors
        </Text>
      </View>
      <LocatorControl testID={locatorTestID} copy={copy} onPress={() => undefined} />
    </View>
  );
}

export interface StoryLiveStatusProps {
  readonly title: string;
  readonly eyebrow: string;
  readonly supporting?: string;
  readonly testID?: string;
  readonly textScale?: number;
}

/** Status text lives in one polite live region so only status changes announce. */
export function StoryLiveStatus({
  title,
  eyebrow,
  supporting,
  testID,
  textScale = 1,
}: StoryLiveStatusProps) {
  const t = useTheme();
  return (
    <View testID={testID} accessibilityRole="header" accessibilityLiveRegion="polite">
      <SectionHeader title={title} eyebrow={eyebrow} textScale={textScale} />
      {supporting ? (
        <Text
          style={{
            color: t.color.muted,
            ...bodyText(t),
            fontSize: t.font.body * textScale,
            marginTop: t.space[1],
          }}
        >
          {supporting}
        </Text>
      ) : null}
    </View>
  );
}

export interface StoryLabelProps {
  readonly children: string;
  readonly textScale?: number;
  readonly tone?: 'fg' | 'muted' | 'strong';
}

export function StoryLabel({ children, textScale = 1, tone = 'fg' }: StoryLabelProps) {
  const t = useTheme();
  return (
    <Text
      style={{
        color: tone === 'muted' ? t.color.muted : t.color.fg,
        fontWeight: tone === 'strong' ? t.font.strong : undefined,
        ...bodyText(t),
        fontSize: t.font.body * textScale,
      }}
    >
      {children}
    </Text>
  );
}

export function StoryPanel({
  children,
  gap = 'sm',
}: {
  readonly children: ReactNode;
  readonly gap?: 'sm' | 'md';
}) {
  const t = useTheme();
  return (
    <View style={{ gap: gap === 'md' ? t.space[3] : t.space[2] }}>{children}</View>
  );
}

export type StoryTripStage = 'matching' | 'accepted' | 'arrived' | 'in_progress' | 'completed';

export interface StoryTripStatusCopy {
  readonly primary: string;
  readonly eyebrow: string;
  readonly supporting?: string;
}

export function storyTripStatusCopy(
  stage: StoryTripStage,
  options: { readonly etaLabel?: string; readonly destination?: string } = {},
): StoryTripStatusCopy {
  switch (stage) {
    case 'matching':
      return { primary: 'Finding a driver', eyebrow: 'RIDE REQUESTED' };
    case 'accepted':
      return {
        primary: 'Driver on the way',
        eyebrow: 'DRIVER ASSIGNED',
        ...(options.etaLabel ? { supporting: `ETA ${options.etaLabel}` } : {}),
      };
    case 'arrived':
      return { primary: 'Driver arrived', eyebrow: 'PICKUP', supporting: 'Waiting at pickup' };
    case 'in_progress':
      return {
        primary: 'On the way',
        eyebrow: 'LIVE TRIP',
        supporting: `Destination · ${options.destination ?? 'Destination'}`,
      };
    case 'completed':
      return { primary: 'Ride complete', eyebrow: 'RECEIPT' };
  }
}

/** Token-only surface card used by account/receipt compositions. */
export function StoryCard({
  children,
  testID,
}: {
  readonly children: ReactNode;
  readonly testID?: string;
}) {
  const t = useTheme();
  return (
    <View
      testID={testID}
      style={{
        backgroundColor: t.color.surface,
        borderColor: t.color.line,
        borderWidth: t.border.width,
        borderRadius: t.radius.md,
        padding: t.space[3],
        gap: t.space[2],
      }}
    >
      {children}
    </View>
  );
}

export function storyMoneyText(t: UiTheme): { color: string; fontSize: number } {
  return { color: t.color.fg, fontSize: t.font.title };
}
