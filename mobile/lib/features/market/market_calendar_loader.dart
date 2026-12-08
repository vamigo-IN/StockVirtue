import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/market_hours.dart';
import '../../core/response_cache.dart';
import '../auth/auth_controller.dart';
import 'market_repository.dart';

/// How far ahead the app keeps the market calendar.
const kMarketCalendarMonths = 3;

/// Today's status (and so a portal change, such as Muhurat timings entered
/// or an extra holiday) is re-read this often while the app is in front.
const kMarketStatusRefresh = Duration(minutes: 5);

/// The full calendar is re-read when it is older than this.
const kMarketCalendarMaxAge = Duration(minutes: 30);

/// Coming back to the app re-reads the status unless it was read this
/// recently.
const kMarketResumeGap = Duration(minutes: 1);

/// A server without the calendar (404) is asked again after this, or on the
/// next start or pull to refresh, rather than every few minutes.
const kOlderServerRecheck = Duration(hours: 6);

const _calendarKey = 'market.calendar.v1';
const _statusKey = 'market.status.v1';
const _holidaysKey = 'market.holidays.v1';

/// One call's outcome.
class _Attempt<T> {
  const _Attempt.ok(T this.value) : notFound = false;
  const _Attempt.failed({this.notFound = false}) : value = null;

  final T? value;

  /// The server doesn't have the endpoint (an older backend).
  final bool notFound;
}

/// Fetches the market calendar and status, keeps the last good copies on
/// the phone (the response cache) and publishes what the app should decide
/// with:
///   • on start: the saved copies at once, then the server's;
///   • on refresh: the status every time, the full calendar when it is older
///     than [kMarketCalendarMaxAge];
///   • on a server without the calendar (404 for both calls), or with both
///     failing before any calendar came this session: the older
///     GET /market/holidays list, as installed apps always read; such a
///     server is asked again after [kOlderServerRecheck], on the next start
///     or on pull to refresh, not every few minutes;
///   • offline with nothing saved: the bundled hours and holidays.
class MarketCalendarLoader {
  MarketCalendarLoader({
    required MarketRepository repository,
    required ResponseCache cache,
    required DateTime Function() clock,
    required void Function(MarketCalendar calendar) publish,
  }) : _repository = repository,
       _cache = cache,
       _clock = clock,
       _publishTo = publish;

  final MarketRepository _repository;
  final ResponseCache _cache;
  final DateTime Function() _clock;
  final void Function(MarketCalendar calendar) _publishTo;

  MarketCalendarPayload? _calendar;
  DateTime? _calendarAt;
  bool _calendarLive = false;
  MarketStatusPayload? _status;
  bool _statusLive = false;
  Map<String, String>? _legacy;
  bool _legacyLive = false;
  DateTime? _lastAttempt;
  DateTime? _liveAt;

  /// When the server last answered 404 for both calendar endpoints.
  DateTime? _olderServerAt;

  Future<void>? _started;
  Future<void>? _running;
  bool _disposed = false;

  /// Loads the saved copies, then the server's. Once per loader.
  Future<void> start() => _started ??= () async {
    await _restore();
    await refresh(force: true);
  }();

  /// Whether [start] has run.
  bool get started => _started != null;

  /// Re-reads the server. [force] re-reads the full calendar too; [minGap]
  /// skips the call when the last one was more recent than that.
  Future<void> refresh({bool force = false, Duration? minGap}) {
    if (_disposed) return Future.value();
    final now = _clock();
    final last = _lastAttempt;
    if (!force &&
        minGap != null &&
        last != null &&
        now.difference(last) < minGap) {
      return Future.value();
    }
    final older = _olderServerAt;
    if (!force &&
        older != null &&
        now.difference(older) < kOlderServerRecheck) {
      return Future.value();
    }
    return _running ??= _fetch(force).whenComplete(() => _running = null);
  }

  void dispose() => _disposed = true;

  Future<void> _restore() async {
    final saved = await Future.wait([
      _cache.read<Object>(_calendarKey),
      _cache.read<Object>(_statusKey),
      _cache.read<Object>(_holidaysKey),
    ]);
    if (_disposed) return;
    _calendar ??= MarketCalendarPayload.tryParse(saved[0]);
    _status ??= MarketStatusPayload.tryParse(saved[1]);
    _legacy ??= _holidayMap(saved[2]);
    if (_calendar != null || _status != null || _legacy != null) _publish();
  }

  Future<void> _fetch(bool force) async {
    final now = _clock();
    _lastAttempt = now;
    final calendarAt = _calendarAt;
    final wantCalendar =
        force ||
        !_calendarLive ||
        calendarAt == null ||
        now.difference(calendarAt) >= kMarketCalendarMaxAge;
    // Both at once.
    final calendarCall = wantCalendar
        ? _attempt(
            () => _repository.getMarketCalendar(months: kMarketCalendarMonths),
          )
        : null;
    final statusCall = _attempt(_repository.getMarketStatus);
    final calendar = calendarCall == null ? null : await calendarCall;
    final status = await statusCall;
    if (_disposed) return;

    var changed = false;
    final freshCalendar = calendar?.value;
    if (freshCalendar != null) {
      _calendar = freshCalendar;
      _calendarAt = now;
      _calendarLive = true;
      changed = true;
      unawaited(_cache.write(_calendarKey, freshCalendar.json));
    }
    final freshStatus = status.value;
    if (freshStatus != null) {
      _status = freshStatus;
      _statusLive = true;
      changed = true;
      unawaited(_cache.write(_statusKey, freshStatus.json));
    }
    if (freshCalendar != null || freshStatus != null) _liveAt = now;

    // Both endpoints missing: a server older than the calendar.
    final olderServer = (calendar?.notFound ?? false) && status.notFound;
    _olderServerAt = olderServer ? now : null;
    final calendarOk = calendar == null ? _calendarLive : freshCalendar != null;
    final hadLive = _calendarLive || _statusLive;
    if (!calendarOk && freshStatus == null && (olderServer || !hadLive)) {
      // An older server, or no calendar yet this session: the plain holiday
      // list (GET /market/holidays) still says which days are shut.
      final legacy = await _attempt(_repository.getHolidays);
      if (_disposed) return;
      final payload = legacy.value;
      if (payload != null) {
        final map = {for (final h in payload.holidays) ymdOf(h.date): h.name};
        _legacy = map;
        _legacyLive = true;
        changed = true;
        unawaited(_cache.write(_holidaysKey, map));
      }
    }
    if (changed) _publish();
  }

  Future<_Attempt<T>> _attempt<T extends Object>(
    Future<T?> Function() call,
  ) async {
    try {
      final value = await call();
      return value == null ? const _Attempt.failed() : _Attempt.ok(value);
    } on DioException catch (e) {
      return _Attempt.failed(notFound: e.response?.statusCode == 404);
    } catch (_) {
      return const _Attempt.failed();
    }
  }

  void _publish() {
    if (_disposed) return;
    final hasCalendar = _calendar != null || _status != null;
    final live = _calendarLive || _statusLive;
    final CalendarOrigin origin;
    final DateTime? updatedAt;
    if (live) {
      origin = CalendarOrigin.live;
      updatedAt = _liveAt;
    } else if (_legacyLive) {
      origin = CalendarOrigin.legacy;
      updatedAt = _lastAttempt;
    } else if (hasCalendar) {
      origin = CalendarOrigin.saved;
      updatedAt = _savedAt();
    } else if (_legacy != null) {
      origin = CalendarOrigin.legacy;
      updatedAt = null;
    } else {
      origin = CalendarOrigin.bundled;
      updatedAt = null;
    }
    _publishTo(
      MarketCalendar.compose(
        calendar: _calendar,
        status: _status,
        legacyHolidays: _legacy,
        origin: origin,
        updatedAt: updatedAt,
      ),
    );
  }

  /// When the server built the newest saved answer.
  DateTime? _savedAt() {
    final a = _calendar?.generatedAt;
    final b = _status?.now;
    if (a == null) return b;
    if (b == null) return a;
    return a.isAfter(b) ? a : b;
  }
}

/// `{"2026-12-25": "Christmas", …}` as saved; null if it isn't one.
Map<String, String>? _holidayMap(Object? json) {
  if (json is! Map) return null;
  final out = <String, String>{
    for (final e in json.entries)
      if (isYmd(e.key) && e.value is String) e.key as String: e.value as String,
  };
  return out.isEmpty ? null : out;
}

/// The app's loader. Its publications go to [marketCalendarProvider].
final marketCalendarLoaderProvider = Provider<MarketCalendarLoader>((ref) {
  final loader = MarketCalendarLoader(
    repository: ref.watch(marketRepositoryProvider),
    cache: ref.watch(responseCacheProvider),
    clock: ref.watch(marketClockProvider),
    publish: (calendar) {
      if (!ref.mounted) return;
      ref.read(marketCalendarProvider.notifier).publish(calendar);
    },
  );
  ref.onDispose(loader.dispose);
  return loader;
});

/// Keeps the market calendar current while the app is in use: the saved copy
/// at start, then the server's; the status again every
/// [kMarketStatusRefresh] while the app is in front, and on coming back to
/// it. Signed out (or before the privacy notice is accepted) it asks the
/// server nothing: no screen shown then needs the market's hours. Watch once
/// from the widget tree, like the socket and push lifecycles.
final marketCalendarLifecycleProvider = Provider<void>((ref) {
  if (!ref.watch(appInUseProvider)) return;
  final loader = ref.watch(marketCalendarLoaderProvider);
  // Signed in again: a fresh status, unless one came in the last minute.
  unawaited(
    loader.started ? loader.refresh(minGap: kMarketResumeGap) : loader.start(),
  );
  final timer = Timer.periodic(kMarketStatusRefresh, (_) {
    final state = WidgetsBinding.instance.lifecycleState;
    if (state == null || state == AppLifecycleState.resumed) {
      unawaited(loader.refresh());
    }
  });
  final lifecycle = AppLifecycleListener(
    onResume: () => unawaited(loader.refresh(minGap: kMarketResumeGap)),
  );
  ref.onDispose(() {
    timer.cancel();
    lifecycle.dispose();
  });
});
