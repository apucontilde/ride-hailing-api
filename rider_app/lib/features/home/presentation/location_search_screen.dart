import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:ride_hailing_shared/ride_hailing_shared.dart';
import '../data/home_provider.dart';
import '../model/place.dart';

class LocationSearchScreen extends ConsumerStatefulWidget {
  final String hint;
  final double? lat;
  final double? lng;

  const LocationSearchScreen({
    super.key,
    this.hint = 'Search destinations...',
    this.lat,
    this.lng,
  });

  @override
  ConsumerState<LocationSearchScreen> createState() => _LocationSearchScreenState();
}

class _LocationSearchScreenState extends ConsumerState<LocationSearchScreen> {
  final _searchController = TextEditingController();
  String _query = '';
  Timer? _debounceTimer;

  @override
  void dispose() {
    _debounceTimer?.cancel();
    _searchController.dispose();
    super.dispose();
  }

  void _onQueryChanged(String value) {
    _debounceTimer?.cancel();
    _debounceTimer = Timer(ref.read(placeSearchDebounceProvider), () {
      if (!mounted) return;
      setState(() => _query = value);
    });
  }

  @override
  Widget build(BuildContext context) {
    final lat = widget.lat, lng = widget.lng;
    final hasBias = lat != null && lng != null;
    final args = PlaceSearchArgs(query: _query, lat: lat ?? 0, lng: lng ?? 0);
    final placesAsync = !hasBias
        ? const AsyncValue<List<Place>>.data(<Place>[])
        : ref.watch(placeSearchProvider(args));

    return Scaffold(
      appBar: AppBar(
        leading: const AppBackButton(),
        // Inherits the AppBar's own title style (18/w600 from the theme), which
        // is the right scale for a search field; the field used to render at
        // Material's 22/w400 app-bar default.
        title: TextField(
          controller: _searchController,
          autofocus: true,
          textInputAction: TextInputAction.search,
          decoration: InputDecoration(
            hintText: widget.hint,
            isDense: true,
            // A bordered box inside an AppBar would fight the bar itself; the
            // hint/cursor colours still come from the theme.
            border: InputBorder.none,
          ),
          onChanged: _onQueryChanged,
        ),
      ),
      body: !hasBias
          ? const AppEmptyState(
              icon: Icons.location_off_outlined,
              message: 'Enable location to search nearby',
              description: 'Turn on location access to find places around you.',
              topSpacing: AppSpacing.xl,
            )
          : placesAsync.when(
              // An empty query resolves to `[]` immediately, so the settled
              // `data` branch — not just the transient loading frame — owns the
              // "Start typing to search" hint. Without this the screen renders a
              // blank list as soon as the provider answers.
              data: (places) => places.isEmpty
                  ? AppEmptyState(
                      icon: _query.isEmpty ? Icons.search : Icons.search_off,
                      message: _query.isEmpty
                          ? 'Start typing to search'
                          : 'No places found',
                      description: _query.isEmpty
                          ? 'Search by name or address.'
                          : 'Try a different name or address.',
                      topSpacing: AppSpacing.xl,
                    )
                  : ListView.separated(
                      itemCount: places.length,
                      separatorBuilder: (_, _) => const Divider(height: 1),
                      itemBuilder: (context, index) {
                        final place = places[index];
                        return _buildPlaceTile(place);
                      },
                    ),
              loading: () => _query.isNotEmpty
                  ? const Center(child: CircularProgressIndicator())
                  : const AppEmptyState(
                      icon: Icons.search,
                      message: 'Start typing to search',
                      description: 'Search by name or address.',
                      topSpacing: AppSpacing.xl,
                    ),
              // A raw `Text('Error: $e')` used to print the transport exception
              // (URL and all) to the rider, with no way to try again.
              error: (e, _) => AppErrorState(
                message: apiErrorMessage(
                  e,
                  'Could not search places. Please try again.',
                ),
                topSpacing: AppSpacing.xl,
                onRetry: () => ref.invalidate(placeSearchProvider(args)),
              ),
            ),
    );
  }

  Widget _buildPlaceTile(Place place) {
    return ListTile(
      leading: const Icon(Icons.location_on_outlined, color: AppColors.muted),
      // A long place name must not overflow the row at a large text scale; the
      // subtitle already clipped while the title did not.
      title: Text(place.name, maxLines: 1, overflow: TextOverflow.ellipsis),
      subtitle: Text(place.address, maxLines: 1, overflow: TextOverflow.ellipsis),
      onTap: () => context.pop(place),
    );
  }
}
