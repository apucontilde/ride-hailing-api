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
    final placesAsync = (lat == null || lng == null)
        ? const AsyncValue<List<Place>>.data(<Place>[])
        : ref.watch(placeSearchProvider(
            PlaceSearchArgs(query: _query, lat: lat, lng: lng)));

    return Scaffold(
      appBar: AppBar(
        leading: const AppBackButton(),
        title: TextField(
          controller: _searchController,
          autofocus: true,
          decoration: InputDecoration(
            hintText: widget.hint,
            border: InputBorder.none,
          ),
          onChanged: _onQueryChanged,
        ),
      ),
      body: (lat == null || lng == null)
          ? const Center(child: Text('Enable location to search nearby'))
          : placesAsync.when(
              // An empty query resolves to `[]` immediately, so the settled
              // `data` branch — not just the transient loading frame — owns the
              // "Start typing to search" hint. Without this the screen renders a
              // blank list as soon as the provider answers.
              data: (places) => places.isEmpty
                  ? Center(
                      child: Text(
                        _query.isEmpty
                            ? 'Start typing to search'
                            : 'No places found',
                      ),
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
                  : const Center(child: Text('Start typing to search')),
              error: (e, _) => Center(child: Text('Error: $e')),
            ),
    );
  }

  Widget _buildPlaceTile(Place place) {
    return ListTile(
      leading: const Icon(Icons.location_on_outlined, color: AppColors.muted),
      title: Text(place.name),
      subtitle: Text(place.address, maxLines: 1, overflow: TextOverflow.ellipsis),
      onTap: () => context.pop(place),
    );
  }
}
