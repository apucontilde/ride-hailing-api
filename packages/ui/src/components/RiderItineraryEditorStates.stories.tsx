import type { Meta, StoryObj } from '@storybook/react';
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, metaText, numericText } from '../theme/style';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { SectionHeader } from './SectionHeader';
import { Sheet } from './Sheet';
import { TierRow } from './TierRow';
import {
  MAP_FLEX,
  SHEET_FLEX,
  StoryAddressRow,
  StoryMapCanvas,
  StoryScreenFrame,
  StoryTopBar,
} from './RiderCompositionFixtures';

type ItineraryEditorView =
  | 'destinationMissing'
  | 'destinationPicked'
  | 'editorWithStops'
  | 'editorEmptyStops'
  | 'editorAtCap';

interface RiderItineraryEditorStateProps {
  readonly view?: ItineraryEditorView;
  readonly textScale?: number;
}

interface StoryStop {
  readonly lat: number;
  readonly lng: number;
  readonly label: string;
}

const TWO_STOPS: readonly StoryStop[] = [
  { lat: 9.93, lng: -84.08, label: 'E2E Transit Center' },
  { lat: 9.94, lng: -84.07, label: 'E2E Museum' },
];

const CAP_STOPS: readonly StoryStop[] = Array.from({ length: 8 }, (_, index) => ({
  lat: 9.9 + index * 0.01,
  lng: -84.1 + index * 0.01,
  label: `Stop place ${index + 1}`,
}));

const DESTINATION = 'Escazú Village';

function StoryItineraryEditor({
  stops,
  textScale,
}: {
  readonly stops: readonly StoryStop[];
  readonly textScale: number;
}) {
  const t = useTheme();
  const rowLabelStyle = {
    color: t.color.muted,
    ...metaText(t),
    fontSize: t.font.meta * textScale,
  };
  const rowValueStyle = {
    color: t.color.fg,
    ...bodyText(t),
    fontSize: t.font.body * textScale,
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
        onPress={() => undefined}
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          right: 0,
          backgroundColor: t.color.bg,
          opacity: 0.72,
          zIndex: 0,
        }}
      />
      <KeyboardAvoidingView
        behavior="padding"
        style={{ maxHeight: '94%', width: '100%', zIndex: 1, flexShrink: 1, minHeight: 0 }}
      >
        <View
          style={{
            padding: t.space[3],
            paddingBottom: t.space[4],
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
                wrapLabel={textScale > 1}
                textScale={textScale}
              />
            </View>
            <ScrollView
              style={{ flexShrink: 1, minHeight: 0 }}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ gap: t.space[2] }}
            >
              <View style={{ gap: t.space[1] }}>
                <Text style={rowLabelStyle}>Pickup</Text>
                <Text style={rowValueStyle}>San José Central</Text>
              </View>
              <View testID="rider-itinerary-editor-stops" style={{ gap: t.space[2] }}>
                {stops.map((stop, index) => (
                  <View
                    key={`${stop.lat},${stop.lng},${stop.label}`}
                    testID={`rider-itinerary-editor-stop-${index}`}
                    accessibilityLabel={`Stop ${index + 1}: ${stop.label}`}
                    style={{
                      gap: t.space[1],
                      paddingVertical: t.space[1],
                      borderBottomColor: t.color.line,
                      borderBottomWidth: t.border.width,
                    }}
                  >
                    <Text style={rowLabelStyle}>{`Stop ${index + 1}`}</Text>
                    <Text style={rowValueStyle}>{stop.label}</Text>
                    <View
                      style={{
                        flexDirection: textScale > 1 ? 'column' : 'row',
                        flexWrap: 'wrap',
                        alignItems: textScale > 1 ? 'stretch' : 'center',
                        gap: t.space[1],
                      }}
                    >
                      <Button
                        testID={`rider-itinerary-editor-move-up-${index}`}
                        label="Move up"
                        accessibilityLabel={`Move stop ${index + 1} up`}
                        variant="quiet"
                        density="compact"
                        disabled={index === 0}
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
                        wrapLabel={textScale > 1}
                        textScale={textScale}
                      />
                      <Button
                        testID={`rider-itinerary-editor-remove-${index}`}
                        label="Remove"
                        accessibilityLabel={`Remove stop ${index + 1}`}
                        variant="quiet"
                        density="compact"
                        wrapLabel={textScale > 1}
                        textScale={textScale}
                      />
                    </View>
                  </View>
                ))}
              </View>
              <Button
                testID="rider-itinerary-editor-add-stop"
                label="Add stop"
                icon="map-pin"
                variant="secondary"
                density="compact"
                disabled={stops.length >= 8}
                wrapLabel={textScale > 1}
                textScale={textScale}
              />
              <View
                testID="rider-itinerary-editor-destination"
                style={{
                  gap: t.space[1],
                  paddingTop: t.space[1],
                  borderTopColor: t.color.line,
                  borderTopWidth: t.border.width,
                }}
              >
                <Text style={rowLabelStyle}>Destination</Text>
                <Text style={rowValueStyle}>{DESTINATION}</Text>
                <Button
                  testID="rider-itinerary-editor-change-destination"
                  label="Change destination"
                  icon="route"
                  variant="secondary"
                  density="compact"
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

function RiderItineraryEditorState({
  view = 'destinationPicked',
  textScale = 1,
}: RiderItineraryEditorStateProps) {
  const t = useTheme();
  const editorOpen = view === 'editorWithStops'
    || view === 'editorEmptyStops'
    || view === 'editorAtCap';
  const hasDestination = view !== 'destinationMissing';
  const stops = view === 'editorAtCap'
    ? CAP_STOPS
    : view === 'editorEmptyStops'
      ? []
      : TWO_STOPS;
  const homeHidden = editorOpen ? 'no-hide-descendants' : 'auto';
  return (
    <StoryScreenFrame testID="rider-home">
      <View style={{ flex: 1 }}>
        <StoryTopBar variant="home" textScale={textScale} />
        <View style={{ flex: 1 }}>
          <View
            importantForAccessibility={homeHidden}
            aria-hidden={editorOpen ? true : undefined}
            style={{
              flex: 1,
              flexDirection: 'column',
            }}
          >
            <View style={{ flex: MAP_FLEX, minHeight: t.size.touchMin * 4 }}>
              <StoryMapCanvas
                testID="rider-home-map"
                routeState={hasDestination ? 'ready' : 'error'}
                rider
                riderTestID="rider-home-marker"
                showEstimateBanner={false}
                textScale={textScale}
              />
            </View>
            <View
              style={{
                flex: SHEET_FLEX,
                backgroundColor: t.color.surface,
                padding: t.space[3],
                paddingBottom: 0,
                gap: t.space[2],
              }}
            >
              <SectionHeader title="Where to?" eyebrow="LIVE QUOTE" textScale={textScale} />
              <ScrollView
                keyboardShouldPersistTaps="handled"
                style={{ flex: 1 }}
                contentContainerStyle={{ gap: t.space[2], paddingBottom: t.space[2] }}
              >
                <StoryAddressRow
                  testID="rider-pickup"
                  label="Pickup"
                  value="San José Central"
                  icon="circle-dot"
                  textScale={textScale}
                />
                <StoryAddressRow
                  testID="rider-place-search"
                  innerTestID="rider-dropoff"
                  label="Destination"
                  value={hasDestination ? DESTINATION : 'Where to?'}
                  icon="map-pin"
                  trailingIcon="search"
                  textScale={textScale}
                />
                {hasDestination ? (
                  <View
                    testID="rider-nearby-drivers"
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: t.space[2],
                    }}
                  >
                    <Text
                      style={{
                        flex: 1,
                        minWidth: 0,
                        color: t.color.fg,
                        ...bodyText(t),
                        fontSize: t.font.body * textScale,
                      }}
                    >
                      Nearby drivers available
                    </Text>
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        flexShrink: 0,
                        gap: t.space[1],
                      }}
                    >
                      <IconButton
                        testID="rider-nearby-drivers-retry"
                        name="refresh"
                        accessibilityLabel="Refresh nearby drivers"
                        accessibilityHint="Refreshes nearby drivers. Automatic refresh runs every 10 seconds."
                        accessibilityState={{ busy: false }}
                        variant="quiet"
                        density="compact"
                        size={Math.round(t.size.marker * Math.min(textScale, 1.25))}
                        textScale={textScale}
                      />
                      <Text
                        testID="rider-nearby-drivers-timer"
                        accessibilityElementsHidden
                        importantForAccessibility="no"
                        style={{
                          color: t.color.muted,
                          ...metaText(t),
                          fontSize: t.font.meta * textScale,
                          ...numericText(t),
                        }}
                      >
                        08s
                      </Text>
                    </View>
                  </View>
                ) : null}
                {hasDestination ? (
                  <View testID="rider-stops" style={{ gap: t.space[1] }}>
                    {stops.slice(0, view === 'editorAtCap' ? 2 : stops.length).map((stop, index) => (
                      <View
                        key={`${stop.lat},${stop.lng},${stop.label}`}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: t.space[2] }}
                      >
                        <Text
                          style={{
                            flex: 1,
                            color: t.color.fg,
                            ...bodyText(t),
                            fontSize: t.font.body * textScale,
                          }}
                        >
                          {stop.label}
                        </Text>
                        <IconButton
                          testID={`rider-stop-remove-${index}`}
                          name="x"
                          accessibilityLabel={`Remove stop ${index + 1}`}
                          variant="quiet"
                          density="compact"
                          textScale={textScale}
                        />
                      </View>
                    ))}
                    <Button
                      testID="rider-stop-add"
                      label="Add stop"
                      icon="map-pin"
                      variant="secondary"
                      density="compact"
                      disabled={view === 'editorAtCap'}
                      textScale={textScale}
                    />
                  </View>
                ) : null}
                {hasDestination ? (
                  <View testID="rider-quote" style={{ gap: t.space[1] }}>
                    <Text
                      style={{
                        color: t.color.fg,
                        ...bodyText(t),
                        fontSize: t.font.body * textScale,
                        fontWeight: t.font.strong,
                      }}
                    >
                      Choose a price tier
                    </Text>
                    <TierRow
                      testID="rider-tier-standard"
                      label="Standard"
                      detail="Price tier only"
                      etaLabel="6 min"
                      total="₡ 4,250"
                      selected
                      textScale={textScale}
                    />
                  </View>
                ) : null}
              </ScrollView>
              <View style={{ paddingTop: t.space[2], paddingBottom: t.space[3] }}>
                <Button
                  testID="rider-request"
                  label="Confirm ride"
                  icon="check"
                  disabled={!hasDestination || editorOpen}
                  textScale={textScale}
                />
              </View>
            </View>
          </View>
          {editorOpen ? <StoryItineraryEditor stops={stops} textScale={textScale} /> : null}
        </View>
      </View>
    </StoryScreenFrame>
  );
}

const meta = {
  title: 'Compositions/RiderItineraryEditorStates',
  component: RiderItineraryEditorState,
} satisfies Meta<typeof RiderItineraryEditorState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const DestinationMissing: Story = {
  args: { view: 'destinationMissing' },
};

export const DestinationPicked: Story = {
  args: { view: 'destinationPicked' },
};

export const EditorWithStops: Story = {
  args: { view: 'editorWithStops' },
};

export const EditorEmptyStops: Story = {
  args: { view: 'editorEmptyStops' },
};

export const EditorAtCap: Story = {
  args: { view: 'editorAtCap' },
};

export const TextScale200: Story = {
  args: { view: 'editorWithStops', textScale: 2 },
};
