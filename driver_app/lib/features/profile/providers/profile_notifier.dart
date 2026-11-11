import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../../core/api/api_exceptions.dart';
import '../../../core/api/endpoints.dart';
import '../../../core/auth/auth_provider.dart';
import '../../driver/model/driver_profile.dart';

/// Editable profile state backed by `GET/PUT /driver/me`.
class ProfileState {
  final DriverProfile? driver;
  final bool saving;
  final String? error;

  const ProfileState({this.driver, this.saving = false, this.error});

  ProfileState copyWith({
    DriverProfile? driver,
    bool? saving,
    String? error,
  }) {
    return ProfileState(
      driver: driver ?? this.driver,
      saving: saving ?? this.saving,
      error: error,
    );
  }
}

/// Reads the profile the auth bootstrap already cached from `GET /driver/me`
/// and persists `PUT /driver/me` edits, replacing both the local state and the
/// shared `driverProfileProvider` cache on success.
class ProfileNotifier extends StateNotifier<ProfileState> {
  final Ref _ref;

  ProfileNotifier(this._ref)
      : super(ProfileState(driver: _ref.read(driverProfileProvider)));

  /// Convenience label for the driver's rating.
  ///
  /// Reads the parsed [DriverProfile.ratingAverage]/[DriverProfile.ratingCount]
  /// rather than the raw field: `rating_summary` arrives as JSONB text
  /// (`{"average": 4.8, "count": 12}`), and the previous `'★ $raw'` printed that
  /// whole object into the profile header and the sidebar. No ratings, or an
  /// average of zero, is `New driver` — never `★ 0.0`.
  String get ratingSummaryLabel {
    final driver = state.driver;
    final average = driver?.ratingAverage;
    if (average == null || average <= 0) return 'New driver';
    final count = driver?.ratingCount;
    if (count == null) return '★ ${average.toStringAsFixed(1)}';
    if (count <= 0) return 'New driver';
    final trips = count == 1 ? '1 trip' : '$count trips';
    return '★ ${average.toStringAsFixed(1)} · $trips';
  }

  /// Re-syncs with the profile cached by the authenticated session.
  void refresh() {
    final driver = _ref.read(driverProfileProvider);
    if (driver != null) {
      state = state.copyWith(driver: driver, error: null);
    }
  }

  /// Sends only the fields that were provided. Returns `false` (keeping the
  /// old profile) on failure and surfaces the message via [ProfileState.error].
  ///
  /// No `phone`: `PUT /driver/me` binds only `first_name`/`last_name`/
  /// `photo_url` (`internal/handler/driver.go` `updateDriverRequest`), so a
  /// posted `phone` is dropped server-side — sending it would look like a save
  /// that silently did nothing.
  Future<bool> updateProfile({
    String? firstName,
    String? lastName,
  }) async {
    state = state.copyWith(saving: true, error: null);
    try {
      final body = <String, dynamic>{
        if (firstName != null && firstName.trim().isNotEmpty)
          'first_name': firstName.trim(),
        if (lastName != null && lastName.trim().isNotEmpty)
          'last_name': lastName.trim(),
      };
      final response = await _ref
          .read(apiClientProvider)
          .dio
          .put(ApiEndpoints.driverMe, data: body);
      final data = response.data as Map<String, dynamic>;
      final driverMap = data['driver'] as Map<String, dynamic>?;
      if (driverMap == null) {
        state = state.copyWith(
          saving: false,
          error: 'Unexpected server response. Please try again.',
        );
        return false;
      }
      final driver = DriverProfile.fromJson(driverMap);
      _ref.read(driverProfileProvider.notifier).state = driver;
      state = ProfileState(driver: driver);
      return true;
    } on DioException catch (e) {
      final message = e.error is ApiException
          ? (e.error as ApiException).message
          : (e.message ?? 'Could not save your profile. Please try again.');
      state = state.copyWith(saving: false, error: message);
      return false;
    } catch (_) {
      state = state.copyWith(
        saving: false,
        error: 'Could not save your profile. Please try again.',
      );
      return false;
    }
  }
}

final profileNotifierProvider =
    StateNotifierProvider<ProfileNotifier, ProfileState>((ref) {
  return ProfileNotifier(ref);
});