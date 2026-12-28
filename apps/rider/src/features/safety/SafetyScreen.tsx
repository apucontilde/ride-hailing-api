import { useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { RouteRenderState } from '@poc/mapkit';
import {
  Button,
  ErrorRow,
  SectionHeader,
  Sheet,
  StatusChip,
  bodyText,
  metaText,
  useTheme,
} from '@poc/ui';
import { apiFailureMessage, riderApi, type ApiPoint } from '../../services/api';
import { ScreenFrame } from '../a11y/ScreenFrame';
import { useTextScale } from '../a11y/textScale';
import MapView from '../map/MapView';
import type { MapPoint } from '../map/types';
import { etaLabel, statusLabel } from '../ride/state';
import { resolveSosCoordinate, sosResultMessage, type SosCoordinate } from './safety';

const NO_ROUTE: RouteRenderState = { status: 'error' };

export interface SafetyScreenProps {
  readonly rideId?: string | undefined;
  readonly ridePickup?: { readonly lat: number; readonly lng: number } | undefined;
  readonly pickup?: ApiPoint | null;
  readonly dropoff?: ApiPoint | null;
  readonly driver?: MapPoint | undefined;
  readonly status?: string | undefined;
  readonly etaSeconds?: number | undefined;
  readonly rideActive?: boolean;
}

/**
 * Safety surface with an explicit two-step SOS action. The screen only reads
 * current ride context; sending an alert never mutates ride, quote, or route.
 */
export default function SafetyScreen({
  rideId,
  ridePickup,
  pickup,
  dropoff,
  driver,
  status,
  etaSeconds,
  rideActive = false,
}: SafetyScreenProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const inFlightRef = useRef(false);

  const coordinate: SosCoordinate | undefined = resolveSosCoordinate({
    ride: ridePickup ? { pickup_lat: ridePickup.lat, pickup_lng: ridePickup.lng } : undefined,
    lastKnown: pickup ? { lat: pickup.lat, lng: pickup.lng } : undefined,
    quotePickup: pickup ? { lat: pickup.lat, lng: pickup.lng } : undefined,
  });
  const pickupLabel = pickup?.label?.trim() || 'Pickup unavailable';
  const dropoffLabel = dropoff?.label?.trim() || 'Destination unavailable';
  const hasRideContext = rideActive || rideId !== undefined;

  const sendSos = async (): Promise<void> => {
    if (inFlightRef.current || !coordinate) return;
    inFlightRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const response = await riderApi.sos(coordinate);
      setResult(sosResultMessage(response));
      setConfirming(false);
    } catch (cause) {
      setError(apiFailureMessage(cause));
    } finally {
      inFlightRef.current = false;
      setBusy(false);
    }
  };

  return (
    <ScreenFrame testID="rider-safety" keyboard={false}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          padding: theme.space[4],
          gap: theme.space[3],
          maxWidth: theme.size.touchMin * 12,
          width: '100%',
          alignSelf: 'center',
        }}
      >
        <SectionHeader title="Safety & SOS" eyebrow="EMERGENCY" textScale={textScale} />

        {hasRideContext && pickup && dropoff ? (
          <View
            style={{
              height: theme.size.touchMin * 3,
              borderRadius: theme.radius.md,
              overflow: 'hidden',
              borderColor: theme.color.line,
              borderWidth: theme.border.width,
            }}
          >
            <MapView
              testID="rider-safety-map"
              route={NO_ROUTE}
              pickup={{ ...pickup, label: pickup.label ?? 'Pickup' }}
              dropoff={{ ...dropoff, label: dropoff.label ?? 'Dropoff' }}
              driver={driver}
              driverMarkerTestID={driver ? 'rider-driver-marker' : undefined}
            />
          </View>
        ) : null}

        <View
          style={{
            padding: theme.space[3],
            gap: theme.space[2],
            backgroundColor: theme.color.surface,
            borderColor: theme.color.line,
            borderWidth: theme.border.width,
            borderRadius: theme.radius.md,
          }}
        >
          {hasRideContext ? (
            <>
              <StatusChip
                label={statusLabel(status ?? (rideId ? 'pending' : undefined))}
                tone="neutral"
                density="compact"
                textScale={textScale}
              />
              <View style={{ gap: theme.space[1] }}>
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  Pickup
                </Text>
                <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                  {pickupLabel}
                </Text>
              </View>
              <View style={{ gap: theme.space[1] }}>
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  Destination
                </Text>
                <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                  {dropoffLabel}
                </Text>
              </View>
              <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                {driver ? 'Driver location available' : 'Driver location unavailable'}
              </Text>
              <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                {etaLabel(etaSeconds)}
              </Text>
            </>
          ) : (
            <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
              No active ride. Your SOS still uses your current location when available.
            </Text>
          )}
        </View>

        {error ? <ErrorRow testID="rider-safety-error" message={error} /> : null}
        {error && !confirming ? (
          <Button
            testID="rider-safety-retry"
            label="Retry SOS"
            icon="refresh"
            variant="secondary"
            onPress={() => void sendSos()}
            disabled={busy || !coordinate}
            textScale={textScale}
          />
        ) : null}

        {result ? (
          <Text
            testID="rider-safety-result"
            accessibilityLiveRegion="assertive"
            style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}
          >
            {result}
          </Text>
        ) : null}

        {!coordinate ? (
          <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
            Location unavailable. Choose a pickup to share a real coordinate.
          </Text>
        ) : null}

        {!confirming ? (
          <Button
            testID="rider-safety-sos"
            label="SOS"
            icon="alert-circle"
            onPress={() => {
              setError(undefined);
              setConfirming(true);
            }}
            disabled={busy}
            accessibilityHint="Opens a confirmation before sending an SOS alert"
            textScale={textScale}
          />
        ) : null}

        {confirming ? (
          <Sheet title="Send SOS alert?" eyebrow="CONFIRM" density="compact" variant="flat">
            <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
              This sends an emergency alert with your current coordinates.
            </Text>
            <Button
              testID="rider-safety-confirm"
              label={busy ? 'Sending…' : 'Confirm SOS'}
              icon="alert-circle"
              onPress={() => void sendSos()}
              disabled={busy || !coordinate}
              textScale={textScale}
            />
            <Button
              testID="rider-safety-cancel"
              label="Cancel"
              variant="secondary"
              onPress={() => setConfirming(false)}
              disabled={busy}
              textScale={textScale}
            />
          </Sheet>
        ) : null}
      </ScrollView>
    </ScreenFrame>
  );
}
