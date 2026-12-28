import { ScrollView, Text, View } from 'react-native';
import { Button, ErrorRow, PlaceResultRow, SectionHeader, TextField, metaText, useTheme } from '@poc/ui';
import type { PlaceResult } from '../ride/places';
import { placeSearchCopy, type PlaceSearchMode } from './copy';

export interface PlaceSearchScreenProps {
  readonly mode: PlaceSearchMode;
  readonly query: string;
  readonly results: readonly PlaceResult[];
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly onQueryChange: (query: string) => void;
  readonly onSelect: (place: PlaceResult) => void;
  readonly onRetry: () => void;
  /** Destination change is confirm-then-PUT; ordinary dropoff selection is immediate. */
  readonly onConfirm?: () => void;
  readonly confirmLabel?: string;
}

export default function PlaceSearchScreen({
  mode,
  query,
  results,
  error,
  loading,
  onQueryChange,
  onSelect,
  onRetry,
  onConfirm,
  confirmLabel = 'Confirm destination',
}: PlaceSearchScreenProps) {
  const theme = useTheme();
  const copy = placeSearchCopy(mode);
  return (
    <View
      testID="rider-place-search"
      style={{ flex: 1, backgroundColor: theme.color.bg, padding: theme.space[4], gap: theme.space[3] }}
    >
      <SectionHeader title={copy.title} eyebrow="SEARCH PLACES" />
      <TextField
        testID="rider-place-query"
        label="Place"
        icon="search"
        placeholder={copy.placeholder}
        value={query}
        onChangeText={onQueryChange}
      />
      {error ? (
        <View style={{ gap: theme.space[2] }}>
          <ErrorRow message={error} />
          <Button testID="rider-place-retry" label="Retry" icon="refresh" variant="secondary" onPress={onRetry} />
        </View>
      ) : null}
      {loading ? <Text style={{ color: theme.color.muted, ...metaText(theme) }}>Searching…</Text> : null}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: theme.space[2] }}>
        {results.map((place) => (
          <PlaceResultRow
            key={place.id}
            testID={`rider-place-result-${place.id}`}
            name={place.name}
            address={place.address}
            onPress={() => onSelect(place)}
          />
        ))}
      </ScrollView>
      {onConfirm ? (
        <Button testID="rider-confirm-destination" label={confirmLabel} icon="check" onPress={onConfirm} />
      ) : null}
    </View>
  );
}
