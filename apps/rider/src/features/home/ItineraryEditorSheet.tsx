import { useEffect, useState } from 'react';
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import {
  Button,
  ErrorRow,
  Sheet,
  bodyText,
  metaText,
  useTheme,
} from '@poc/ui';
import type { ApiPoint } from '../../services/api';
import { stacksAtTextScale, useTextScale } from '../a11y/textScale';
import {
  itineraryStopKeys,
  RIDE_MAX_STOPS,
  type StopMoveDirection,
} from '../ride/itinerary';

export interface ItineraryEditorSheetProps {
  readonly pickup: ApiPoint | null;
  readonly stops: readonly ApiPoint[];
  readonly destination: ApiPoint;
  readonly loading: boolean;
  readonly quoteError: string | undefined;
  readonly busy?: boolean;
  readonly onClose: () => void;
  readonly onAddStop: () => void;
  readonly onChangeDestination: () => void;
  readonly onRemoveStop: (index: number) => void;
  readonly onMoveStop: (index: number, direction: StopMoveDirection) => void;
  readonly onRetryQuote: () => void;
}

/**
 * Rider Home itinerary editor overlay: pickup context, ordered intermediate
 * stops with accessible move/remove controls, the current Destination last,
 * and inline quote loading/error/retry feedback. All mutations are applied to
 * the Home draft immediately by App; closing only dismisses the overlay.
 */
export function ItineraryEditorSheet({
  pickup,
  stops,
  destination,
  loading,
  quoteError,
  busy = false,
  onClose,
  onAddStop,
  onChangeDestination,
  onRemoveStop,
  onMoveStop,
  onRetryQuote,
}: ItineraryEditorSheetProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const stacked = stacksAtTextScale(textScale);
  const [announcement, setAnnouncement] = useState<string | undefined>(undefined);
  const stopKeys = itineraryStopKeys(stops);
  const pickupLabel = pickup?.label ?? (pickup ? 'Current location' : 'Choose pickup');
  const destinationLabel = destination.label ?? 'Destination';

  useEffect(() => {
    const subscription = BackHandler?.addEventListener?.('hardwareBackPress', () => {
      if (!busy) onClose();
      return true;
    });
    return () => {
      subscription?.remove?.();
    };
  }, [busy, onClose]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [busy, onClose]);

  const rowLabelStyle = {
    color: theme.color.muted,
    ...metaText(theme),
    fontSize: theme.font.meta * textScale,
  };
  const rowValueStyle = {
    color: theme.color.fg,
    ...bodyText(theme),
    fontSize: theme.font.body * textScale,
  };

  return (
    <View
      testID="rider-itinerary-editor"
      accessibilityViewIsModal
      style={{
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        zIndex: 20,
        justifyContent: 'flex-end',
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Close itinerary editor"
        onPress={() => {
          if (!busy) onClose();
        }}
        disabled={busy}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          backgroundColor: theme.color.bg,
          opacity: 0.72,
          zIndex: 0,
        }}
      />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ maxHeight: '94%', width: '100%', zIndex: 1, flexShrink: 1, minHeight: 0 }}
      >
        <View
          style={{
            padding: theme.space[3],
            paddingBottom: theme.space[4],
            flexShrink: 1,
            minHeight: 0,
          }}
        >
          <Sheet
            title="Your itinerary"
            eyebrow="EDIT STOPS"
            density="comfortable"
            style={{ flexShrink: 1, minHeight: 0 }}
          >
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
              <Button
                testID="rider-itinerary-editor-close"
                label="Close"
                icon="x"
                variant="secondary"
                density="compact"
                onPress={onClose}
                disabled={busy}
                wrapLabel={textScale > 1}
                textScale={textScale}
              />
            </View>

            {loading || quoteError ? (
              <View
                style={{
                  gap: theme.space[2],
                  paddingBottom: theme.space[2],
                  borderBottomColor: theme.color.line,
                  borderBottomWidth: theme.border.width,
                }}
              >
                {loading ? (
                  <Text style={rowLabelStyle}>Updating quote…</Text>
                ) : null}
                {quoteError ? (
                  <>
                    <ErrorRow message={quoteError} variant="inline" density="compact" />
                    <Button
                      testID="rider-route-retry"
                      label="Retry"
                      icon="refresh"
                      variant="secondary"
                      density="compact"
                      onPress={onRetryQuote}
                      wrapLabel={textScale > 1}
                      textScale={textScale}
                    />
                  </>
                ) : null}
              </View>
            ) : null}

            <ScrollView
              style={{ flexShrink: 1, minHeight: 0 }}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: theme.space[2] }}
            >
              <View style={{ gap: theme.space[1] }}>
                <Text style={rowLabelStyle}>Pickup</Text>
                <Text style={rowValueStyle}>{pickupLabel}</Text>
              </View>

              <View testID="rider-itinerary-editor-stops" style={{ gap: theme.space[2] }}>
                {stops.map((stop, index) => {
                  const stopName = stop.label;
                  const stopRowLabel = stopName
                    ? `Stop ${index + 1}: ${stopName}`
                    : `Stop ${index + 1}`;
                  return (
                    <View
                      key={stopKeys[index]}
                      testID={`rider-itinerary-editor-stop-${index}`}
                      accessibilityLabel={stopRowLabel}
                      style={{
                        gap: theme.space[1],
                        paddingVertical: theme.space[1],
                        borderBottomColor: theme.color.line,
                        borderBottomWidth: theme.border.width,
                      }}
                    >
                      <Text style={rowLabelStyle}>{`Stop ${index + 1}`}</Text>
                      {stopName ? <Text style={rowValueStyle}>{stopName}</Text> : null}
                      <View
                        style={{
                          flexDirection: stacked ? 'column' : 'row',
                          flexWrap: 'wrap',
                          alignItems: stacked ? 'stretch' : 'center',
                          gap: theme.space[1],
                        }}
                      >
                        <Button
                          testID={`rider-itinerary-editor-move-up-${index}`}
                          label="Move up"
                          accessibilityLabel={`Move stop ${index + 1} up`}
                          variant="quiet"
                          density="compact"
                          disabled={index === 0}
                          onPress={() => {
                            onMoveStop(index, 'up');
                            setAnnouncement(`Stop moved to position ${index}`);
                          }}
                          wrapLabel={textScale > 1}
                          textScale={textScale}
                        />
                        <Button
                          testID={`rider-itinerary-editor-move-down-${index}`}
                          label="Move down"
                          accessibilityLabel={`Move stop ${index + 1} down`}
                          variant="quiet"
                          density="compact"
                          disabled={index === stops.length - 1}
                          onPress={() => {
                            onMoveStop(index, 'down');
                            setAnnouncement(`Stop moved to position ${index + 2}`);
                          }}
                          wrapLabel={textScale > 1}
                          textScale={textScale}
                        />
                        <Button
                          testID={`rider-itinerary-editor-remove-${index}`}
                          label="Remove"
                          accessibilityLabel={`Remove stop ${index + 1}`}
                          variant="quiet"
                          density="compact"
                          onPress={() => onRemoveStop(index)}
                          wrapLabel={textScale > 1}
                          textScale={textScale}
                        />
                      </View>
                    </View>
                  );
                })}
              </View>
              {announcement ? (
                <Text accessibilityLiveRegion="polite" style={rowLabelStyle}>
                  {announcement}
                </Text>
              ) : null}

              <Button
                testID="rider-itinerary-editor-add-stop"
                label="Add stop"
                icon="map-pin"
                variant="secondary"
                density="compact"
                onPress={onAddStop}
                disabled={stops.length >= RIDE_MAX_STOPS}
                wrapLabel={textScale > 1}
                textScale={textScale}
              />

              <View
                testID="rider-itinerary-editor-destination"
                style={{
                  gap: theme.space[1],
                  paddingTop: theme.space[1],
                  borderTopColor: theme.color.line,
                  borderTopWidth: theme.border.width,
                }}
              >
                <Text style={rowLabelStyle}>Destination</Text>
                <Text style={rowValueStyle}>{destinationLabel}</Text>
                <Button
                  testID="rider-itinerary-editor-change-destination"
                  label="Change destination"
                  icon="route"
                  variant="secondary"
                  density="compact"
                  onPress={onChangeDestination}
                  wrapLabel={textScale > 1}
                  textScale={textScale}
                />
              </View>
            </ScrollView>
          </Sheet>
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}
