import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:ride_hailing_shared/ride_hailing_shared.dart';
import '../../../core/auth/auth_provider.dart';
import '../../navigation/driver_nav_items.dart';
import '../providers/profile_notifier.dart';

/// Driver profile (US-D3): live `GET /driver/me` data, edit form persisting
/// via `PUT /driver/me`, and tiles into the vehicle/documents screen (its
/// details/save half gated behind `ApiConfig.vehicleFeatureEnabled`, the row
/// itself not), ride history (plan 05) and settings.
///
/// The header, the form and the menu card are the shared widgets, so this screen
/// is left owning exactly three things: the `'Driver'` display-name fallback, the
/// `onboardingStatus` chip copy, and the rating label.
class ProfileScreen extends ConsumerStatefulWidget {
  const ProfileScreen({super.key});

  @override
  ConsumerState<ProfileScreen> createState() => _ProfileScreenState();
}

class _ProfileScreenState extends ConsumerState<ProfileScreen> {
  Future<void> _save({
    required String firstName,
    required String lastName,
    String? phone,
  }) async {
    // The shared form has already validated and trimmed. `phone` is ignored on
    // purpose: `PUT /driver/me` binds only `first_name`/`last_name`/`photo_url`
    // (`internal/handler/driver.go`), so the driver's form hides that field
    // (`showPhone: false`) and there is nothing to send.
    final ok = await ref
        .read(profileNotifierProvider.notifier)
        .updateProfile(firstName: firstName, lastName: lastName);
    if (!mounted) return;
    if (ok) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Profile saved')));
    } else {
      FocusScope.of(context).unfocus();
    }
  }

  /// Re-reads `GET /driver/me` and re-syncs the two caches the screen reads.
  ///
  /// `AuthNotifier.refreshProfile()` was written for exactly this and had no
  /// caller, so a profile changed elsewhere (or a failed launch fetch) could
  /// only be fixed by signing out and back in.
  Future<void> _refresh() async {
    await ref.read(authProvider.notifier).refreshProfile();
    if (!mounted) return;
    ref.read(profileNotifierProvider.notifier).refresh();
  }

  @override
  Widget build(BuildContext context) {
    final profile = ref.watch(profileNotifierProvider);
    final driver = profile.driver;
    final ratingLabel = ref
        .read(profileNotifierProvider.notifier)
        .ratingSummaryLabel;

    // Body-only: `DriverShell` owns the Scaffold and AppBar for every
    // top-level section, so this screen must not build a second one.
    if (driver == null) {
      return const Center(child: CircularProgressIndicator());
    }
    return RefreshIndicator(
      onRefresh: _refresh,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(24),
        children: [
          AppProfileHeader(
            // The `'Driver'` fallback stays app-side so the shared widget
            // never invents a label. An empty `fullName` still reaches
            // here if onboarding's non-fatal name save failed, so the
            // fallback stays the edge-case guard rather than dead code —
            // and no `initials:` argument is needed: the shared rule
            // derives `'D'` from `'Driver'` on its own.
            displayName: driver.fullName.isEmpty ? 'Driver' : driver.fullName,
            photoUrl: driver.photoUrl,
            statusColor: driver.isOnline ? AppColors.success : AppColors.muted,
            statusLabel: driver.status,
            statusChipLabel: driver.onboardingStatus.isEmpty
                ? 'Onboarding pending'
                : driver.onboardingStatus,
            ratingLabel: ratingLabel,
          ),
          const SizedBox(height: 24),
          AppProfileForm(
            firstName: driver.firstName,
            lastName: driver.lastName,
            // The phone field is hidden, not seeded: `PUT /driver/me` drops a
            // posted `phone` entirely, so showing the field would take input and
            // silently discard it on save.
            showPhone: false,
            isSaving: profile.saving,
            errorText: profile.error,
            onSave: _save,
          ),
          const SizedBox(height: 8),
          // Fed from the same list the sidebar reads, minus `profile`,
          // which is the page this card sits on. The vehicle row is
          // unconditional in that list (driver known bug #6): it routes
          // to `/vehicle`, whose details/save surface stays gated on
          // `ApiConfig.vehicleFeatureEnabled` and renders a coming-soon
          // preview while the backend endpoints are stubs — so the row
          // existing and the screen being able to save are deliberately
          // separate decisions.
          AppNavLinkCard(
            items: buildDriverNavItems()
                .where((item) => item.destination != AppNavDestination.profile)
                .toList(),
            // `go`, not `push`: these are top-level sections, and an imperative
            // push would leave the shell's title showing `/profile` while the
            // body rendered the new section.
            onItemSelected: (item) => context.go(item.route),
          ),
        ],
      ),
    );
  }
}
