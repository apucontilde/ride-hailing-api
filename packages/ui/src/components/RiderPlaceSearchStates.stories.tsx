import type { Meta, StoryObj } from '@storybook/react';
import { ScrollView, Text, View } from 'react-native';
import { useTheme } from '../theme/TokenProvider';
import { bodyText, metaText } from '../theme/style';
import { Button } from './Button';
import { EmptyState } from './EmptyState';
import { ErrorRow } from './ErrorRow';
import { PlaceResultRow } from './PlaceResultRow';
import { SectionHeader } from './SectionHeader';
import { TextField } from './TextField';
import {
  StoryMapCanvas,
  StoryScreenFrame,
  StoryTopBar,
} from './RiderCompositionFixtures';

type PlaceDetailView = 'none' | 'loaded' | 'empty' | 'error';

interface RiderPlaceSearchStateProps {
  readonly detailView?: PlaceDetailView;
  readonly confirm?: boolean;
  readonly textScale?: number;
  readonly keyboardOpen?: boolean;
  readonly query?: string;
}

function RiderPlaceSearchState({
  detailView = 'none',
  confirm = false,
  textScale = 1,
  keyboardOpen = false,
  query = 'Escazú',
}: RiderPlaceSearchStateProps) {
  const t = useTheme();
  const detailOpen = detailView !== 'none';
  return (
    <StoryScreenFrame
      testID="rider-place-search"
      keyboardOpen={keyboardOpen}
    >
      <View style={{ flex: 1 }}>
        <StoryTopBar variant="search" textScale={textScale} />
        <View style={{ flex: 1, flexDirection: 'column' }}>
          <View style={{ flex: 40, minHeight: t.size.touchMin * 3 }}>
            <StoryMapCanvas
              testID="rider-place-map"
              routeState="error"
              textScale={textScale}
            />
          </View>
          <View
            style={{
              flex: 60,
              backgroundColor: t.color.surface,
              padding: t.space[4],
              gap: t.space[3],
            }}
          >
            <SectionHeader title="Where to?" eyebrow="SEARCH PLACES" textScale={textScale} />
            <TextField
              testID="rider-place-query"
              label="Place"
              icon="search"
              placeholder="Search a destination"
              value={query}
              onChangeText={() => undefined}
              autoCapitalize="none"
              autoCorrect={false}
              textScale={textScale}
            />
            {detailOpen ? (
              <View
                testID="rider-place-detail"
                style={{
                  gap: t.space[2],
                  backgroundColor: t.color.bg,
                  borderColor: t.color.line,
                  borderWidth: t.border.width,
                  borderRadius: t.radius.md,
                  padding: t.space[3],
                }}
              >
                <View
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
                      color: t.color.fg,
                      fontWeight: t.font.strong,
                      ...bodyText(t),
                      fontSize: t.font.body * textScale,
                    }}
                  >
                    {detailView === 'loaded' ? 'Escazú Village' : 'Place details'}
                  </Text>
                  <Button
                    testID="rider-place-detail-close"
                    label="Close"
                    icon="x"
                    variant="quiet"
                    density="compact"
                    textScale={textScale}
                  />
                </View>
                {detailView === 'loaded' ? (
                  <View style={{ gap: t.space[1] }}>
                    <Text style={{ color: t.color.fg, ...bodyText(t), fontSize: t.font.body * textScale }}>
                      Escazú Village
                    </Text>
                    <Text style={{ color: t.color.muted, ...metaText(t) }}>
                      Avenida Escazú, San José
                    </Text>
                    <Text style={{ color: t.color.muted, ...metaText(t) }}>Shopping mall</Text>
                    <Text style={{ color: t.color.muted, ...metaText(t) }}>
                      9.91890, -84.14020
                    </Text>
                    <Button
                      testID="rider-place-detail-select"
                      label="Select place"
                      icon="check"
                      variant="secondary"
                      density="compact"
                      textScale={textScale}
                    />
                  </View>
                ) : null}
                {detailView === 'empty' ? (
                  <View style={{ gap: t.space[2] }}>
                    <EmptyState
                      title="Place details unavailable"
                      message="The backend returned no details for this place."
                      icon="map-pin"
                      variant="compact"
                      density="compact"
                    />
                    <Button
                      testID="rider-place-detail-retry"
                      label="Retry"
                      icon="refresh"
                      variant="secondary"
                      density="compact"
                      textScale={textScale}
                    />
                  </View>
                ) : null}
                {detailView === 'error' ? (
                  <View style={{ gap: t.space[2] }}>
                    <ErrorRow
                      testID="rider-place-detail-error"
                      message="Place details unavailable. Please try again."
                      density="compact"
                    />
                    <Button
                      testID="rider-place-detail-retry"
                      label="Retry"
                      icon="refresh"
                      variant="secondary"
                      density="compact"
                      textScale={textScale}
                    />
                  </View>
                ) : null}
              </View>
            ) : null}
            <ScrollView
              keyboardShouldPersistTaps="handled"
              style={{ flex: 1 }}
              contentContainerStyle={{ gap: t.space[3], paddingBottom: t.space[2] }}
            >
              <View testID="rider-favorites" style={{ gap: t.space[2] }}>
                <Text
                  style={{
                    color: t.color.fg,
                    ...bodyText(t),
                    fontSize: t.font.body * textScale,
                    fontWeight: t.font.strong,
                  }}
                >
                  Saved places
                </Text>
                <View
                  style={{
                    flexDirection: textScale > 1 ? 'column' : 'row',
                    alignItems: textScale > 1 ? 'stretch' : 'center',
                    gap: t.space[2],
                  }}
                >
                  <View
                    style={{
                      flex: textScale > 1 ? undefined : 1,
                      minWidth: 0,
                      width: textScale > 1 ? '100%' : undefined,
                    }}
                  >
                    <PlaceResultRow
                      testID="rider-favorite-home"
                      name="Home"
                      address="Escazú, San José"
                      onPress={() => undefined}
                      textScale={textScale}
                    />
                  </View>
                  <Button
                    testID="rider-favorite-remove"
                    label="Remove"
                    icon="x"
                    variant="quiet"
                    density="compact"
                    accessibilityLabel="Remove Home"
                    textScale={textScale}
                  />
                </View>
                <Button
                  testID="rider-favorite-save"
                  label="Save current destination"
                  icon="star"
                  variant="secondary"
                  density="compact"
                  textScale={textScale}
                />
              </View>
              <View style={{ gap: t.space[1] }}>
                {[
                  { id: 'p1', name: 'Escazú Village', address: 'Avenida Escazú, San José' },
                  { id: 'p2', name: 'Multiplaza Escazú', address: 'San Rafael, San José' },
                ].map((place) => (
                  <View key={place.id} style={{ gap: t.space[1] }}>
                    <PlaceResultRow
                      testID={`rider-place-result-${place.id}`}
                      name={place.name}
                      address={place.address}
                      onPress={() => undefined}
                      textScale={textScale}
                    />
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                      <Button
                        testID={`rider-place-details-${place.id}`}
                        label="Details"
                        icon="info"
                        variant="quiet"
                        density="compact"
                        accessibilityLabel={`Details for ${place.name}`}
                        textScale={textScale}
                      />
                    </View>
                  </View>
                ))}
              </View>
            </ScrollView>
            {confirm ? (
              <Button
                testID="rider-confirm-destination"
                label="Confirm destination"
                icon="check"
                textScale={textScale}
              />
            ) : null}
          </View>
        </View>
      </View>
    </StoryScreenFrame>
  );
}

const meta = {
  title: 'Compositions/RiderPlaceSearchStates',
  component: RiderPlaceSearchState,
} satisfies Meta<typeof RiderPlaceSearchState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Results: Story = {
  args: { detailView: 'none' },
};

export const Detail: Story = {
  args: { detailView: 'loaded', confirm: true },
};

export const DetailEmpty: Story = {
  args: { detailView: 'empty' },
};

export const DetailError: Story = {
  args: { detailView: 'error' },
};

export const TextScale200: Story = {
  args: { detailView: 'none', textScale: 2, keyboardOpen: true, query: 'Escazú' },
};
