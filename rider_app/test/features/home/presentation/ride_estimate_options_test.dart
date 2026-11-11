import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:ride_hailing_shared/ride_hailing_shared.dart';
import 'package:rider_app/features/home/model/ride_estimate.dart';
import 'package:rider_app/features/home/presentation/ride_estimate_options.dart';

/// The one price tier card on Home (migrated from the deleted
/// `ride_estimate_sheet_test.dart` — the modal sheet is gone, the card is the
/// booking surface).
void main() {
  Widget wrap(Widget child) => MaterialApp(
        theme: AppTheme.light,
        home: Scaffold(body: SingleChildScrollView(child: child)),
      );

  RideEstimate estimate({
    String vehicleType = 'sedan',
    double baseFare = 2.5,
    double distanceFare = 4.0,
    double timeFare = 1.1,
    double surgeMultiplier = 1.0,
    double demandMultiplier = 1.0,
    double supplyMultiplier = 1.0,
    double total = 8.5,
    String currency = 'USD',
    double gradeUpliftPct = 0,
    bool isEstimate = false,
    List<RideEstimateLeg> legs = const [],
  }) =>
      RideEstimate(
        vehicleType: vehicleType,
        baseFare: baseFare,
        distanceFare: distanceFare,
        timeFare: timeFare,
        surgeMultiplier: surgeMultiplier,
        demandMultiplier: demandMultiplier,
        supplyMultiplier: supplyMultiplier,
        total: total,
        currency: currency,
        gradeUpliftPct: gradeUpliftPct,
        isEstimate: isEstimate,
        legs: legs,
      );

  RideEstimateOptionCard card(
    RideEstimate value, {
    bool selected = false,
    VoidCallback? onTap,
  }) =>
      RideEstimateOptionCard(
        estimate: value,
        selected: selected,
        onTap: onTap ?? () {},
      );

  testWidgets('an unselected card shows the tier summary and no breakdown', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(wrap(card(estimate())));

    // Identity the rider compares across tiers: icon, label, capacity, total.
    expect(find.byIcon(Icons.directions_car), findsOneWidget);
    expect(find.text('Sedan'), findsOneWidget);
    expect(find.text('4 passengers'), findsOneWidget);
    expect(find.text('USD8.50'), findsOneWidget);

    // The breakdown is the selected card's alone.
    expect(find.text('Base fare'), findsNothing);
    expect(find.text('Distance fare'), findsNothing);
    expect(find.text('Conditions multiplier'), findsNothing);
    expect(find.text('Total'), findsNothing);
  });

  testWidgets('a selected card expands the full breakdown', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(wrap(card(estimate(), selected: true)));

    expect(find.text('Base fare'), findsOneWidget);
    expect(find.text('USD2.50'), findsOneWidget);
    expect(find.text('Distance fare'), findsOneWidget);
    expect(find.text('USD4.00'), findsOneWidget);
    expect(find.text('Time fare'), findsOneWidget);
    expect(find.text('USD1.10'), findsOneWidget);
    expect(find.text('Conditions multiplier'), findsOneWidget);
    // The API's once-per-trip multiplier is shown verbatim.
    expect(find.text('×1.00'), findsOneWidget);
    expect(find.text('Total'), findsOneWidget);
    // Header total + the Total row both render the authoritative amount.
    expect(find.text('USD8.50'), findsNWidgets(2));
    // No note when the factors are neutral (see the dedicated cases below).
    expect(find.textContaining('climb +'), findsNothing);
    expect(find.textContaining('demand '), findsNothing);
    expect(find.text('Trip legs'), findsNothing);
  });

  testWidgets(
    'is_estimate renders the straight-line caption; a road-routed fare does not',
    (WidgetTester tester) async {
      await tester.pumpWidget(
        wrap(card(estimate(isEstimate: true), selected: true)),
      );

      expect(
        find.text('Estimated fare — not fully road-routed'),
        findsOneWidget,
      );

      // Negative control: a road-routed quote must never claim to be an
      // estimate (the caption is the rider's only honesty signal here).
      await tester.pumpWidget(wrap(card(estimate(), selected: true)));

      expect(
        find.text('Estimated fare — not fully road-routed'),
        findsNothing,
      );
    },
  );

  testWidgets('the climb note appears only for a non-zero grade uplift', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      wrap(card(estimate(gradeUpliftPct: 0.05), selected: true)),
    );

    expect(find.text('climb +5.0%'), findsOneWidget);

    await tester.pumpWidget(wrap(card(estimate(), selected: true)));

    expect(find.textContaining('climb +'), findsNothing);
  });

  testWidgets('the demand x supply note appears only when a factor is not 1', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      wrap(
        card(
          estimate(
            surgeMultiplier: 1.8,
            demandMultiplier: 1.5,
            supplyMultiplier: 1.2,
          ),
          selected: true,
        ),
      ),
    );

    // The conditions multiplier is the product; the note shows its inputs.
    expect(find.text('×1.80'), findsOneWidget);
    expect(find.text('demand 1.50 × supply 1.20'), findsOneWidget);

    // Negative control: both neutral factors add no note.
    await tester.pumpWidget(wrap(card(estimate(), selected: true)));

    expect(find.textContaining('demand '), findsNothing);
  });

  testWidgets('multi-leg itineraries list every leg and the single leg does not', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      wrap(
        card(
          estimate(
            legs: const [
              RideEstimateLeg(
                distanceM: 1650,
                durationS: 150,
                distanceFare: 2.47,
                timeFare: 0.60,
              ),
              RideEstimateLeg(
                distanceM: 820,
                durationS: 75,
                distanceFare: 1.24,
                timeFare: 0.30,
              ),
            ],
          ),
          selected: true,
        ),
      ),
    );

    expect(find.text('Trip legs'), findsOneWidget);
    expect(find.text('Leg 1'), findsOneWidget);
    expect(find.text('Leg 2'), findsOneWidget);
    // Informational distance/duration only — never a per-leg money total the
    // rider could sum (the trip total stays authoritative).
    expect(find.text('1.6 km · ~3 min'), findsOneWidget);
    expect(find.text('0.8 km · ~1 min'), findsOneWidget);

    // A single pickup→dropoff estimate renders no leg section at all.
    await tester.pumpWidget(
      wrap(
        card(
          estimate(
            legs: const [
              RideEstimateLeg(distanceM: 1650, durationS: 150),
            ],
          ),
          selected: true,
        ),
      ),
    );

    expect(find.text('Trip legs'), findsNothing);
    expect(find.text('Leg 1'), findsNothing);
  });

  testWidgets('luxury renders as Luxury with 4 passengers (bug #32)', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      wrap(card(estimate(vehicleType: 'luxury', total: 19.8))),
    );

    expect(find.text('Luxury'), findsOneWidget);
    expect(find.text('luxury'), findsNothing, reason: 'never the raw API class');
    expect(find.text('4 passengers'), findsOneWidget);
    expect(find.text('USD19.80'), findsOneWidget);
  });

  testWidgets('the API currency prefixes every amount', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      wrap(
        card(
          estimate(currency: 'CRC', baseFare: 1000, total: 5000),
          selected: true,
        ),
      ),
    );

    expect(find.text('CRC5000.00'), findsNWidgets(2));
    expect(find.text('CRC1000.00'), findsOneWidget);

    // An absent currency renders the bare amount instead of inventing one.
    await tester.pumpWidget(wrap(card(estimate(currency: ''), selected: true)));

    expect(find.text('8.50'), findsNWidgets(2));
  });

  testWidgets('tapping the card reports the selection', (
    WidgetTester tester,
  ) async {
    var taps = 0;
    await tester.pumpWidget(
      wrap(card(estimate(vehicleType: 'suv'), onTap: () => taps++)),
    );

    await tester.tap(find.byType(RideEstimateOptionCard));
    await tester.pump();

    expect(taps, 1);
  });

  testWidgets('only the selected card expands its breakdown', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(
      wrap(
        Column(
          children: [
            card(estimate(), selected: true),
            card(estimate(vehicleType: 'suv', total: 12.4)),
          ],
        ),
      ),
    );

    expect(find.byType(RideEstimateOptionCard), findsNWidgets(2));
    // One breakdown belongs to the selected sedan; the unselected SUV keeps
    // its summary only.
    expect(find.text('Base fare'), findsOneWidget);
    expect(find.text('USD8.50'), findsNWidgets(2));
    expect(find.text('USD12.40'), findsOneWidget);
  });
}