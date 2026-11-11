import 'dart:convert';

/// Driver profile as returned by `GET /api/v1/driver/me` (the `driver` object).
///
/// Field set follows `internal/model/user.go` `Driver` struct:
/// `user_id, first_name, last_name, photo_url, status, onboarding_status,
/// rating_summary, created_at, updated_at`.
class DriverProfile {
  final String userId;
  final String firstName;
  final String lastName;
  final String? photoUrl;
  final String status;
  final String onboardingStatus;

  /// `rating_summary` exactly as the API sent it.
  ///
  /// The column is JSONB (`{"average": 0.0, "count": 0}`) but the Go model
  /// scans it into a `string`, so the wire value is that object's JSON text and
  /// cannot be rendered as-is — the profile header used to print the whole
  /// object verbatim. [ratingAverage]/[ratingCount] are the parsed form; this
  /// raw field stays for round-tripping and diagnostics.
  final String ratingSummary;

  /// The average score behind [ratingSummary], or `null` when unrated.
  final double? ratingAverage;

  /// How many ratings [ratingAverage] is computed from; `null` when the wire
  /// shape carried no count.
  final int? ratingCount;

  const DriverProfile({
    this.userId = '',
    this.firstName = '',
    this.lastName = '',
    this.photoUrl,
    this.status = 'offline',
    this.onboardingStatus = '',
    this.ratingSummary = '',
    this.ratingAverage,
    this.ratingCount,
  });

  factory DriverProfile.fromJson(Map<String, dynamic> json) {
    final summary = _parseRatingSummary(json['rating_summary']);
    return DriverProfile(
      userId: json['user_id'] as String? ?? '',
      firstName: json['first_name'] as String? ?? '',
      lastName: json['last_name'] as String? ?? '',
      photoUrl: json['photo_url'] as String?,
      status: json['status'] as String? ?? 'offline',
      onboardingStatus: json['onboarding_status'] as String? ?? '',
      ratingSummary: json['rating_summary']?.toString() ?? '',
      ratingAverage: summary.average,
      ratingCount: summary.count,
    );
  }

  String get fullName => '$firstName $lastName'.trim();

  bool get isOnline => status == 'online';
}

/// Normalises the shapes `rating_summary` has shipped as into one pair:
///
/// 1. the object the column really holds, whether it arrives decoded as a `Map`
///    or as its JSON text (today's actual wire value, because the Go field is a
///    `string`);
/// 2. a bare numeric string (`4.8`), the shape the API contract describes;
/// 3. empty / absent / unparseable — "no rating yet", never a guess.
({double? average, int? count}) _parseRatingSummary(Object? raw) {
  if (raw is Map) {
    return (average: _asDouble(raw['average']), count: _asInt(raw['count']));
  }
  final text = raw?.toString().trim() ?? '';
  if (text.isEmpty) return (average: null, count: null);
  if (text.startsWith('{')) {
    try {
      final decoded = jsonDecode(text);
      if (decoded is Map) {
        return (
          average: _asDouble(decoded['average']),
          count: _asInt(decoded['count']),
        );
      }
    } on FormatException {
      // Not JSON after all: fall through to the bare-number path.
    }
  }
  return (average: double.tryParse(text), count: null);
}

double? _asDouble(Object? value) => switch (value) {
      num() => value.toDouble(),
      String() => double.tryParse(value.trim()),
      _ => null,
    };

int? _asInt(Object? value) => switch (value) {
      num() => value.toInt(),
      String() => int.tryParse(value.trim()),
      _ => null,
    };
