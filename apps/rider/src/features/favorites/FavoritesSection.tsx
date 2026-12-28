import React from 'react';
import { Text, View } from 'react-native';
import {
  Button,
  ErrorRow,
  PlaceResultRow,
  SectionHeader,
  bodyText,
  metaText,
  useTheme,
} from '@poc/ui';
import { stacksAtTextScale, useTextScale } from '../a11y/textScale';
import type { RiderFavorite } from './favorites';

export interface FavoritesSectionProps {
  readonly favorites: readonly RiderFavorite[];
  readonly loading: boolean;
  readonly error: string | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onSelect: (favorite: RiderFavorite) => void;
  readonly onRemove: (favorite: RiderFavorite) => void;
  readonly saving?: boolean;
  readonly saveLabel?: string;
  readonly onSave?: (() => void) | undefined;
}

/**
 * Saved-places section for the place picker. Loading, empty, and API-error
 * states are explicit; favorites are presentation data only and never block the
 * manual search field rendered alongside this section.
 */
export default function FavoritesSection({
  favorites,
  loading,
  error,
  onRetry,
  onSelect,
  onRemove,
  saving = false,
  saveLabel = 'Save place',
  onSave,
}: FavoritesSectionProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const stacked = stacksAtTextScale(textScale);
  return (
    <View testID="rider-favorites" style={{ gap: theme.space[2] }}>
      <SectionHeader title="Saved places" eyebrow="FAVORITES" textScale={textScale} />
      {loading ? (
        <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
          Loading saved places…
        </Text>
      ) : null}
      {!loading && error ? (
        <ErrorRow
          testID="rider-favorites-error"
          message={error}
          onRetry={onRetry}
          variant="inline"
          density="compact"
        />
      ) : null}
      {!loading && !error && favorites.length === 0 ? (
        <Text style={{ color: theme.color.muted, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
          No saved places yet.
        </Text>
      ) : null}
      {favorites.map((favorite) => (
        <View
          key={favorite.id}
          style={{
            flexDirection: stacked ? 'column' : 'row',
            alignItems: stacked ? 'stretch' : 'center',
            gap: theme.space[2],
          }}
        >
          <View
            style={{
              flex: stacked ? undefined : 1,
              minWidth: 0,
              width: stacked ? '100%' : undefined,
            }}
          >
            <PlaceResultRow
              testID={`rider-favorite-${favorite.id}`}
              name={favorite.name}
              address={favorite.address.length > 0 ? favorite.address : undefined}
              onPress={() => onSelect(favorite)}
              textScale={textScale}
            />
          </View>
          <Button
            testID="rider-favorite-remove"
            label="Remove"
            icon="x"
            variant="quiet"
            density="compact"
            accessibilityLabel={`Remove ${favorite.name}`}
            onPress={() => onRemove(favorite)}
            textScale={textScale}
          />
        </View>
      ))}
      {onSave ? (
        <Button
          testID="rider-favorite-save"
          label={saving ? 'Saving…' : saveLabel}
          icon="star"
          variant="secondary"
          density="compact"
          onPress={onSave}
          disabled={saving}
          textScale={textScale}
        />
      ) : null}
    </View>
  );
}
