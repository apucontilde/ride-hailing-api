import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/ride/ride_state_notifier.dart';
import 'offer_sheet.dart';

/// Presents the offer sheet and enters `/trip` from *any* section.
///
/// Both latches used to live in `HomeScreen.build`, but a `ShellRoute` builds
/// only the matched section: a driver parked on `/profile`, `/rides-history`,
/// `/settings` or `/vehicle` never saw an incoming `ride.offer` — it expired
/// silently after its 30 s window — and an accept made from there never pushed
/// `/trip`. Mounted by `DriverShell`, this widget is alive for all five
/// sections and stays mounted under the pushed `/trip` and `/safety`.
class OfferListener extends ConsumerStatefulWidget {
  const OfferListener({super.key, required this.child});

  /// The shell's chrome (Scaffold + drawer). Rendered untouched.
  final Widget child;

  @override
  ConsumerState<OfferListener> createState() => _OfferListenerState();
}

class _OfferListenerState extends ConsumerState<OfferListener> {
  /// Id of the offer whose sheet has already been presented.
  ///
  /// Keyed to the ride id rather than a bare bool so the latch releases itself
  /// when the offer is withdrawn (declined, timed out, or replaced): a driver
  /// who missed the first offer would otherwise be permanently shielded from
  /// the second one by a flag for a sheet that is not on screen.
  String? _offerLatch;

  /// Whether the held ride has already been pushed onto `/trip`.
  ///
  /// Resets when the ride is cleared, so the next ride pushes once again — and
  /// a mid-trip back-out to Home does not bounce the driver straight back in.
  bool _tripPushed = false;

  @override
  Widget build(BuildContext context) {
    final rideState = ref.watch(rideStateProvider);
    final offerId = rideState.offeredRideId;
    final heldRide = rideState.currentRide;

    // Suppressed while a ride is held: dispatch does not exclude a driver who
    // already has one (`internal/repository/geo_repo.go` filters only
    // `status='online'` and freshness), and the accept path has no
    // offer-channel check — so presenting here could double-book the driver and
    // would stack a sheet over `/trip`. The parked offer still expires on the
    // server's own 30 s window, and if it is still live when the ride ends the
    // sheet presents then.
    if (offerId != null && offerId != _offerLatch && heldRide == null) {
      _offerLatch = offerId;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        showModalBottomSheet(
          context: context,
          isScrollControlled: true,
          // A live offer must only end on an explicit Accept/Decline (or the
          // in-sheet Dismiss on expiry) — never a scrim tap or a drag-down.
          isDismissible: false,
          enableDrag: false,
          builder: (context) => const OfferSheet(),
        );
      });
    } else if (offerId == null) {
      // Withdrawn or expired: let the next offer through.
      _offerLatch = null;
    }

    if (heldRide == null) {
      _tripPushed = false;
    } else if (!_tripPushed) {
      _tripPushed = true;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) context.push('/trip');
      });
    }

    return widget.child;
  }
}
