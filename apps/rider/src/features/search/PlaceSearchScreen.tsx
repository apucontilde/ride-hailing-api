import { Pressable, ScrollView, Text, View } from 'react-native';
import { BackButton, Button, ErrorRow, SectionHeader, TextField, useTheme } from '@poc/ui';
import type { PlaceResult } from '../ride/places';

export interface PlaceSearchScreenProps {
  readonly query: string;
  readonly results: readonly PlaceResult[];
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly onQueryChange: (query: string) => void;
  readonly onSelect: (place: PlaceResult) => void;
  readonly onBack: () => void;
  readonly onRetry: () => void;
  /** Destination change is confirm-then-PUT; ordinary dropoff selection is immediate. */
  readonly onConfirm?: () => void;
  readonly confirmLabel?: string;
}

export default function PlaceSearchScreen({
  query,
  results,
  error,
  loading,
  onQueryChange,
  onSelect,
  onBack,
  onRetry,
  onConfirm,
  confirmLabel = 'Confirm destination',
}: PlaceSearchScreenProps) {
  const theme = useTheme();
  return (
    <View
      testID="rider-place-search"
      style={{ flex: 1, backgroundColor: theme.color.bg, padding: theme.space[4], gap: theme.space[3] }}
    >
      <BackButton testID="rider-place-back" onPress={onBack} label="Back" />
      <SectionHeader title="Where to?" eyebrow="SEARCH PLACES" />
      <TextField
        testID="rider-place-query"
        label="Place"
        placeholder="Search a destination"
        value={query}
        onChangeText={onQueryChange}
      />
      {error ? (
        <View style={{ gap: theme.space[2] }}>
          <ErrorRow message={error} />
          <Button testID="rider-place-retry" label="Retry" variant="secondary" onPress={onRetry} />
        </View>
      ) : null}
      {loading ? <Text style={{ color: theme.color.muted, fontSize: theme.font.base }}>Searching…</Text> : null}
      <ScrollView contentContainerStyle={{ gap: theme.space[2] }}>
        {results.map((place) => (
          <Pressable
            key={place.id}
            testID={`rider-place-result-${place.id}`}
            accessibilityRole="button"
            onPress={() => onSelect(place)}
            style={{
              backgroundColor: theme.color.surface,
              borderColor: theme.color.line,
              borderWidth: theme.border.width,
              borderRadius: theme.radius.md,
              padding: theme.space[3],
              minHeight: theme.size.touchMin,
              gap: theme.space[1],
            }}
          >
            <Text style={{ color: theme.color.fg, fontSize: theme.font.base }}>{place.name}</Text>
            {place.address ? (
              <Text style={{ color: theme.color.muted, fontSize: theme.font.base }}>{place.address}</Text>
            ) : null}
          </Pressable>
        ))}
      </ScrollView>
      {onConfirm ? (
        <Button testID="rider-confirm-destination" label={confirmLabel} onPress={onConfirm} />
      ) : null}
    </View>
  );
}
