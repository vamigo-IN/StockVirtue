import 'dart:async';
import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/config.dart';
import '../../core/navigation.dart';
import '../../core/trading_account.dart';
import '../../data/models/user.dart';
import '../../data/models/watchlist.dart';
import '../auth/auth_controller.dart';
import '../home/screens/shell_screen.dart';
import '../symbol/screens/symbol_detail_screen.dart';
import '../watchlists/screens/watchlist_detail_screen.dart';
import '../watchlists/watchlists_providers.dart';
import 'home_widgets_native.dart';
import 'home_widgets_repository.dart';
import 'screens/home_widgets_screen.dart';
import 'widget_listing.dart';

/// The app takes a new pass for the widgets when theirs is older than this.
/// A pass lasts 90 days, so widgets on a phone the app isn't opened on stop.
const kWidgetPassRenewal = Duration(days: 1);

/// A pass the server turns away this soon after it was taken isn't replaced
/// until this has gone by: a new one would be turned away too, and each try
/// costs the server two calls.
const kWidgetPassRetry = Duration(minutes: 10);

/// How long the app waits, after asking, for the launcher to place a widget:
/// the person may take a moment to say yes, or say no.
const kWidgetPlaceWait = Duration(minutes: 2);

final homeWidgetsNativeProvider = Provider<HomeWidgetsNative>(
  (ref) => HomeWidgetsNative(),
);

/// The clock the widgets' pass is dated by; tests replace it.
final homeWidgetsClockProvider = Provider<DateTime Function()>(
  (ref) => DateTime.now,
);

/// What the Android side last said; null off Android, or before it answered.
class HomeWidgetsStateNotifier extends Notifier<HomeWidgetsState?> {
  @override
  HomeWidgetsState? build() => null;

  Future<HomeWidgetsState?> reload() async {
    final next = await ref.read(homeWidgetsNativeProvider).state();
    if (ref.mounted) state = next;
    return next;
  }
}

final homeWidgetsStateProvider =
    NotifierProvider<HomeWidgetsStateNotifier, HomeWidgetsState?>(
      HomeWidgetsStateNotifier.new,
    );

/// Places widgets, sets what they show, and gets them their pass.
class HomeWidgetsController {
  HomeWidgetsController(this._ref);

  final Ref _ref;

  HomeWidgetsNative get _native => _ref.read(homeWidgetsNativeProvider);

  AppUser? get _user {
    final user = _ref.read(authControllerProvider).value;
    return user == null || user.needsPrivacyNotice ? null : user;
  }

  Future<HomeWidgetsState?> _reload() =>
      _ref.read(homeWidgetsStateProvider.notifier).reload();

  /// Takes a new pass when the widgets have none for this person, it's older
  /// than [kWidgetPassRenewal], or it was turned away (and isn't newer than
  /// [kWidgetPassRetry]). Never throws.
  Future<void> ensurePass(HomeWidgetsState state) async {
    final user = _user;
    if (user == null) return;
    final now = _ref.read(homeWidgetsClockProvider)();
    final since = state.since;
    if (state.user == user.id && since != null) {
      final age = now.difference(since);
      // A clock set back makes a pass look newer than it is: a new one then.
      if (!age.isNegative && age < kWidgetPassRenewal) {
        if (!state.refused) return;
        // Turned away as soon as it was taken: the server isn't taking passes
        // now. A new one at once would be turned away too, and the widgets
        // would ask for another, and another (the server answers in ms).
        if (age < kWidgetPassRetry) return;
      }
    }
    try {
      final pass = await _ref.read(homeWidgetsRepositoryProvider).takePass();
      // Signed out, or someone else signed in, meanwhile.
      if (pass == null || _user?.id != user.id) return;
      await _native.setAccount(
        user: user.id,
        baseUrl: defaultApiBaseUrl(),
        pass: pass.token,
        since: now,
      );
    } catch (_) {
      // Offline: the widgets ask the person to open the app, and the next
      // visit tries again.
    }
  }

  /// Asks the phone to place a widget showing [config]. False when the
  /// phone can't: the person adds it from the home screen instead.
  Future<bool> _place(
    Map<String, Object?> config, {
    List<Map<String, Object?>> seed = const [],
  }) async {
    final state = await _reload();
    if (state == null) return false;
    await ensurePass(state);
    return _native.pin(config, seed: seed);
  }

  Future<bool> addStock(
    Map<String, Object?> listing, {
    Map<String, Object?>? seed,
  }) => _place({'kind': 'stock', 'listing': listing}, seed: [?seed]);

  Future<bool> addList(Watchlist list) => _place(listWidgetConfig(list));

  Future<bool> addMarket() => _place(const {'kind': 'market', 'hide': false});

  /// Ends the waits of [placedAfter] when the app goes.
  final _waits = <void Function()>{};

  void _dispose() {
    for (final stop in [..._waits]) {
      stop();
    }
  }

  /// The ids of the widgets on the home screen now; null off Android.
  Future<Set<int>?> placedIds() async =>
      (await _reload())?.widgets.map((w) => w.id).toSet();

  /// The widget of [kind] the launcher placed since [before] (the ids then),
  /// once it's there with what it shows; null when none comes within
  /// [kWidgetPlaceWait] (the person said no, say). The widgets' sync reads
  /// the phone again when one comes and when the app is back in front.
  Future<PlacedWidget?> placedAfter(HomeWidgetKind kind, Set<int> before) {
    final done = Completer<PlacedWidget?>();
    Timer? unset;
    void end(PlacedWidget? widget) {
      if (!done.isCompleted) done.complete(widget);
    }

    void look(HomeWidgetsState? state) {
      for (final w in state?.widgets ?? const <PlacedWidget>[]) {
        if (w.kind != kind || before.contains(w.id)) continue;
        if (w.config != null) return end(w);
        // On the screen, and told what it shows a moment later
        // (HomeWidgets.kt): as it is, if that doesn't come.
        unset ??= Timer(const Duration(seconds: 3), () => end(w));
      }
    }

    final sub = _ref.listen<HomeWidgetsState?>(
      homeWidgetsStateProvider,
      (_, next) => look(next),
      fireImmediately: true,
    );
    final timeout = Timer(kWidgetPlaceWait, () => end(null));
    void stop() => end(null);
    _waits.add(stop);
    return done.future.whenComplete(() {
      _waits.remove(stop);
      sub.close();
      timeout.cancel();
      unset?.cancel();
    });
  }

  /// Sets a placed widget to show [config].
  Future<bool> _set(
    int id,
    Map<String, Object?> config, {
    List<Map<String, Object?>> seed = const [],
  }) async {
    final done = await _native.configure(id, config, seed: seed);
    await _reload();
    return done;
  }

  Future<bool> setStock(int id, Map<String, Object?> listing) =>
      _set(id, {'kind': 'stock', 'listing': listing});

  Future<bool> setList(int id, Watchlist list) =>
      _set(id, listWidgetConfig(list));

  /// The market widget's eye: the person's amounts hidden or shown.
  Future<bool> setHidden(int id, bool hide) =>
      _set(id, {'kind': 'market', 'hide': hide});
}

final homeWidgetsControllerProvider = Provider<HomeWidgetsController>((ref) {
  final controller = HomeWidgetsController(ref);
  ref.onDispose(controller._dispose);
  return controller;
});

/// Keeps the home-screen widgets in step with the app while it runs:
///  • their pass, for the person signed in (renewed daily while widgets are
///    placed) and taken away on signing out;
///  • their lists, from the watchlists, while a list widget is placed;
///  • opening what a tapped widget shows: its stock, watchlist, Portfolio,
///    or the choice of what a new widget shows.
/// It looks again when the app comes back to the front and when a widget
/// comes, goes or changes. Android only. Watch once from the widget tree,
/// like [pushLifecycleProvider].
final homeWidgetsSyncProvider = Provider<void>((ref) {
  if (!HomeWidgetsNative.supported) return;
  final native = ref.read(homeWidgetsNativeProvider);
  final widgets = ref.read(homeWidgetsControllerProvider);
  ProviderSubscription<AsyncValue<List<Watchlist>>>? lists;
  Future<void>? running;
  var again = false;

  AppUser? active() {
    final user = ref.read(authControllerProvider).value;
    return user == null || user.needsPrivacyNotice ? null : user;
  }

  void stopLists() {
    lists?.close();
    lists = null;
  }

  Future<void> sync() async {
    if (active() == null) return;
    final state = await ref.read(homeWidgetsStateProvider.notifier).reload();
    if (state == null || !ref.mounted) return;
    if (state.widgets.isEmpty) return stopLists();
    await widgets.ensurePass(state);
    if (!ref.mounted) return;
    if (!state.has(HomeWidgetKind.list)) return stopLists();
    lists ??= ref.listen<AsyncValue<List<Watchlist>>>(watchlistsListProvider, (
      _,
      next,
    ) {
      final value = next.value;
      if (value != null) native.setLists(widgetLists(value));
    }, fireImmediately: true);
  }

  // One sync at a time; a call meanwhile runs it once more after.
  void schedule() {
    if (running != null) {
      again = true;
      return;
    }
    running = () async {
      do {
        again = false;
        try {
          await sync();
        } catch (_) {}
      } while (again && ref.mounted);
    }().whenComplete(() => running = null);
  }

  Future<void> openLaunched() async {
    final payload = await native.launched();
    if (payload != null && ref.mounted) openWidgetTap(ref, payload);
  }

  native
    ..onOpen = (payload) async {
      if (active() == null) return false;
      openWidgetTap(ref, payload);
      return true;
    }
    ..onChanged = schedule
    ..listen();

  final lifecycle = AppLifecycleListener(onResume: schedule);
  ref.onDispose(() {
    lifecycle.dispose();
    stopLists();
    native
      ..onOpen = null
      ..onChanged = null;
  });

  ref.listen<AsyncValue<AppUser?>>(authControllerProvider, (_, next) {
    // Still starting, or the saved sign-in couldn't be checked: nothing
    // said about the person yet.
    if (next.isLoading || next.hasError) return;
    final user = next.value;
    if (user == null) {
      stopLists();
      unawaited(native.clearAccount());
      return;
    }
    if (user.needsPrivacyNotice) return;
    schedule();
    unawaited(openLaunched());
  }, fireImmediately: true);
});

/// Opens what a tapped widget shows: [payload] from the Android side
/// (WidgetViews.kt's Taps).
void openWidgetTap(Ref ref, String payload) {
  final Map<String, dynamic> json;
  try {
    final decoded = jsonDecode(payload);
    if (decoded is! Map) return;
    json = Map<String, dynamic>.from(decoded);
  } catch (_) {
    return;
  }
  switch (json['open']) {
    case 'listing':
      final screen = _listingScreen(json['listing']);
      if (screen != null) _push(screen);
    case 'watchlist':
      final id = json['id'];
      if (id is String && id.isNotEmpty) {
        _push(WatchlistDetailScreen(watchlistId: id));
      }
    case 'portfolio':
      // "My day" is the person's own account, never a tournament's.
      ref.read(tradingAccountProvider.notifier).leave();
      _toTab(ref, 1);
    case 'choose':
      final kind = HomeWidgetKind.of(json['kind'] as String?);
      final id = json['widget'];
      if (kind != null && id is int) {
        _push(HomeWidgetsScreen(choose: (id: id, kind: kind)));
      }
  }
}

Widget? _listingScreen(Object? listing) {
  if (listing is! Map) return null;
  String? text(String key) {
    final value = listing[key];
    return value is String && value.isNotEmpty ? value : null;
  }

  final symbol = text('symbol');
  final token = text('symboltoken');
  final exchange = text('exchange');
  if (symbol == null || token == null || exchange == null) return null;
  return SymbolDetailScreen(
    symbol: symbol,
    tradingsymbol: text('tradingsymbol') ?? symbol,
    symboltoken: token,
    exchange: exchange,
  );
}

// On a cold start the navigator may not be built yet.
void _whenReady(void Function() go) {
  if (rootNavigatorKey.currentState == null) {
    WidgetsBinding.instance.addPostFrameCallback((_) => go());
  } else {
    go();
  }
}

void _push(Widget screen) => _whenReady(
  () => rootNavigatorKey.currentState?.push(
    MaterialPageRoute<void>(builder: (_) => screen),
  ),
);

void _toTab(Ref ref, int tab) => _whenReady(() {
  rootNavigatorKey.currentState?.popUntil((route) => route.isFirst);
  ref.read(shellTabIndexProvider.notifier).state = tab;
});
