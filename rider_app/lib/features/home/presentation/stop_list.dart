import 'package:flutter/material.dart';
import 'package:ride_hailing_shared/ride_hailing_shared.dart';

import '../model/place.dart';

/// Reorders [stops] in place using the indices `ReorderableListView` reports to
/// [ReorderableListView.onReorderItem].
///
/// `onReorderItem` already adjusts `newIndex` for the item removed at
/// `oldIndex` (Flutter decrements it on a downward move), so the insert index is
/// final and must **not** be adjusted again here. Keeping the mutation in this
/// function (rather than inline in the screen) makes the order semantics
/// testable without driving a drag gesture.
void applyStopReorder(List<Place> stops, int oldIndex, int newIndex) {
  if (oldIndex < 0 ||
      oldIndex >= stops.length ||
      newIndex < 0 ||
      newIndex >= stops.length ||
      oldIndex == newIndex) {
    return;
  }
  final item = stops.removeAt(oldIndex);
  stops.insert(newIndex, item);
}

/// The ordered intermediate-stop editor on Home.
///
/// Order in [stops] **is** the itinerary: the client never sends a `sequence`,
/// and the final destination stays a separate top-level field. The widget only
/// reports intent — the parent owns the list and calls [applyStopReorder].
class StopList extends StatelessWidget {
  const StopList({
    super.key,
    required this.stops,
    required this.onAdd,
    required this.onRemove,
    required this.onReorder,
  });

  final List<Place> stops;
  final VoidCallback onAdd;
  final ValueChanged<int> onRemove;
  final void Function(int oldIndex, int newIndex) onReorder;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (stops.isNotEmpty)
          ReorderableListView.builder(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            buildDefaultDragHandles: false,
            itemCount: stops.length,
            onReorderItem: onReorder,
            itemBuilder: (context, index) {
              final stop = stops[index];
              final label = stop.name.isNotEmpty ? stop.name : stop.address;
              return AppListTile(
                key: ObjectKey(stop),
                dense: true,
                contentPadding: EdgeInsets.zero,
                // The drag handle is the only way to reorder a stop, and a bare
                // 24 dp icon is a small target for a thumb: the listener wraps a
                // 48 dp box, so the grab area matches the row's height.
                leading: ReorderableDragStartListener(
                  index: index,
                  child: const SizedBox(
                    width: 48,
                    height: 48,
                    child: Icon(Icons.drag_handle),
                  ),
                ),
                title: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                trailing: IconButton(
                  icon: const Icon(Icons.close),
                  tooltip: 'Remove stop',
                  onPressed: () => onRemove(index),
                ),
              );
            },
          ),
        Align(
          alignment: Alignment.centerLeft,
          child: AppButton(
            key: const ValueKey<String>('add-stop-button'),
            label: 'Add stop',
            variant: AppButtonVariant.text,
            icon: Icons.add,
            onPressed: onAdd,
          ),
        ),
      ],
    );
  }
}
