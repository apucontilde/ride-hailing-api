import { Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import type { Estimate } from '@ride-hailing/api-client';
import type { RouteRenderState } from '@poc/mapkit';
import {
  bodyText,
  metaText,
  Button,
  ErrorRow,
  MapOverlay,
  AppearanceControl,
  SectionHeader,
  StatusChip,
  TierRow,
  useTheme,
} from '@poc/ui';
import type { AppearancePreference } from '@poc/ui';
import type { ApiPoint } from '../../services/api';
import { formatApiMoney, tierIdFor, tierLabelFor } from '../ride/format';
import { etaLabel, isUnknownEta } from '../ride/state';
import MapView from '../map/MapView';

export interface HomeScreenProps {
  readonly pickup: ApiPoint;
  readonly dropoff: ApiPoint;
  readonly routeState: RouteRenderState;
  readonly estimates: readonly Estimate[];
  readonly currency: string | undefined;
  readonly etaSeconds: number | undefined;
  readonly selectedTier: string | undefined;
  readonly loading: boolean;
  readonly quoteError: string | undefined;
  readonly requestError: string | undefined;
  readonly requestBusy: boolean;
  readonly appearancePreference: AppearancePreference;
  readonly appearanceSettingsOpen: boolean;
  readonly onAppearanceChange: (preference: AppearancePreference) => void;
  readonly onAppearanceSettingsPress: () => void;
  readonly onPickupPress: () => void;
  readonly onDropoffPress: () => void;
  readonly onSelectTier: (tierId: string) => void;
  readonly onRetryQuote: () => void;
  readonly onRequest: () => void;
}

export default function HomeScreen({
  pickup,
  dropoff,
  routeState,
  estimates,
  currency,
  etaSeconds,
  selectedTier,
  loading,
  quoteError,
  requestError,
  requestBusy,
  appearancePreference,
  appearanceSettingsOpen,
  onAppearanceChange,
  onAppearanceSettingsPress,
  onPickupPress,
  onDropoffPress,
  onSelectTier,
  onRetryQuote,
  onRequest,
}: HomeScreenProps) {
  const theme = useTheme();
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  const estimateEta = etaLabel(etaSeconds);
  const etaKnown = !isUnknownEta(etaSeconds);

  return (
    <View
      testID="rider-home"
      style={{ flex: 1, flexDirection: portrait ? 'column' : 'row', backgroundColor: theme.color.bg }}
    >
      <View style={{ flex: 58 }}>
        <MapView
          testID="rider-home-map"
          route={routeState}
          pickup={{ ...pickup, label: pickup.label ?? 'Pickup' }}
          dropoff={{ ...dropoff, label: dropoff.label ?? 'Dropoff' }}
        />
        {routeState.status === 'estimate' ? (
          <View testID="rider-route-banner">
            <MapOverlay tone="estimate" caption="Estimated · not fully road-routed" density="compact" floating={false} />
          </View>
        ) : null}
        {isUnknownEta(etaSeconds) ? (
          <StatusChip testID="rider-eta-unavailable" label="ETA unavailable" tone="neutral" density="compact" />
        ) : null}
      </View>

      <View
        style={{
          flex: 42,
          minWidth: portrait ? undefined : theme.size.touchMin * 6,
          padding: theme.space[3],
          paddingBottom: 0,
          backgroundColor: theme.color.surface,
          gap: theme.space[2],
        }}
      >
        <SectionHeader
          title="Where to?"
          eyebrow="LIVE QUOTE"
          trailing={
            <Button
              testID="rider-profile-settings"
              label="Appearance"
              variant="quiet"
              density="compact"
              onPress={onAppearanceSettingsPress}
            />
          }
        />
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ gap: theme.space[2], paddingBottom: theme.space[2] }}>
          {appearanceSettingsOpen ? (
            <AppearanceControl value={appearancePreference} onChange={onAppearanceChange} />
          ) : null}

          <Pressable
            testID="rider-pickup"
            accessibilityRole="button"
            accessibilityLabel="Choose pickup"
            onPress={onPickupPress}
            style={{
              minHeight: theme.size.touchMin,
              justifyContent: 'center',
              gap: theme.space[1],
              paddingVertical: theme.space[2],
              borderBottomColor: theme.color.line,
              borderBottomWidth: theme.border.width,
            }}
          >
            <Text style={{ color: theme.color.muted, ...metaText(theme) }}>Pickup</Text>
            <Text style={{ color: theme.color.fg, ...bodyText(theme) }}>{pickup.label ?? 'Choose pickup'}</Text>
          </Pressable>

          <Pressable
            testID="rider-place-search"
            accessibilityRole="button"
            accessibilityLabel="Search places"
            onPress={onDropoffPress}
            style={{
              minHeight: theme.size.touchMin,
              justifyContent: 'center',
              gap: theme.space[1],
              paddingVertical: theme.space[2],
              borderBottomColor: theme.color.line,
              borderBottomWidth: theme.border.width,
            }}
          >
            <View testID="rider-dropoff" style={{ gap: theme.space[1] }}>
              <Text style={{ color: theme.color.muted, ...metaText(theme) }}>Dropoff</Text>
              <Text style={{ color: theme.color.fg, ...bodyText(theme) }}>{dropoff.label ?? 'Where to?'}</Text>
            </View>
          </Pressable>

          {quoteError ? (
            <View style={{ gap: theme.space[2] }}>
              <ErrorRow message={quoteError} />
              <Button testID="rider-route-retry" label="Retry" variant="secondary" onPress={onRetryQuote} />
            </View>
          ) : null}
          {requestError ? <ErrorRow message={requestError} /> : null}
          {loading ? <Text style={{ color: theme.color.muted, ...metaText(theme) }}>Updating quote…</Text> : null}

          <View testID="rider-quote" style={{ gap: theme.space[1] }}>
            <Text style={{ color: theme.color.fg, ...bodyText(theme), fontWeight: theme.font.strong }}>
              Choose a price tier
            </Text>
            {estimates.length === 0 && !quoteError && !loading ? (
              <Text style={{ color: theme.color.muted, ...metaText(theme) }}>No prices available</Text>
            ) : null}
            {estimates.map((estimate, index) => {
              const id = tierIdFor(estimate.vehicle_type, index);
              return (
                <TierRow
                  key={id}
                  testID={`rider-tier-${id}`}
                  label={tierLabelFor(estimate.vehicle_type, index)}
                  detail="Price tier only"
                  etaLabel={etaKnown ? estimateEta : undefined}
                  total={formatApiMoney(estimate.total, estimate.currency ?? currency)}
                  selected={selectedTier === id}
                  onPress={() => onSelectTier(id)}
                />
              );
            })}
          </View>
        </ScrollView>

        <View style={{ paddingTop: theme.space[2], paddingBottom: theme.space[3] }}>
          <Button
            testID="rider-request"
            label={requestBusy ? 'Requesting…' : 'Confirm ride'}
            onPress={onRequest}
            disabled={requestBusy || estimates.length === 0 || selectedTier === undefined}
          />
        </View>
      </View>
    </View>
  );
}
