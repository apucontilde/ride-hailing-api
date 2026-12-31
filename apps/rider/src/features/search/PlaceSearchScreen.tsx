import { ScrollView, Text, View, useWindowDimensions } from 'react-native';
import type { RouteRenderState } from '@poc/mapkit';
import {
  Button,
  EmptyState,
  ErrorRow,
  PlaceResultRow,
  SectionHeader,
  TextField,
  bodyText,
  metaText,
  useTheme,
} from '@poc/ui';
import type { ApiPoint } from '../../services/api';
import { ScreenFrame } from '../a11y/ScreenFrame';
import { useTextScale } from '../a11y/textScale';
import FavoritesSection from '../favorites/FavoritesSection';
import { favoriteToPlace, type FavoritePoint } from '../favorites/favorites';
import { useFavorites } from '../favorites/useFavorites';
import MapView from '../map/MapView';
import type { PlaceResult } from '../ride/places';
import {
  placeSearchCopy,
  placeSearchFavoriteFallbackName,
  type PlaceSearchMode,
} from './copy';
import type { PlaceDetailState } from './placeDetails';

const NO_ROUTE: RouteRenderState = { status: 'error' };

export interface PlaceSearchScreenProps {
  readonly mode: PlaceSearchMode;
  readonly query: string;
  readonly results: readonly PlaceResult[];
  readonly error: string | undefined;
  readonly loading: boolean;
  readonly onQueryChange: (query: string) => void;
  readonly onSelect: (place: PlaceResult) => void;
  readonly onRetry: () => void;
  /** Map context behind the results: the current composer endpoints. */
  readonly pickup?: ApiPoint | null;
  readonly dropoff?: ApiPoint | null;
  /** Selected result whose real place details are being previewed. */
  readonly detailTarget?: PlaceResult | undefined;
  readonly detail: PlaceDetailState;
  readonly onOpenDetail: (place: PlaceResult) => void;
  readonly onRetryDetail: () => void;
  readonly onCloseDetail: () => void;
  /** Destination change is confirm-then-PUT; ordinary dropoff selection is immediate. */
  readonly onConfirm?: () => void;
  readonly confirmLabel?: string;
  /** Destination-change conflict message (selection stays visible for explicit retry). */
  readonly confirmError?: string | undefined;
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
  pickup = null,
  dropoff = null,
  detailTarget,
  detail,
  onOpenDetail,
  onRetryDetail,
  onCloseDetail,
  onConfirm,
  confirmLabel = 'Confirm destination',
  confirmError,
  favoriteSavePoint = null,
  favoriteSaveLabel = 'Save current place',
}: PlaceSearchScreenProps) {
  const theme = useTheme();
  const textScale = useTextScale();
  const { width, height } = useWindowDimensions();
  const portrait = height >= width;
  const copy = placeSearchCopy(mode);
  const favorites = useFavorites();
  const favoritesError = favorites.actionError ?? favorites.loadError;
  const canRetryFavorites = favorites.actionError === undefined && favorites.loadError !== undefined;
  const detailSelectable: PlaceResult | undefined = detailTarget === undefined
    ? undefined
    : detail.place === undefined
      ? detailTarget
      : {
          id: detailTarget.id,
          name: detail.place.name,
          ...(detail.place.address === undefined ? {} : { address: detail.place.address }),
          lat: detail.place.lat ?? detailTarget.lat,
          lng: detail.place.lng ?? detailTarget.lng,
          ...(detailTarget.provider === undefined ? {} : { provider: detailTarget.provider }),
          ...(detailTarget.placeId === undefined ? {} : { placeId: detailTarget.placeId }),
        };
  return (
    <ScreenFrame
      testID="rider-place-search"
      style={{
        flexDirection: portrait ? 'column' : 'row',
      }}
    >
      <View
        style={{
          flex: portrait ? 40 : 50,
          minHeight: theme.size.touchMin * 5,
          minWidth: portrait ? undefined : theme.size.touchMin * 5,
        }}
      >
        <MapView
          testID="rider-place-map"
          locatorTestID="rider-map-locator"
          route={NO_ROUTE}
          pickup={pickup ?? undefined}
          dropoff={dropoff ?? undefined}
        />
      </View>
      <View
        style={{
          flex: portrait ? 60 : 50,
          minWidth: portrait ? undefined : theme.size.touchMin * 6,
          padding: theme.space[4],
          gap: theme.space[3],
          backgroundColor: theme.color.surface,
        }}
      >
        <ScrollView
          style={{ flex: 1 }}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: theme.space[2], gap: theme.space[3] }}
        >
          <SectionHeader title={copy.title} eyebrow="SEARCH PLACES" textScale={textScale} />
          <TextField
            testID="rider-place-query"
            label="Place"
            icon="search"
            placeholder={copy.placeholder}
            value={query}
            onChangeText={onQueryChange}
            textScale={textScale}
          />
          {error ? (
            <View style={{ gap: theme.space[2] }}>
              <ErrorRow message={error} />
              <Button
                testID="rider-place-retry"
                label="Retry"
                icon="refresh"
                variant="secondary"
                onPress={onRetry}
                textScale={textScale}
              />
            </View>
          ) : null}
          {loading ? (
            <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
              Searching…
            </Text>
          ) : null}
          {detail.placeId !== undefined ? (
            <View
              testID="rider-place-detail"
              style={{
                gap: theme.space[2],
                backgroundColor: theme.color.bg,
                borderColor: theme.color.line,
                borderWidth: theme.border.width,
                borderRadius: theme.radius.md,
                padding: theme.space[3],
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space[2] }}>
                <Text
                  style={{
                    flex: 1,
                    color: theme.color.fg,
                    fontWeight: theme.font.strong,
                    ...bodyText(theme),
                    fontSize: theme.font.body * textScale,
                  }}
                >
                  {detailTarget?.name ?? 'Place details'}
                </Text>
                <Button
                  testID="rider-place-detail-close"
                  label="Close"
                  icon="x"
                  variant="quiet"
                  density="compact"
                  onPress={onCloseDetail}
                  textScale={textScale}
                />
              </View>
              {detail.loading ? (
                <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                  Loading place details…
                </Text>
              ) : null}
              {!detail.loading && detail.error !== undefined ? (
                <View style={{ gap: theme.space[2] }}>
                  {detail.errorKind === 'not-found' ? (
                    <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                      Place not found
                    </Text>
                  ) : null}
                  <ErrorRow testID="rider-place-detail-error" message={detail.error} />
                  <Button
                    testID="rider-place-detail-retry"
                    label="Retry"
                    icon="refresh"
                    variant="secondary"
                    density="compact"
                    onPress={onRetryDetail}
                    textScale={textScale}
                  />
                </View>
              ) : null}
              {!detail.loading && detail.error === undefined && detail.empty ? (
                <View style={{ gap: theme.space[2] }}>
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
                    onPress={onRetryDetail}
                    textScale={textScale}
                  />
                </View>
              ) : null}
              {!detail.loading && detail.error === undefined && !detail.empty && detail.place ? (
                <View style={{ gap: theme.space[1] }}>
                  <Text style={{ color: theme.color.fg, ...bodyText(theme), fontSize: theme.font.body * textScale }}>
                    {detail.place.name}
                  </Text>
                  <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                    {detail.place.address ?? 'Address unavailable'}
                  </Text>
                  {detail.place.category ? (
                    <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                      {detail.place.category}
                    </Text>
                  ) : null}
                  {typeof detail.place.lat === 'number' && typeof detail.place.lng === 'number' ? (
                    <Text style={{ color: theme.color.muted, ...metaText(theme), fontSize: theme.font.meta * textScale }}>
                      {`${detail.place.lat.toFixed(5)}, ${detail.place.lng.toFixed(5)}`}
                    </Text>
                  ) : null}
                  {detailSelectable ? (
                    <Button
                      testID="rider-place-detail-select"
                      label="Select place"
                      icon="check"
                      variant="secondary"
                      density="compact"
                      onPress={() => onSelect(detailSelectable)}
                      textScale={textScale}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
          ) : null}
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
                    placeSearchFavoriteFallbackName(mode),
                  );
                }}
          />
          {results.map((place) => (
            <View key={place.id} style={{ gap: theme.space[1] }}>
              <PlaceResultRow
                testID={`rider-place-result-${place.id}`}
                name={place.name}
                address={place.address}
                onPress={() => onSelect(place)}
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
                  onPress={() => onOpenDetail(place)}
                  textScale={textScale}
                />
              </View>
            </View>
          ))}
        </ScrollView>
        {onConfirm ? (
          <View style={{ gap: theme.space[2] }}>
            {confirmError ? (
              <View style={{ gap: theme.space[2] }}>
                <ErrorRow
                  testID="rider-destination-error"
                  message={confirmError}
                  variant="banner"
                  density="compact"
                />
                <Button
                  testID="rider-destination-retry"
                  label="Retry destination change"
                  icon="refresh"
                  variant="secondary"
                  density="compact"
                  onPress={onConfirm}
                  textScale={textScale}
                />
              </View>
            ) : null}
            <Button
              testID="rider-confirm-destination"
              label={confirmLabel}
              icon="check"
              onPress={onConfirm}
              textScale={textScale}
            />
          </View>
        ) : null}
      </View>
    </ScreenFrame>
  );
}
