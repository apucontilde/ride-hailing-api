import { ScrollView, Text, View } from 'react-native';
import { Button, ErrorRow, PlaceResultRow, SectionHeader, TextField, metaText, useTheme } from '@poc/ui';
import FavoritesSection from '../favorites/FavoritesSection';
import { favoriteToPlace, type FavoritePoint } from '../favorites/favorites';
import { useFavorites } from '../favorites/useFavorites';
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
  /** Current endpoint for this picker mode, saveable as a persisted favorite. */
  readonly favoriteSavePoint?: FavoritePoint | null;
  readonly favoriteSaveLabel?: string;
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
  favoriteSavePoint = null,
  favoriteSaveLabel = 'Save current place',
}: PlaceSearchScreenProps) {
  const theme = useTheme();
  const copy = placeSearchCopy(mode);
  const favorites = useFavorites();
  const favoritesError = favorites.actionError ?? favorites.loadError;
  const canRetryFavorites = favorites.actionError === undefined && favorites.loadError !== undefined;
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
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: theme.space[2], gap: theme.space[3] }}
      >
        <FavoritesSection
          favorites={favorites.favorites}
          loading={favorites.loading}
          error={favoritesError}
          onRetry={canRetryFavorites ? favorites.reload : undefined}
          onSelect={(favorite) => onSelect(favoriteToPlace(favorite))}
          onRemove={(favorite) => void favorites.remove(favorite.id)}
          saving={favorites.saving}
          saveLabel={favoriteSaveLabel}
          onSave={favoriteSavePoint === null
            ? undefined
            : () => {
                void favorites.save(
                  favoriteSavePoint,
                  mode === 'pickup' ? 'Pickup' : 'Drop-off',
                );
              }}
        />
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
