// Market calendar (app): fetching, saving and refreshing, through the real
// repository and API client on the fake API. Local only: never staged or
// committed.
//   flutter test --no-pub test/cal/loader_test.dart
import 'dart:convert';

import 'package:dio/dio.dart' show RequestOptions;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/market_hours.dart';
import 'package:stockvirtue/core/response_cache.dart';
import 'package:stockvirtue/data/api_client.dart';
import 'package:stockvirtue/data/auth_storage.dart';
import 'package:stockvirtue/features/market/market_calendar_loader.dart';

import '../w7m/fakes.dart';
import 'fixtures.dart';

/// The response cache, in memory.
class MemoryCache extends ResponseCache {
  MemoryCache([Map<String, Object>? seed])
    : super(const FlutterSecureStorage()) {
    if (seed != null) values.addAll(seed);
  }
  final values = <String, Object>{};

  @override
  Future<void> write(String key, Object value) async =>
      values[key] = jsonDecode(jsonEncode(value)) as Object;

  @override
  Future<T?> read<T>(String key) async => values[key] as T?;
}

Map<String, dynamic> j(String raw) => jsonDecode(raw) as Map<String, dynamic>;

/// 4 Nov 2026, 11:00 IST, moved by [clock.advance].
class Clock {
  DateTime now = DateTime.utc(2026, 11, 4, 5, 30);
  void advance(Duration d) => now = now.add(d);
}

({ProviderContainer container, MarketCalendarLoader loader}) boot(
  FakeApi api,
  MemoryCache cache,
  Clock clock,
) {
  final container = ProviderContainer(
    overrides: [
      authStorageProvider.overrideWithValue(MemoryStorage()),
      responseCacheProvider.overrideWithValue(cache),
      marketClockProvider.overrideWithValue(() => clock.now),
    ],
  );
  addTearDown(container.dispose);
  container.read(apiClientProvider).dio.httpClientAdapter = api;
  return (
    container: container,
    loader: container.read(marketCalendarLoaderProvider),
  );
}

DateTime ist(String s) =>
    DateTime.parse('${s.replaceFirst(' ', 'T')}:00+05:30');

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  tearDown(resetMarketCalendar);

  test('live: the calendar and the status, saved for next time', () async {
    final api = FakeApi()
      ..reply('GET', '/v1/market/calendar', 200, j(calendarNov04))
      ..reply('GET', '/v1/market/status', 200, j(statusNov04));
    final cache = MemoryCache();
    final (:container, :loader) = boot(api, cache, Clock());
    await loader.start();
    final cal = container.read(marketCalendarProvider);
    expect(cal.origin, CalendarOrigin.live);
    expect(cal.sourceName, 'NSE trading holidays');
    expect(cal.plan('2026-11-08', MarketSegment.eq).kind, DayKind.special);
    // Every check in the app reads it now.
    expect(isMarketOpen(ist('2026-11-08 14:30')), isTrue);
    expect(identical(currentMarketCalendar, cal), isTrue);
    expect(api.count('GET', '/market/holidays'), 0);
    expect(
      cache.values.keys,
      containsAll(['market.calendar.v1', 'market.status.v1']),
    );
  });

  test(
    'an older server (no calendar, 404): its /market/holidays list',
    () async {
      final api = FakeApi()
        ..reply('GET', '/market/holidays', 200, {
          'source': 'nse',
          'fetchedAt': '2026-11-04T05:00:00.000Z',
          'holidays': [
            {'date': '2026-11-10', 'name': 'Diwali-Balipratipada'},
            {'date': '2026-12-25', 'name': 'Christmas'},
            {'date': '2027-01-26', 'name': 'Republic Day'},
          ],
        });
      final cache = MemoryCache();
      final (:container, :loader) = boot(api, cache, Clock());
      await loader.start();
      final cal = container.read(marketCalendarProvider);
      expect(cal.origin, CalendarOrigin.legacy);
      expect(api.count('GET', '/v1/market/calendar'), 1);
      expect(api.count('GET', '/market/holidays'), 1);
      expect(isMarketOpen(ist('2026-11-10 11:00')), isFalse);
      expect(isMarketOpen(ist('2027-01-26 11:00')), isFalse);
      expect(isMarketOpen(ist('2026-11-11 11:00')), isTrue);
      // As before the calendar: a listed day shuts every segment.
      expect(isMarketOpen(ist('2026-11-10 18:00'), 'MCX'), isFalse);
      expect(
        cache.values['market.holidays.v1'],
        containsPair('2027-01-26', 'Republic Day'),
      );
    },
  );

  test('an older server is asked again after 6 hours, or on a pull, not '
      'every few minutes', () async {
    final api = FakeApi()
      ..reply('GET', '/market/holidays', 200, {
        'source': 'nse',
        'fetchedAt': '2026-11-04T05:00:00.000Z',
        'holidays': [
          {'date': '2026-12-25', 'name': 'Christmas'},
        ],
      });
    final clock = Clock();
    final (:container, :loader) = boot(api, MemoryCache(), clock);
    await loader.start();
    expect(api.count('GET', '/v1/market/status'), 1);
    expect(api.count('GET', '/market/holidays'), 1);
    // The 5-minute timer and coming back to the app: nothing.
    clock.advance(kMarketStatusRefresh);
    await loader.refresh();
    await loader.refresh(minGap: kMarketResumeGap);
    expect(api.count('GET', '/v1/market/status'), 1);
    expect(api.count('GET', '/market/holidays'), 1);
    // A pull to refresh asks again.
    await loader.refresh(force: true);
    expect(api.count('GET', '/v1/market/status'), 2);
    // So does the timer, 6 hours on; by then the server has the calendar.
    api
      ..reply('GET', '/v1/market/calendar', 200, j(calendarNov04))
      ..reply('GET', '/v1/market/status', 200, j(statusNov04));
    clock.advance(kOlderServerRecheck);
    await loader.refresh();
    expect(api.count('GET', '/v1/market/status'), 3);
    final cal = container.read(marketCalendarProvider);
    expect(cal.origin, CalendarOrigin.live);
    expect(cal.plan('2026-11-08', MarketSegment.eq).kind, DayKind.special);
  });

  test(
    'a short outage keeps the live calendar and skips the old list',
    () async {
      var up = true;
      (int, Object?) answer(Object body) =>
          up ? (200, body) : (503, {'message': 'down'});
      final api = FakeApi()
        ..on('GET', '/v1/market/calendar', (_) => answer(j(calendarNov04)))
        ..on('GET', '/v1/market/status', (_) => answer(j(statusNov04)));
      final clock = Clock();
      final (:container, :loader) = boot(api, MemoryCache(), clock);
      await loader.start();
      up = false;
      clock.advance(kMarketCalendarMaxAge);
      await loader.refresh();
      expect(api.count('GET', '/market/holidays'), 0);
      expect(
        container.read(marketCalendarProvider).origin,
        CalendarOrigin.live,
      );
      expect(isMarketOpen(ist('2026-11-08 14:30')), isTrue);
    },
  );

  test(
    'offline: the copies saved last time, special sessions included',
    () async {
      final api = FakeApi()
        ..on(
          'GET',
          '/v1/market/calendar',
          (r) => offline(RequestOptions(path: r.path)),
        )
        ..on(
          'GET',
          '/v1/market/status',
          (r) => offline(RequestOptions(path: r.path)),
        )
        ..on(
          'GET',
          '/market/holidays',
          (r) => offline(RequestOptions(path: r.path)),
        );
      final cache = MemoryCache({
        'market.calendar.v1': j(calendarNov04),
        'market.status.v1': j(statusNov04),
      });
      final (:container, :loader) = boot(api, cache, Clock());
      await loader.start();
      final cal = container.read(marketCalendarProvider);
      expect(cal.origin, CalendarOrigin.saved);
      expect(cal.updatedAt, DateTime.utc(2026, 11, 4, 5, 30));
      expect(isMarketOpen(ist('2026-11-08 14:30')), isTrue);
      expect(isMarketOpen(ist('2026-11-10 18:00'), 'MCX'), isTrue);
    },
  );

  test('offline with nothing saved: the bundled hours and holidays', () async {
    final api = FakeApi()
      ..on(
        'GET',
        '/v1/market/calendar',
        (r) => offline(RequestOptions(path: r.path)),
      )
      ..on(
        'GET',
        '/v1/market/status',
        (r) => offline(RequestOptions(path: r.path)),
      )
      ..on(
        'GET',
        '/market/holidays',
        (r) => offline(RequestOptions(path: r.path)),
      );
    final (:container, :loader) = boot(api, MemoryCache(), Clock());
    await loader.start();
    expect(
      container.read(marketCalendarProvider).origin,
      CalendarOrigin.bundled,
    );
    expect(isMarketOpen(ist('2026-12-03 10:00')), isTrue);
    expect(isMarketOpen(ist('2026-12-25 10:00')), isFalse);
  });

  test('a garbled answer is ignored, the saved copy stays', () async {
    final api = FakeApi()
      ..reply('GET', '/v1/market/calendar', 200, {'hello': 'world'})
      ..reply('GET', '/v1/market/status', 200, {'date': 'today'})
      ..reply('GET', '/market/holidays', 500, {'message': 'boom'});
    final cache = MemoryCache({'market.calendar.v1': j(calendarNov04)});
    final (:container, :loader) = boot(api, cache, Clock());
    await loader.start();
    final cal = container.read(marketCalendarProvider);
    expect(cal.origin, CalendarOrigin.saved);
    expect(cal.plan('2026-11-08', MarketSegment.eq).kind, DayKind.special);
    expect(cache.values['market.calendar.v1'], j(calendarNov04));
  });

  test('refresh: the status every time, the calendar after 30 minutes, '
      'and a change in the portal shows up', () async {
    var statusAnswer = j(statusNov04);
    final api = FakeApi()
      ..reply('GET', '/v1/market/calendar', 200, j(calendarNov04))
      ..on('GET', '/v1/market/status', (_) => (200, statusAnswer));
    final clock = Clock();
    final (:container, :loader) = boot(api, MemoryCache(), clock);
    await loader.start();
    expect(api.count('GET', '/v1/market/calendar'), 1);
    expect(api.count('GET', '/v1/market/status'), 1);

    // Back to the app a moment later: nothing to do.
    await loader.refresh(minGap: kMarketResumeGap);
    expect(api.count('GET', '/v1/market/status'), 1);

    // The owner adds an extra holiday on Thursday 12 Nov in the portal.
    statusAnswer = j(statusNov04);
    (statusAnswer['upcoming'] as List).insert(2, {
      'date': '2026-11-12',
      'weekday': 'Thu',
      'kind': 'holiday',
      'name': 'Extra holiday',
      'note': null,
      'segments': {
        for (final s in ['EQ', 'FO', 'CDS', 'MCX'])
          s: {
            'status': 'closed',
            'sessions': [],
            'timingsTba': false,
            'name': 'Extra holiday',
            'note': null,
            'source': null,
            'sourceUrl': null,
          },
      },
    });
    statusAnswer['now'] = '2026-11-04T05:36:00.000Z';
    clock.advance(kMarketStatusRefresh);
    await loader.refresh();
    expect(api.count('GET', '/v1/market/status'), 2);
    expect(api.count('GET', '/v1/market/calendar'), 1);
    expect(isMarketOpen(ist('2026-11-12 11:00')), isFalse);
    expect(
      container.read(marketCalendarProvider).eventOn('2026-11-12')!.name,
      'Extra holiday',
    );

    clock.advance(kMarketCalendarMaxAge);
    await loader.refresh();
    expect(api.count('GET', '/v1/market/calendar'), 2);
  });
}
