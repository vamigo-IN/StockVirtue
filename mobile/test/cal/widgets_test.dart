// Market calendar (app): the home status card, the calendar screen and the
// profile tile, on the backend's real answers. Local only: never staged or
// committed.
//   flutter test --no-pub test/cal/widgets_test.dart
import 'dart:convert';

import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/market_hours.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/features/home/widgets/market_status_card.dart';
import 'package:stockvirtue/features/market/market_calendar_text.dart';
import 'package:stockvirtue/features/market/screens/market_calendar_screen.dart';
import 'package:stockvirtue/features/profile/screens/_profile_tiles_extra.dart';

import 'fixtures.dart';

/// [s] as the widgets print it, times held to their am/pm.
Finder findText(String s) => find.text(keepTimesTogether(s));

DateTime ist(String s) =>
    DateTime.parse('${s.replaceFirst(' ', 'T')}:00+05:30');

MarketCalendar live(String calendar, String status) => MarketCalendar.compose(
  calendar: MarketCalendarPayload.tryParse(jsonDecode(calendar)),
  status: MarketStatusPayload.tryParse(jsonDecode(status)),
);

Future<void> pump(
  WidgetTester tester,
  Widget child, {
  required MarketCalendar calendar,
  required String now,
}) async {
  tester.view.physicalSize = const Size(390, 2400);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  bindMarketCalendar(calendar);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [marketClockProvider.overrideWithValue(() => ist(now))],
      child: MaterialApp(
        theme: buildDarkTheme(),
        home: Scaffold(
          body: SafeArea(
            child: Column(children: [const SizedBox(height: 12), child]),
          ),
        ),
      ),
    ),
  );
  await tester.pump();
}

void main() {
  tearDown(resetMarketCalendar);

  group('home market status card', () {
    testWidgets('on the day: the special session and its real times', (
      tester,
    ) async {
      await pump(
        tester,
        const MarketStatusCard(),
        calendar: live(calendarNov04, statusNov08During),
        now: '2026-11-08 14:30',
      );
      expect(find.textContaining('Market open'), findsOneWidget);
      expect(findText('Closes in 1h 0m · at 3:30 pm'), findsOneWidget);
      expect(
        findText('Special session today: Muhurat trading, 2:20–3:30 pm'),
        findsOneWidget,
      );
    });

    testWidgets('in the week before: "Upcoming: Muhurat trading, Sun 8 Nov"', (
      tester,
    ) async {
      await pump(
        tester,
        const MarketStatusCard(),
        calendar: live(calendarNov04, statusNov04),
        now: '2026-11-04 11:00',
      );
      expect(findText('Upcoming: Muhurat trading, Sun 8 Nov'), findsOneWidget);
    });

    testWidgets('the day before a holiday, with MCX trading on', (
      tester,
    ) async {
      await pump(
        tester,
        const MarketStatusCard(),
        calendar: live(calendarDec01, statusDec24),
        now: '2026-12-24 16:00',
      );
      expect(find.textContaining('Market closed'), findsOneWidget);
      expect(findText('Opens Mon 28 Dec at 9:15 am'), findsOneWidget);
      expect(findText('MCX commodities open till 11:30 pm'), findsOneWidget);
      expect(findText('Markets closed tomorrow: Christmas'), findsOneWidget);
    });

    testWidgets('an ordinary day has no note', (tester) async {
      await pump(
        tester,
        const MarketStatusCard(),
        calendar: live(calendarDec01, statusDec01),
        now: '2026-12-01 11:00',
      );
      expect(find.textContaining('Market open'), findsOneWidget);
      expect(find.textContaining('Special session'), findsNothing);
      expect(find.textContaining('Markets closed'), findsNothing);
      expect(find.textContaining('Upcoming'), findsNothing);
    });

    testWidgets('redraws when a new calendar arrives', (tester) async {
      await pump(
        tester,
        const MarketStatusCard(),
        calendar: MarketCalendar.bundled(),
        now: '2026-11-04 11:00',
      );
      // The bundled list knows no Muhurat trading.
      expect(find.textContaining('Upcoming'), findsNothing);
      final container = ProviderScope.containerOf(
        tester.element(find.byType(MarketStatusCard)),
      );
      container
          .read(marketCalendarProvider.notifier)
          .publish(live(calendarNov04, statusNov04));
      await tester.pump();
      expect(findText('Upcoming: Muhurat trading, Sun 8 Nov'), findsOneWidget);
    });

    testWidgets('tapping it opens the market calendar', (tester) async {
      await pump(
        tester,
        const MarketStatusCard(),
        calendar: live(calendarNov04, statusNov04),
        now: '2026-11-04 11:00',
      );
      await tester.tap(find.byType(MarketStatusCard));
      await tester.pumpAndSettle();
      expect(find.byType(MarketCalendarScreen), findsOneWidget);
      expect(findText('Market calendar'), findsOneWidget);
    });
  });

  group('market calendar screen', () {
    testWidgets('regular hours per segment and the events by month', (
      tester,
    ) async {
      await pump(
        tester,
        const Expanded(child: MarketCalendarScreen()),
        calendar: live(calendarNov04, statusNov04),
        now: '2026-11-04 11:00',
      );
      // Right now.
      expect(findText('Right now'), findsOneWidget);
      expect(findText('till 3:30 pm'), findsOneWidget);
      expect(findText('till 3:40 pm'), findsOneWidget);
      // Regular hours.
      expect(findText('Regular hours'), findsOneWidget);
      expect(findText('9:15 am–3:30 pm'), findsOneWidget);
      expect(findText('9:15 am–3:40 pm'), findsOneWidget);
      expect(findText('9:00 am–5:00 pm'), findsOneWidget);
      expect(findText('Morning 9:00 am–5:00 pm'), findsOneWidget);
      expect(findText('Evening 5:00–11:30 pm'), findsOneWidget);
      expect(findText('Pre-open 9:00–9:15 am'), findsNWidgets(2));
      // Months and events.
      expect(findText('NOVEMBER 2026'), findsOneWidget);
      expect(findText('DECEMBER 2026'), findsOneWidget);
      expect(findText('Muhurat trading'), findsOneWidget);
      expect(findText('Equity, Currency: 2:20–3:30 pm'), findsOneWidget);
      expect(findText('F&O: 2:20–3:40 pm'), findsOneWidget);
      expect(findText('MCX: Timings to be announced'), findsOneWidget);
      // 10 Nov and 24 Nov: equity, F&O and currency shut; MCX keeps its
      // evening session.
      expect(findText('Equity, F&O, Currency: Closed'), findsNWidgets(2));
      expect(
        findText('MCX: Evening session only, 5:00–11:30 pm'),
        findsNWidgets(2),
      );
      expect(findText('Christmas'), findsOneWidget);
      expect(findText('All markets closed'), findsOneWidget);
      expect(
        find.textContaining('Source: NSE trading holidays'),
        findsOneWidget,
      );
      expect(findText('Offline'), findsNothing);
    });

    testWidgets('offline: says so, and lists the bundled holidays', (
      tester,
    ) async {
      await pump(
        tester,
        const Expanded(child: MarketCalendarScreen()),
        calendar: MarketCalendar.bundled(),
        now: '2026-12-01 11:00',
      );
      expect(findText('Offline'), findsOneWidget);
      expect(findText('Christmas'), findsOneWidget);
      expect(findText('All markets closed'), findsOneWidget);
      expect(findText('9:15 am–3:30 pm'), findsOneWidget);
    });
  });

  testWidgets('profile tile names the next event and opens the calendar', (
    tester,
  ) async {
    await pump(
      tester,
      const Padding(padding: EdgeInsets.all(16), child: MarketCalendarTile()),
      calendar: live(calendarNov04, statusNov04),
      now: '2026-11-04 11:00',
    );
    expect(findText('Market calendar'), findsOneWidget);
    expect(findText('Next: Muhurat trading, Sun 8 Nov'), findsOneWidget);
    await tester.tap(find.byType(MarketCalendarTile));
    await tester.pumpAndSettle();
    expect(find.byType(MarketCalendarScreen), findsOneWidget);
  });
}
