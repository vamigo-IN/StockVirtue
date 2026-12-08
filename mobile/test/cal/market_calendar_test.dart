// Market calendar (app): the open/closed logic, on the backend's real
// answers (fixtures.dart). Local only: never staged or committed.
//   flutter test --no-pub test/cal/market_calendar_test.dart
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/market_hours.dart';
import 'package:stockvirtue/features/market/market_calendar_text.dart';

import 'fixtures.dart';

/// A real instant from an IST wall time, '2026-11-08 14:30'.
DateTime ist(String s) =>
    DateTime.parse('${s.replaceFirst(' ', 'T')}:00+05:30');
IstMoment at(String s) => IstMoment.at(ist(s));

Map<String, dynamic> j(String raw) => jsonDecode(raw) as Map<String, dynamic>;

MarketCalendarPayload cal(String raw) =>
    MarketCalendarPayload.tryParse(j(raw))!;
MarketStatusPayload status(String raw) => MarketStatusPayload.tryParse(j(raw))!;

/// The live calendar of 4 Nov 2026 (Muhurat trading on Sunday 8 Nov).
MarketCalendar live({String calendar = calendarNov04, String? withStatus}) =>
    MarketCalendar.compose(
      calendar: cal(calendar),
      status: withStatus == null ? null : status(withStatus),
    );

const eq = MarketSegment.eq;
const fo = MarketSegment.fo;
const cds = MarketSegment.cds;
const mcx = MarketSegment.mcx;

void main() {
  tearDown(resetMarketCalendar);

  group('reading the API', () {
    test('the calendar: regular hours per segment and the events', () {
      final c = cal(calendarNov04);
      expect(c.from, '2026-11-04');
      expect(c.to, '2027-02-04');
      expect(c.holidaySource, 'nse');
      expect(c.sourceName, 'NSE trading holidays');
      expect(c.regular.keys, MarketSegment.values);
      expect(c.regular[eq]!.preOpen, const SessionWindow(540, 555));
      expect(c.regular[eq]!.windows, [const SessionWindow(555, 930)]);
      expect(c.regular[fo]!.windows, [const SessionWindow(555, 940)]);
      expect(c.regular[cds]!.windows, [const SessionWindow(540, 1020)]);
      expect(c.regular[mcx]!.sessions.map((s) => '${s.label} ${s.window}'), [
        'Morning 09:00–17:00',
        'Evening 17:00–23:30',
      ]);
      // Morning and evening make one MCX trading day.
      expect(c.regular[mcx]!.windows, [const SessionWindow(540, 1410)]);
      expect(c.events.map((e) => '${e.date} ${e.kind.name} ${e.name}'), [
        '2026-11-08 special Muhurat trading',
        '2026-11-10 holiday Diwali-Balipratipada',
        '2026-11-24 holiday Prakash Gurpurb Sri Guru Nanak Dev',
        '2026-12-25 holiday Christmas',
      ]);
      final muhurat = c.events.first;
      expect(muhurat.segments[eq]!.sessions, [const SessionWindow(860, 930)]);
      expect(muhurat.segments[fo]!.sessions, [const SessionWindow(860, 940)]);
      expect(muhurat.segments[mcx]!.timingsTba, isTrue);
      expect(muhurat.segments[mcx]!.sessions, isEmpty);
      final diwali = c.events[1];
      expect(diwali.segments[eq]!.status, SegmentDayStatus.closed);
      expect(diwali.segments[mcx]!.status, SegmentDayStatus.partial);
      expect(diwali.segments[mcx]!.sessions, [const SessionWindow(1020, 1410)]);
    });

    test(
      'the status: today, the next events, and the dates it vouches for',
      () {
        final s = status(statusNov04);
        expect(s.date, '2026-11-04');
        expect(s.today, isNull);
        expect(s.upcoming.map((e) => e.date), [
          '2026-11-08',
          '2026-11-10',
          '2026-11-24',
          '2026-12-25',
        ]);
        final layer = s.layer;
        expect(layer.from, '2026-11-04');
        expect(layer.to, '2026-12-25');
        expect(status(statusNov08During).today!.name, 'Muhurat trading');
      },
    );

    test('anything else is not taken for a calendar', () {
      expect(MarketCalendarPayload.tryParse(null), isNull);
      expect(MarketCalendarPayload.tryParse('x'), isNull);
      expect(MarketCalendarPayload.tryParse({'from': '2026-11-04'}), isNull);
      expect(
        MarketCalendarPayload.tryParse({
          'from': '2026-02-30',
          'to': '2026-03-01',
          'events': [],
        }),
        isNull,
      );
      expect(MarketStatusPayload.tryParse({'date': '2026-11-04'}), isNull);
      expect(MarketStatusPayload.tryParse(j(calendarNov04)), isNull);
    });

    test('tolerates odd rows: unknown segments, bad times, a newer kind', () {
      final e = CalendarEvent.fromJson({
        'date': '2027-01-09',
        'kind': 'somethingNew',
        'name': '',
        'segments': {
          'EQ': {
            'status': 'special',
            'sessions': [
              {'start': '10:00', 'end': '11:00'},
              {'start': '25:00', 'end': '26:00'},
            ],
          },
          'XYZ': {'status': 'open'},
          'FO': {'status': 'weird'},
        },
      })!;
      expect(e.kind, CalendarEventKind.special);
      expect(e.name, 'Special session');
      expect(e.segments.keys, [eq]);
      expect(e.segments[eq]!.sessions, [const SessionWindow(600, 660)]);
      expect(CalendarEvent.fromJson({'date': 'soon', 'segments': {}}), isNull);
    });
  });

  group('a weekday (Thu 5 Nov 2026)', () {
    final c = live();
    test('equity: pre-open 09:00–09:15, open 09:15–15:30', () {
      expect(
        c.stateAt(at('2026-11-05 08:59'), eq).kind,
        MarketStateKind.closed,
      );
      expect(
        c.stateAt(at('2026-11-05 09:05'), eq).kind,
        MarketStateKind.preOpen,
      );
      expect(c.stateAt(at('2026-11-05 09:15'), eq).isOpen, isTrue);
      expect(c.stateAt(at('2026-11-05 15:29'), eq).isOpen, isTrue);
      final after = c.stateAt(at('2026-11-05 15:30'), eq);
      expect(after.kind, MarketStateKind.closed);
      expect(after.label, 'CLOSED');
    });
    test('F&O to 15:40, currency 09:00–17:00, MCX to 23:30', () {
      expect(c.stateAt(at('2026-11-05 15:35'), fo).isOpen, isTrue);
      expect(c.stateAt(at('2026-11-05 15:40'), fo).isOpen, isFalse);
      expect(c.stateAt(at('2026-11-05 09:00'), cds).isOpen, isTrue);
      expect(c.stateAt(at('2026-11-05 17:00'), cds).isOpen, isFalse);
      expect(c.stateAt(at('2026-11-05 09:00'), mcx).isOpen, isTrue);
      expect(c.stateAt(at('2026-11-05 23:29'), mcx).isOpen, isTrue);
      expect(c.stateAt(at('2026-11-05 23:30'), mcx).isOpen, isFalse);
    });
  });

  test('a weekend is closed for every segment', () {
    final c = live();
    final s = c.stateAt(at('2026-11-07 11:00'), eq);
    expect(s.kind, MarketStateKind.closed);
    expect(s.label, 'CLOSED · WEEKEND');
    expect(s.plan!.kind, DayKind.weekend);
    for (final seg in MarketSegment.values) {
      expect(
        c.stateAt(at('2026-11-07 11:00'), seg).isOpen,
        isFalse,
        reason: seg.id,
      );
    }
  });

  test(
    'a holiday (Tue 10 Nov, Diwali-Balipratipada) shuts equity, F&O and currency',
    () {
      final c = live();
      final s = c.stateAt(at('2026-11-10 11:00'), eq);
      expect(s.kind, MarketStateKind.holiday);
      expect(s.label, 'CLOSED · HOLIDAY');
      expect(s.plan!.name, 'Diwali-Balipratipada');
      expect(c.stateAt(at('2026-11-10 11:00'), fo).isOpen, isFalse);
      expect(c.stateAt(at('2026-11-10 11:00'), cds).isOpen, isFalse);
      // The next open skips the holiday.
      final next = c.nextWindow(at('2026-11-09 16:00'), eq)!;
      expect(next.date, '2026-11-11');
      expect(next.window.open, 555);
    },
  );

  group('a Sunday special session (Muhurat trading, 8 Nov 2026)', () {
    final c = live();
    test(
      'trades inside its times: equity and currency 14:20–15:30, F&O to 15:40',
      () {
        expect(c.stateAt(at('2026-11-08 14:20'), eq).isOpen, isTrue);
        expect(c.stateAt(at('2026-11-08 14:30'), eq).isOpen, isTrue);
        expect(c.stateAt(at('2026-11-08 15:29'), eq).isOpen, isTrue);
        expect(c.stateAt(at('2026-11-08 15:00'), cds).isOpen, isTrue);
        expect(c.stateAt(at('2026-11-08 15:35'), fo).isOpen, isTrue);
        final s = c.stateAt(at('2026-11-08 14:30'), eq);
        expect(s.plan!.kind, DayKind.special);
        expect(s.plan!.name, 'Muhurat trading');
      },
    );
    test('is closed outside them, with no weekday pre-open', () {
      expect(
        c.stateAt(at('2026-11-08 09:05'), eq).kind,
        MarketStateKind.closed,
      );
      expect(c.stateAt(at('2026-11-08 11:00'), eq).isOpen, isFalse);
      expect(c.stateAt(at('2026-11-08 14:19'), eq).isOpen, isFalse);
      expect(c.stateAt(at('2026-11-08 15:30'), eq).isOpen, isFalse);
      expect(c.stateAt(at('2026-11-08 15:40'), fo).isOpen, isFalse);
    });
    test('MCX stays shut while its timings are to be announced', () {
      final s = c.stateAt(at('2026-11-08 14:30'), mcx);
      expect(s.isOpen, isFalse);
      expect(s.plan!.timingsTba, isTrue);
    });
    test('the Saturday before, the next open is Sunday 14:20', () {
      final next = c.nextWindow(at('2026-11-07 12:00'), eq)!;
      expect(next.date, '2026-11-08');
      expect(next.start, DateTime.utc(2026, 11, 8, 8, 50));
      expect(
        c.currentWindow(at('2026-11-08 14:30'), eq)!.end,
        DateTime.utc(2026, 11, 8, 10),
      );
    });
  });

  test('MCX keeps its evening session on an equity holiday', () {
    final c = live();
    // 10 Nov: NSE shut all day; MCX trades 17:00–23:30.
    final morning = c.stateAt(at('2026-11-10 11:00'), mcx);
    expect(morning.isOpen, isFalse);
    expect(morning.kind, MarketStateKind.holiday);
    expect(c.stateAt(at('2026-11-10 17:00'), mcx).isOpen, isTrue);
    expect(c.stateAt(at('2026-11-10 23:29'), mcx).isOpen, isTrue);
    final late = c.stateAt(at('2026-11-10 23:45'), mcx);
    expect(late.isOpen, isFalse);
    expect(late.kind, MarketStateKind.closed);
    expect(c.stateAt(at('2026-11-10 18:00'), eq).isOpen, isFalse);
  });

  group('MCX evening close follows US daylight saving time', () {
    test('a calendar sent in October (23:55) closes at 23:30 after 1 Nov', () {
      final c = live(calendar: calendarOct20);
      expect(cal(calendarOct20).regular[mcx]!.sessions.last.window.close, 1435);
      expect(c.plan('2026-10-29', mcx).windows.last.close, 1435);
      expect(c.plan('2026-11-05', mcx).windows.last.close, 1410);
      expect(c.stateAt(at('2026-11-05 23:40'), mcx).isOpen, isFalse);
      expect(c.stateAt(at('2026-10-29 23:50'), mcx).isOpen, isTrue);
    });
    test('a December calendar opens to 23:55 again from mid-March', () {
      final c = live(calendar: calendarDec01);
      expect(c.regularHours(mcx, '2027-03-16').windows.last.close, 1435);
      expect(c.regularHours(mcx, '2027-03-05').windows.last.close, 1410);
    });
  });

  group('which answer decides a date', () {
    test(
      'the status vouches for its dates: a holiday it no longer lists is off',
      () {
        final changed = j(statusNov04);
        (changed['upcoming'] as List).removeWhere(
          (e) => (e as Map)['date'] == '2026-11-10',
        );
        final c = MarketCalendar.compose(
          calendar: cal(calendarNov04),
          status: MarketStatusPayload.tryParse(changed),
        );
        expect(c.stateAt(at('2026-11-10 11:00'), eq).isOpen, isTrue);
        // Past the status' last event, the calendar decides again.
        expect(c.layers.first.to, '2026-12-25');
      },
    );

    test('a newer calendar beats an older status', () {
      final older = j(statusNov04)..['now'] = '2026-11-01T00:00:00.000Z';
      (older['upcoming'] as List).removeWhere(
        (e) => (e as Map)['date'] == '2026-11-10',
      );
      final c = MarketCalendar.compose(
        calendar: cal(calendarNov04),
        status: MarketStatusPayload.tryParse(older),
      );
      expect(
        c.stateAt(at('2026-11-10 11:00'), eq).kind,
        MarketStateKind.holiday,
      );
    });

    test(
      'beyond the live dates, the plain holiday list; inside them, never',
      () {
        final c = MarketCalendar.compose(
          calendar: cal(calendarNov04),
          legacyHolidays: {'2027-03-04': 'Holi', '2026-11-12': 'Not a holiday'},
        );
        expect(c.coveredTo, '2027-02-04');
        expect(
          c.stateAt(at('2027-03-04 11:00'), eq).kind,
          MarketStateKind.holiday,
        );
        expect(c.stateAt(at('2026-11-12 11:00'), eq).isOpen, isTrue);
      },
    );

    test('events list the live days, then the holiday list', () {
      expect(
        live().eventsBetween('2026-11-04', '2026-12-31').map((e) => e.date),
        ['2026-11-08', '2026-11-10', '2026-11-24', '2026-12-25'],
      );
      final c = MarketCalendar.compose(
        calendar: cal(calendarNov04),
        legacyHolidays: {'2027-03-04': 'Holi'},
      );
      final holi = c.eventOn('2027-03-04')!;
      expect(holi.kind, CalendarEventKind.holiday);
      expect(
        holi.segments.values.every((d) => d.status == SegmentDayStatus.closed),
        isTrue,
      );
    });
  });

  group('offline fallback: the bundled hours and holidays', () {
    final c = MarketCalendar.bundled();
    test('regular hours per segment, as the backend runs them', () {
      expect(c.origin, CalendarOrigin.bundled);
      expect(
        c.stateAt(at('2026-12-03 09:05'), eq).kind,
        MarketStateKind.preOpen,
      );
      expect(c.stateAt(at('2026-12-03 15:29'), eq).isOpen, isTrue);
      expect(c.stateAt(at('2026-12-03 15:35'), fo).isOpen, isTrue);
      expect(c.stateAt(at('2026-12-03 16:30'), cds).isOpen, isTrue);
      expect(c.stateAt(at('2026-12-03 23:29'), mcx).isOpen, isTrue);
      expect(c.stateAt(at('2026-12-03 23:31'), mcx).isOpen, isFalse);
      expect(c.stateAt(at('2026-10-29 23:50'), mcx).isOpen, isTrue);
    });
    test('F&O to 15:45 from 7 Dec 2026, to 15:40 before', () {
      expect(c.stateAt(at('2026-12-04 15:39'), fo).isOpen, isTrue);
      expect(c.stateAt(at('2026-12-04 15:40'), fo).isOpen, isFalse);
      expect(c.stateAt(at('2026-12-08 15:44'), fo).isOpen, isTrue);
      expect(c.stateAt(at('2026-12-08 15:45'), fo).isOpen, isFalse);
      expect(c.stateAt(at('2026-12-08 15:30'), eq).isOpen, isFalse);
    });
    test('a listed holiday shuts every segment; weekends are closed', () {
      final xmas = c.stateAt(at('2026-12-25 11:00'), eq);
      expect(xmas.kind, MarketStateKind.holiday);
      expect(xmas.plan!.name, 'Christmas');
      expect(c.stateAt(at('2026-12-25 19:00'), mcx).isOpen, isFalse);
      expect(c.stateAt(at('2026-12-26 11:00'), eq).label, 'CLOSED · WEEKEND');
    });
    test('without the server it knows no special session', () {
      expect(c.stateAt(at('2026-11-08 14:30'), eq).isOpen, isFalse);
    });
  });

  group('the helpers every screen calls (market_hours.dart)', () {
    test('read the bundled calendar until a live one is bound', () {
      expect(
        isMarketOpen(DateTime.utc(2026, 12, 3, 4, 0)),
        isTrue,
      ); // 09:30 IST
      // A local-flagged value holds the IST wall clock (what istNow() gives).
      expect(
        marketState(DateTime(2026, 12, 3, 9, 5)).kind,
        MarketStateKind.preOpen,
      );
      expect(isMarketOpen(DateTime(2026, 11, 8, 14, 30)), isFalse);
      expect(todayHoliday(DateTime(2026, 12, 25, 11)), 'Christmas');
      // MCX's regular close stays a pure daylight-saving rule.
      expect(commodityCloseMinutes(DateTime(2026, 10, 18)), 23 * 60 + 55);
      expect(commodityCloseMinutes(DateTime(2026, 12, 15)), 23 * 60 + 30);
      expect(isUsDaylightSaving(DateTime(2026, 3, 9)), isTrue);
      expect(isUsDaylightSaving(DateTime(2026, 11, 2)), isFalse);
    });

    test('follow the live calendar once it is bound', () {
      bindMarketCalendar(live(withStatus: statusNov04));
      expect(isMarketOpen(DateTime(2026, 11, 8, 14, 30)), isTrue);
      expect(isMarketOpen(DateTime(2026, 11, 8, 14, 30), 'MCX'), isFalse);
      expect(isMarketOpen(DateTime(2026, 11, 10, 18, 0), 'MCX'), isTrue);
      expect(isMarketOpen(DateTime(2026, 11, 10, 11, 0), 'NSE'), isFalse);
      expect(isMarketOpen(DateTime(2026, 11, 5, 15, 35), 'NFO'), isTrue);
      expect(todayHoliday(DateTime(2026, 11, 10, 11)), 'Diwali-Balipratipada');
      expect(todayHoliday(DateTime(2026, 11, 8, 11)), isNull);
      expect(
        upcomingHoliday(DateTime(2026, 11, 4, 11))!.name,
        'Diwali-Balipratipada',
      );
      final dates = holidaysFor(2026).map((h) => h.date).toList();
      expect(dates, contains(DateTime(2026, 11, 10)));
      expect(dates, contains(DateTime(2026, 12, 25)));
      expect(dates, isNot(contains(DateTime(2026, 11, 8))));
      expect(nextMarketOpen(DateTime(2026, 11, 7, 12))!.date, '2026-11-08');
    });

    test("an older server's holiday list still closes its days", () {
      bindLiveHolidays([MarketHoliday(DateTime(2027, 1, 26), 'Republic Day')]);
      expect(isMarketOpen(DateTime(2027, 1, 26, 11)), isFalse);
      expect(todayHoliday(DateTime(2027, 1, 26, 11)), 'Republic Day');
      // Years it doesn't list keep the bundled list.
      expect(todayHoliday(DateTime(2026, 12, 25, 11)), 'Christmas');
    });
  });

  group('the words', () {
    test('times and dates', () {
      expect(windowText(const SessionWindow(860, 930)), '2:20–3:30 pm');
      expect(windowText(const SessionWindow(1095, 1155)), '6:15–7:15 pm');
      expect(windowText(const SessionWindow(555, 930)), '9:15 am–3:30 pm');
      expect(windowText(const SessionWindow(1020, 1410)), '5:00–11:30 pm');
      expect(clock12(720), '12:00 pm');
      expect(clock12(15), '12:15 am');
      expect(shortDay('2026-11-08'), 'Sun 8 Nov');
      expect(monthTitle('2026-11-08'), 'November 2026');
      expect(countdownText(const Duration(minutes: 135)), '2h 15m');
      expect(countdownText(const Duration(seconds: 20)), '1m');
    });

    test(
      'the special day: "Special session today: Muhurat trading, 2:20–3:30 pm"',
      () {
        final c = live(withStatus: statusNov08During);
        final during = summarizeMarket(c, at('2026-11-08 14:30'));
        expect(during.title, 'Market open');
        expect(during.line, 'Closes in 1h 0m · at 3:30 pm');
        expect(during.notes.map((n) => n.text), [
          'Special session today: Muhurat trading, 2:20–3:30 pm',
        ]);
        final before = summarizeMarket(c, at('2026-11-08 13:00'));
        expect(before.title, 'Market closed');
        expect(before.line, 'Opens in 1h 20m · at 2:20 pm');
        expect(before.notes.single.kind, MarketNoteKind.specialToday);
        final after = summarizeMarket(c, at('2026-11-08 16:00'));
        expect(after.line, 'Opens tomorrow at 9:15 am');
      },
    );

    test('the week before: "Upcoming: Muhurat trading, Sun 8 Nov"', () {
      final c = live(withStatus: statusNov04);
      final s = summarizeMarket(c, at('2026-11-04 11:00'));
      expect(s.title, 'Market open');
      expect(s.line, 'Closes in 4h 30m · at 3:30 pm');
      expect(s.notes.map((n) => n.text), [
        'Upcoming: Muhurat trading, Sun 8 Nov',
      ]);
      // Eight days ahead is too far.
      expect(summarizeMarket(c, at('2026-10-31 11:00')).notes, isEmpty);
    });

    test('"Markets closed tomorrow: <holiday>", MCX in the evening', () {
      final c = live(withStatus: statusNov04);
      final s = summarizeMarket(c, at('2026-11-09 16:00'));
      expect(s.title, 'Market closed');
      expect(s.line, 'Opens Wed 11 Nov at 9:15 am');
      expect(s.mcxLine, 'MCX commodities open till 11:30 pm');
      expect(s.notes.map((n) => n.text), [
        'Markets closed tomorrow: Diwali-Balipratipada',
      ]);
      final xmas = summarizeMarket(
        MarketCalendar.compose(
          calendar: cal(calendarDec01),
          status: status(statusDec24),
        ),
        at('2026-12-24 16:00'),
      );
      expect(xmas.notes.single.text, 'Markets closed tomorrow: Christmas');
      expect(xmas.line, 'Opens Mon 28 Dec at 9:15 am');
    });

    test('a holiday after a weekend is named by its day', () {
      final c = MarketCalendar(holidays: const {'2027-01-04': 'Test holiday'});
      final s = summarizeMarket(c, at('2027-01-01 16:00'));
      expect(s.notes.single.text, 'Markets closed Mon 4 Jan: Test holiday');
    });

    test('on the holiday itself: its name, the next open, MCX later today', () {
      final c = live(withStatus: statusNov10);
      final s = summarizeMarket(c, at('2026-11-10 10:00'));
      expect(s.title, 'Market holiday');
      expect(s.line, 'Diwali-Balipratipada · Opens tomorrow at 9:15 am');
      expect(s.mcxLine, 'MCX commodities open at 5:00 pm today');
    });

    test('pre-open', () {
      final s = summarizeMarket(live(), at('2026-11-05 09:05'));
      expect(s.title, 'Pre-open session');
      expect(s.line, 'Pre-open auction · trading starts in 10m');
    });

    test('what each segment does on an event day', () {
      final c = live();
      String lines(String date) => describeEvent(
        c.eventOn(date)!,
      ).map((l) => '${l.who}: ${l.text}').join(' | ');
      expect(
        lines('2026-11-08'),
        'Equity, Currency: 2:20–3:30 pm | F&O: 2:20–3:40 pm | MCX: Timings to be announced',
      );
      expect(
        lines('2026-11-10'),
        'Equity, F&O, Currency: Closed | MCX: Evening session only, 5:00–11:30 pm',
      );
      expect(lines('2026-12-25'), 'All markets: Closed');
      expect(specialTimesText(c.eventOn('2026-11-08')!), '2:20–3:30 pm');
    });

    test('hours today for a subtitle, and when an order queues for', () {
      final c = live();
      expect(
        todayHoursText(c, at('2026-11-05 11:00'), mcx),
        '9:00 am–11:30 pm IST',
      );
      expect(
        todayHoursText(c, at('2026-11-10 11:00'), mcx),
        'Today 5:00–11:30 pm IST',
      );
      expect(
        todayHoursText(c, at('2026-11-07 11:00'), mcx),
        'Mon–Fri 9:00 am–11:30 pm IST',
      );
      expect(
        todayHoursText(c, at('2026-12-25 11:00'), mcx),
        'Closed today: Christmas',
      );
      expect(
        todayHoursText(c, at('2026-11-08 11:00'), eq),
        'Muhurat trading 2:20–3:30 pm IST',
      );
      expect(
        todayHoursText(c, at('2026-11-08 11:00'), mcx),
        'Muhurat trading today: timings to be announced',
      );
      expect(
        reopensText(c, at('2026-11-07 12:00'), 'NSE'),
        'tomorrow at 2:20 pm',
      );
      expect(
        reopensText(c, at('2026-11-07 12:00'), 'MCX'),
        'Mon 9 Nov at 9:00 am',
      );
      expect(
        reopensText(c, at('2026-11-08 16:00'), 'NFO'),
        'tomorrow at 9:15 am',
      );
    });

    test('each segment right now', () {
      final c = live();
      final now = at('2026-11-08 14:30');
      expect(segmentNow(c, now, eq).detail, 'Muhurat trading till 3:30 pm');
      expect(segmentNow(c, now, fo).detail, 'Muhurat trading till 3:40 pm');
      final m = segmentNow(c, now, mcx);
      expect(m.state, 'Closed');
      expect(m.detail, 'Muhurat trading today: timings to be announced');
      final h = segmentNow(c, at('2026-11-10 10:00'), eq);
      expect(h.state, 'Holiday');
      expect(h.detail, 'Diwali-Balipratipada · Opens tomorrow at 9:15 am');
    });
  });
}
