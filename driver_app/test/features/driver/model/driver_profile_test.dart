import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:driver_app/features/driver/model/driver_profile.dart';

/// `rating_summary` is a JSONB column on the backend that the Go model scans
/// into a `string`, so the app receives its JSON *text*
/// (`{"average":5,"count":2}` — see `internal/model/user.go` and
/// `driver_app/test/core/auth/auth_provider_test.dart`). These cases pin the
/// tolerant parse; a regression here is what printed the whole object into the
/// profile header and the sidebar.
void main() {
  DriverProfile parse(Object? summary) => DriverProfile.fromJson({
        'user_id': 'd1',
        'first_name': 'Ada',
        'last_name': 'Lovelace',
        'rating_summary': summary,
      });

  test('parses the JSONB text the API actually sends', () {
    final driver = parse('{"average":4.8,"count":12}');

    expect(driver.ratingAverage, 4.8);
    expect(driver.ratingCount, 12);
  });

  test('parses a decoded JSON object, for the day the API stops stringifying',
      () {
    final driver = parse(const {'average': 5, 'count': 2});

    expect(driver.ratingAverage, 5.0);
    expect(driver.ratingCount, 2);
  });

  test('tolerates a bare numeric string, the documented contract shape', () {
    final driver = parse('4.9');

    expect(driver.ratingAverage, 4.9);
    expect(driver.ratingCount, isNull);
  });

  test('the DB default is an unrated driver, not a zero-rated one', () {
    final driver = parse('{"average":0.0,"count":0}');

    expect(driver.ratingAverage, 0.0);
    expect(driver.ratingCount, 0);
  });

  test('empty, absent and unparseable summaries stay empty', () {
    for (final raw in <Object?>['', null, '   ', 'not json', '{oops']) {
      final driver = parse(raw);

      expect(driver.ratingAverage, isNull, reason: 'raw: $raw');
      expect(driver.ratingCount, isNull, reason: 'raw: $raw');
      expect(driver.ratingSummary, isNotNull);
    }
  });

  test('the raw field is kept for diagnostics', () {
    const raw = '{"average":4.8,"count":12}';

    // Round-trip: the raw text is still what the server sent, even though the
    // parse is what the UI reads.
    expect(parse(raw).ratingSummary, raw);
    expect(jsonDecode(parse(raw).ratingSummary), isA<Map<String, dynamic>>());
  });
}
