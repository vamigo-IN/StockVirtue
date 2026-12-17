import 'package:firebase_analytics/firebase_analytics.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import 'secure_storage.dart';

/// Thin, crash-safe wrapper around Firebase Analytics.
///
/// Collection is OFF until the signed-in person allows app analytics (DPDP
/// Act 2023: consent per purpose). It is never linked to their account and
/// never records their trades; the advertising ID is not collected (see
/// AndroidManifest.xml).
///
/// Every call is guarded so the app behaves identically when Firebase isn't
/// configured (the dev / email-OTP fallback in [initFirebase]) — analytics
/// simply no-ops instead of throwing or blanking the UI. Initialise once in
/// `main()` after Firebase, then use the [instance] anywhere.
class Analytics {
  Analytics._();
  static final Analytics instance = Analytics._();

  FirebaseAnalytics? _fa;

  /// Navigator observer that auto-logs `screen_view` for named routes. Falls
  /// back to a no-op observer when analytics is unavailable, so it's always
  /// safe to pass to `MaterialApp.navigatorObservers`.
  NavigatorObserver _observer = NavigatorObserver();
  NavigatorObserver get navigatorObserver => _observer;

  bool get enabled => _fa != null;

  /// Call once after `Firebase.initializeApp()`. Safe to call when Firebase
  /// failed to initialise — it just leaves analytics disabled.
  Future<void> init() async {
    try {
      final fa = FirebaseAnalytics.instance;
      // Off until [setCollection] says the person agreed.
      await fa.setAnalyticsCollectionEnabled(false);
      _fa = fa;
      _observer = FirebaseAnalyticsObserver(analytics: fa);
      if (kDebugMode) debugPrint('[analytics] enabled');
    } catch (err) {
      // No Firebase app / unsupported platform — stay disabled, never throw.
      if (kDebugMode) debugPrint('[analytics] unavailable: $err');
    }
  }

  /// Set while this phone holds no analytics data: it was cleared, and
  /// collection hasn't been on since.
  static const _clearedKey = 'stockvirtue.analytics.cleared';

  /// The last [setCollection], which the next one waits for.
  Future<void> _setting = Future<void>.value();

  /// Turns collection on only with the person's consent. Turning it off also
  /// clears what this phone collected so far, but only when there can be
  /// something: the app says "off" at every start for whoever didn't agree,
  /// and clearing rewrites Firebase's database on the phone each time.
  Future<void> setCollection(bool allowed) async {
    if (!enabled) return;
    await (_setting = _setting.then((_) => _guard(() async {
          if (allowed) {
            // The mark goes first: it must never outlive the first event.
            await appSecureStorage.delete(key: _clearedKey);
            await _fa!.setAnalyticsCollectionEnabled(true);
            return;
          }
          await _fa!.setAnalyticsCollectionEnabled(false);
          if (await _isCleared()) return;
          await _fa!.resetAnalyticsData();
          await appSecureStorage.write(key: _clearedKey, value: '1');
        })));
  }

  Future<bool> _isCleared() async {
    try {
      return await appSecureStorage.read(key: _clearedKey) != null;
    } catch (_) {
      return false; // Can't tell: clear.
    }
  }

  /// Standard `login` event.
  Future<void> logLogin(String method) =>
      _guard(() => _fa!.logLogin(loginMethod: method));

  /// Standard `sign_up` event.
  Future<void> logSignUp(String method) =>
      _guard(() => _fa!.logSignUp(signUpMethod: method));

  Future<void> logLogout() => logEvent('logout');

  /// A placed order: only its kind, never what was traded or for how much.
  Future<void> logTrade({
    required String side,
    required String orderType,
    required String status,
  }) {
    return logEvent('order_placed', {
      'side': side,
      'order_type': orderType,
      'status': status,
    });
  }

  /// Manual screen view (for tab switches inside an IndexedStack, which the
  /// route observer can't see).
  Future<void> logScreen(String name) =>
      _guard(() => _fa!.logScreenView(screenName: name));

  /// Generic custom event.
  Future<void> logEvent(String name, [Map<String, Object>? params]) =>
      _guard(() => _fa!.logEvent(name: name, parameters: params));

  Future<void> _guard(Future<void> Function() body) async {
    if (_fa == null) return;
    try {
      await body();
    } catch (err) {
      if (kDebugMode) debugPrint('[analytics] event failed: $err');
    }
  }
}
