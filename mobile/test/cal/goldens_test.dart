// Market calendar (app): golden PNGs of the home status card and the market
// calendar screen, for the owner to look at, written into the scratch folder
// (never the repo). Local only: never staged or committed. Runs only with
// --update-goldens:
//   flutter test --no-pub --update-goldens test/cal/goldens_test.dart
// The app's own themes with Inter and the Material icons; the backend's real
// answers (fixtures.dart) and a fixed clock.
import 'dart:convert';
import 'dart:io';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/market_hours.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/features/home/widgets/market_status_card.dart';
import 'package:stockvirtue/features/market/screens/market_calendar_screen.dart';

import 'fixtures.dart';

const _out =
    'C:/Users/t20in/AppData/Local/Temp/claude/73a54db374b10e14/ad19e199-2259-45e9-a5ff-71dec2734645/scratchpad/cal-app-goldens/';

Future<ByteData> _font(String path) async =>
    ByteData.sublistView(File(path).readAsBytesSync());

Future<void> _loadFonts() async {
  final inter = FontLoader('Inter');
  for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold']) {
    inter.addFont(
      _font('D:/Projects/StockVirtue/mobile/assets/fonts/Inter-$w.ttf'),
    );
  }
  await inter.load();
  await (FontLoader('MaterialIcons')..addFont(
        _font(
          'C:/flutter/bin/cache/artifacts/material_fonts/materialicons-regular.otf',
        ),
      ))
      .load();
}

DateTime ist(String s) =>
    DateTime.parse('${s.replaceFirst(' ', 'T')}:00+05:30');

MarketCalendar live(String calendar, String status) => MarketCalendar.compose(
  calendar: MarketCalendarPayload.tryParse(jsonDecode(calendar)),
  status: MarketStatusPayload.tryParse(jsonDecode(status)),
  updatedAt: ist('2026-12-01 10:58'),
);

/// [child] on a 390-wide phone [height] tall, at 2x, at [now] IST.
Future<void> _show(
  WidgetTester tester,
  Widget child, {
  required MarketCalendar calendar,
  required String now,
  double height = 200,
  bool light = false,
}) async {
  tester.view.physicalSize = Size(390 * 2, height * 2);
  tester.view.devicePixelRatio = 2;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  bindMarketCalendar(calendar);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [marketClockProvider.overrideWithValue(() => ist(now))],
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: light ? buildLightTheme() : buildDarkTheme(),
        home: child,
      ),
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 50));
}

/// The card as it sits on the home tab, under a section title.
Widget _cardOnHome() => Builder(
  builder: (context) => Scaffold(
    body: SafeArea(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 10),
            child: Text('Home', style: Theme.of(context).textTheme.titleLarge),
          ),
          const MarketStatusCard(),
        ],
      ),
    ),
  ),
);

Future<void> _shot(String name) =>
    expectLater(find.byType(MaterialApp), matchesGoldenFile('$name.png'));

void main() {
  final skip = !autoUpdateGoldenFiles;

  setUpAll(() async {
    if (skip) return;
    await _loadFonts();
    goldenFileComparator = LocalFileComparator(
      Uri.file('${_out}goldens_test.dart'),
    );
  });
  tearDown(resetMarketCalendar);

  testWidgets('card: Muhurat trading on, Sun 8 Nov 2:30 pm, dark', skip: skip, (
    tester,
  ) async {
    await _show(
      tester,
      _cardOnHome(),
      calendar: live(calendarNov04, statusNov08During),
      now: '2026-11-08 14:30',
    );
    await _shot('01_card_special_today_during_dark');
  });

  testWidgets(
    'card: Muhurat trading later today, Sun 8 Nov 1:00 pm, dark',
    skip: skip,
    (tester) async {
      await _show(
        tester,
        _cardOnHome(),
        calendar: live(calendarNov04, statusNov08Before),
        now: '2026-11-08 13:00',
      );
      await _shot('02_card_special_today_before_dark');
    },
  );

  testWidgets('card: upcoming, Wed 4 Nov 11:00 am, dark', skip: skip, (
    tester,
  ) async {
    await _show(
      tester,
      _cardOnHome(),
      calendar: live(calendarNov04, statusNov04),
      now: '2026-11-04 11:00',
    );
    await _shot('03_card_upcoming_dark');
  });

  testWidgets('card: closed tomorrow, Thu 24 Dec 4:00 pm, dark', skip: skip, (
    tester,
  ) async {
    await _show(
      tester,
      _cardOnHome(),
      calendar: live(calendarDec01, statusDec24),
      now: '2026-12-24 16:00',
    );
    await _shot('04_card_closed_tomorrow_dark');
  });

  testWidgets('card: on the holiday, Tue 10 Nov 10:00 am, dark', skip: skip, (
    tester,
  ) async {
    await _show(
      tester,
      _cardOnHome(),
      calendar: live(calendarNov04, statusNov10),
      now: '2026-11-10 10:00',
    );
    await _shot('05_card_holiday_mcx_evening_dark');
  });

  testWidgets('card: Muhurat trading on, light', skip: skip, (tester) async {
    await _show(
      tester,
      _cardOnHome(),
      calendar: live(calendarNov04, statusNov08During),
      now: '2026-11-08 14:30',
      light: true,
    );
    await _shot('06_card_special_today_during_light');
  });

  testWidgets('card: upcoming, light', skip: skip, (tester) async {
    await _show(
      tester,
      _cardOnHome(),
      calendar: live(calendarNov04, statusNov04),
      now: '2026-11-04 11:00',
      light: true,
    );
    await _shot('07_card_upcoming_light');
  });

  testWidgets('calendar screen, Wed 4 Nov, dark', skip: skip, (tester) async {
    await _show(
      tester,
      const MarketCalendarScreen(),
      calendar: live(calendarNov04, statusNov04),
      now: '2026-11-04 11:00',
      height: 1900,
    );
    await _shot('08_calendar_screen_4nov_dark');
  });

  testWidgets('calendar screen on the Muhurat Sunday, light', skip: skip, (
    tester,
  ) async {
    await _show(
      tester,
      const MarketCalendarScreen(),
      calendar: live(calendarNov04, statusNov08During),
      now: '2026-11-08 14:30',
      height: 1900,
      light: true,
    );
    await _shot('09_calendar_screen_muhurat_day_light');
  });

  testWidgets('calendar screen today, Tue 1 Dec, dark', skip: skip, (
    tester,
  ) async {
    await _show(
      tester,
      const MarketCalendarScreen(),
      calendar: live(calendarDec01, statusDec01),
      now: '2026-12-01 11:00',
      height: 1400,
    );
    await _shot('10_calendar_screen_1dec_dark');
  });

  testWidgets('calendar screen offline, nothing saved, dark', skip: skip, (
    tester,
  ) async {
    await _show(
      tester,
      const MarketCalendarScreen(),
      calendar: MarketCalendar.bundled(),
      now: '2026-12-01 11:00',
      height: 1400,
    );
    await _shot('11_calendar_screen_offline_dark');
  });

  testWidgets(
    'calendar screen, what a 390x844 phone shows first, dark',
    skip: skip,
    (tester) async {
      await _show(
        tester,
        const MarketCalendarScreen(),
        calendar: live(calendarNov04, statusNov04),
        now: '2026-11-04 11:00',
        height: 844,
      );
      await _shot('12_calendar_screen_fold_390x844_dark');
    },
  );
}
