import 'dart:async';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart'
    show Color, MaterialPageRoute, Widget, WidgetsBinding;
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/app_front.dart';
import '../../core/navigation.dart';
import '../../core/preferences.dart';
import '../../data/models/challenge.dart';
import '../auth/auth_controller.dart';
import '../challenge/challenge_repository.dart';
import '../home/screens/shell_screen.dart'
    show quizTabIndex, shellTabIndexProvider;
import '../news/live/live_models.dart' show liveBlogKind;
import '../news/screens/news_reader_screen.dart';
import '../quiz/screens/quiz_screen.dart';
import '../ticks/ticks_providers.dart';
import 'notification_target.dart';
import 'notifications_provider.dart';
import 'notifications_repository.dart';

// FCM tokens: firebase_messaging 17 deprecates getToken, deleteToken and
// onTokenRefresh in favour of register() and onRegistered, which hand out a
// Firebase Installation ID (FID) instead of a registration token. The server
// stores and sends to registration tokens (FCM HTTP v1), so the app keeps
// the token calls, still supported in 17.x, until the server can send to
// FIDs. Each use is marked `ignore: deprecated_member_use`.

const _androidChannel = AndroidNotificationChannel(
  'stockvirtue_default',
  'StockVirtue',
  description: 'Order fills, price alerts, reminders and updates.',
  importance: Importance.high,
);

/// News pushes have their own channel (the server names it in each push),
/// so readers can silence news in Android settings without losing order
/// fills and price alerts.
const _newsChannel = AndroidNotificationChannel(
  'stockvirtue_news',
  'News alerts',
  description:
      'Breaking news, editors’ picks and stories about stocks you follow.',
  importance: Importance.high,
);

/// The daily challenge's reminder and result (the server names it too): not
/// urgent, so no pop-up over another app, and a switch of its own in
/// Android's settings.
const _challengeChannel = AndroidNotificationChannel(
  'stockvirtue_challenge',
  'Daily challenge',
  description: 'The morning reminder and the day’s result.',
  importance: Importance.defaultImportance,
);

/// A news push's story: from FCM data, or a local notification's payload.
/// Every kind of news push (breaking news, an editor's pick, a stock you
/// follow) carries the same data, {type: 'news', slug, articleId,
/// campaignId}, so any of them opens its story, in old app versions too.
typedef NewsTap = ({String slug, String? campaignId});

NewsTap? _newsFromData(Map<String, dynamic> data) {
  final slug = data['slug'];
  if (data['type'] != 'news' || slug is! String || slug.isEmpty) return null;
  final campaign = data['campaignId'];
  return (slug: slug, campaignId: campaign is String ? campaign : null);
}

NewsTap? _newsFromPayload(String? payload) {
  if (payload == null || !payload.startsWith('news|')) return null;
  final parts = payload.split('|');
  if (parts.length < 2 || parts[1].isEmpty) return null;
  return (
    slug: parts[1],
    campaignId: parts.length > 2 && parts[2].isNotEmpty ? parts[2] : null,
  );
}

/// Shows OS notifications and manages the FCM device token. Transport only:
/// the backend decides what/when to notify; this displays what arrives and
/// keeps the device token registered so background pushes reach a closed app.
class PushService {
  final _local = FlutterLocalNotificationsPlugin();
  bool _localReady = false;

  /// Called when a notification the app displayed is tapped: a news one,
  /// and any other that opens a screen.
  void Function(NewsTap tap)? onNewsTap;
  void Function(Widget target)? onTargetTap;

  Future<void> _ensureLocal() async {
    if (_localReady) return;
    // Status-bar icons are alpha-only: a white "SV" silhouette, not the
    // full-colour launcher icon (which would show as a white square).
    const init = InitializationSettings(
      android: AndroidInitializationSettings('@drawable/ic_stat_notify'),
      iOS: DarwinInitializationSettings(),
    );
    await _local.initialize(
      init,
      onDidReceiveNotificationResponse: (response) {
        final tap = _newsFromPayload(response.payload);
        if (tap != null) {
          onNewsTap?.call(tap);
          return;
        }
        final target = targetOfPayload(response.payload);
        if (target != null) onTargetTap?.call(target);
      },
    );
    final android = _local.resolvePlatformSpecificImplementation<
        AndroidFlutterLocalNotificationsPlugin>();
    await android?.createNotificationChannel(_androidChannel);
    await android?.createNotificationChannel(_newsChannel);
    await android?.createNotificationChannel(_challengeChannel);
    _localReady = true;
  }

  /// Creates the notification channels before any push arrives, so a news
  /// push received while the app is closed lands in "News alerts".
  Future<void> prepare() async {
    try {
      await _ensureLocal();
    } catch (e) {
      if (kDebugMode) debugPrint('[Push] local setup failed: $e');
    }
  }

  /// What a notification the app displayed carried, if tapping it is what
  /// launched the app.
  Future<String?> launchPayload() async {
    try {
      await _ensureLocal();
      final details = await _local.getNotificationAppLaunchDetails();
      if (details?.didNotificationLaunchApp != true) return null;
      return details?.notificationResponse?.payload;
    } catch (_) {
      return null;
    }
  }

  /// Display an OS notification (used for realtime socket events while the app
  /// is in the foreground; background FCM messages are shown by the OS itself).
  /// Tapped, it opens the story ([news]) or [payload]'s screen. The daily
  /// [challenge] has one place in the shade: its result replaces the
  /// morning's reminder, as the server's own pushes do. So has each live
  /// blog ([liveTag], the server's tag for it), in the news channel.
  Future<void> show(
    String title,
    String body, {
    NewsTap? news,
    String? payload,
    bool challenge = false,
    String? liveTag,
  }) async {
    if (title.isEmpty) return;
    try {
      await _ensureLocal();
      final channel = challenge
          ? _challengeChannel
          : news == null && liveTag == null
          ? _androidChannel
          : _newsChannel;
      final tag = challenge ? challengeKind : liveTag;
      await _local.show(
        tag != null
            ? 0
            : DateTime.now().millisecondsSinceEpoch.remainder(1 << 31),
        title,
        body,
        NotificationDetails(
          android: AndroidNotificationDetails(
            channel.id,
            channel.name,
            channelDescription: channel.description,
            importance: channel.importance,
            priority: challenge ? Priority.defaultPriority : Priority.high,
            tag: tag,
            color: const Color(0xFF22D38A), // brand emerald accent
            styleInformation: news == null && liveTag == null
                ? null
                : BigTextStyleInformation(body),
          ),
          iOS: const DarwinNotificationDetails(),
        ),
        payload: news == null
            ? payload
            : 'news|${news.slug}|${news.campaignId ?? ''}',
      );
    } catch (e) {
      if (kDebugMode) debugPrint('[Push] show failed: $e');
    }
  }

  /// Takes this app's notifications off the phone's notification shade
  /// (after "Clear all" in the app). Best effort.
  Future<void> clearShown() async {
    try {
      await _ensureLocal();
      await _local.cancelAll();
    } catch (e) {
      if (kDebugMode) debugPrint('[Push] clear failed: $e');
    }
  }

  /// On sign-out, while still signed in: tells the server to stop pushing to
  /// this phone, then drops the FCM token so the next account gets a fresh
  /// one. Best effort and quick — never holds up signing out.
  Future<void> forgetDevice(NotificationsRepository repo) async {
    try {
      final token = await FirebaseMessaging.instance
          // ignore: deprecated_member_use
          .getToken()
          .timeout(const Duration(seconds: 3));
      if (token != null) {
        await repo
            .unregisterDevice(token)
            .timeout(const Duration(seconds: 4));
      }
    } catch (e) {
      if (kDebugMode) debugPrint('[Push] unregister failed: $e');
    }
    try {
      // Even if the server didn't hear us, FCM now refuses the old token,
      // so the next send drops it there.
      await FirebaseMessaging.instance
          // ignore: deprecated_member_use
          .deleteToken()
          .timeout(const Duration(seconds: 3));
    } catch (_) {}
  }

  /// Deletes this phone's FCM token, so a token the server still holds stops
  /// working (signing out with an expired session, or after deleting the
  /// account). Never throws.
  Future<void> dropLocalToken() async {
    try {
      await FirebaseMessaging.instance
          // ignore: deprecated_member_use
          .deleteToken()
          .timeout(const Duration(seconds: 3));
    } catch (_) {}
  }

  /// Request notification permission and return the FCM token (or null when
  /// messaging isn't available — web/desktop/unconfigured).
  Future<String?> requestAndGetToken() async {
    try {
      final m = FirebaseMessaging.instance;
      await m.requestPermission();
      // ignore: deprecated_member_use
      return await m.getToken();
    } catch (e) {
      if (kDebugMode) debugPrint('[Push] getToken failed: $e');
      return null;
    }
  }
}

final pushServiceProvider = Provider<PushService>((ref) => PushService());

/// Opens a story from a tapped news push, on top of whatever is showing.
void _openNews(NewsTap tap) {
  void go() {
    rootNavigatorKey.currentState?.push(
      MaterialPageRoute(
        builder: (_) =>
            NewsReaderScreen(slug: tap.slug, campaignId: tap.campaignId),
      ),
    );
  }

  // On a cold start the navigator may not be built yet.
  if (rootNavigatorKey.currentState == null) {
    WidgetsBinding.instance.addPostFrameCallback((_) => go());
  } else {
    go();
  }
}

/// Opens the screen of a tapped notification ([notificationTarget]), like
/// [_openNews].
void _openTarget(Widget target) {
  void go() {
    rootNavigatorKey.currentState?.push(
      MaterialPageRoute(builder: (_) => target),
    );
  }

  if (rootNavigatorKey.currentState == null) {
    WidgetsBinding.instance.addPostFrameCallback((_) => go());
  } else {
    go();
  }
}

/// The screen an FCM push opens (its data holds the kind, and every value as
/// a string), or null.
Widget? _targetOf(Map<String, dynamic> data) =>
    notificationTarget(data['kind'] as String?, data);

/// Wires push end-to-end while a user is signed in and has accepted the
/// current privacy notice (until then the server refuses the device token,
/// under the app notice gate, and the app is behind the notice screen; it
/// starts once the notice is accepted):
///  • registers/refreshes the FCM device token with the backend (so background
///    pushes reach the device),
///  • shows an OS notification + prepends to the inbox for realtime socket
///    `notification` events (foreground),
///  • refreshes the inbox when a foreground FCM message arrives, and shows
///    the pushes that only come by FCM: news and the daily challenge, each
///    on its own channel,
///  • opens what a tapped push is about (app closed, in the background, or
///    showing): the story of a news push, else [notificationTarget].
/// Watch once from the widget tree, like [socketLifecycleProvider].
final pushLifecycleProvider = Provider<void>((ref) {
  final push = ref.read(pushServiceProvider);
  final subs = <StreamSubscription<dynamic>>[];
  String? registeredToken;
  var launchChecked = false;

  /// What a tapped push opens: the daily challenge's switches to the Quiz
  /// tab (rather than a second Quiz page over it), the rest open a page.
  void open(Widget target) {
    if (target is! QuizScreen) return _openTarget(target);
    void go() {
      rootNavigatorKey.currentState?.popUntil((r) => r.isFirst);
      ref.read(shellTabIndexProvider.notifier).state = quizTabIndex;
    }

    if (rootNavigatorKey.currentState == null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => go());
    } else {
      go();
    }
  }

  push
    ..onNewsTap = _openNews
    ..onTargetTap = open;

  Future<void> registerToken() async {
    final token = await push.requestAndGetToken();
    if (token == null || token == registeredToken) return;
    try {
      await ref
          .read(notificationsRepositoryProvider)
          .registerDevice(token, _platform());
      registeredToken = token;
    } catch (e) {
      if (kDebugMode) debugPrint('[Push] register failed: $e');
    }
  }

  /// A push tapped while the app was closed launched it: open the story
  /// (once per launch, not again after signing out and back in).
  Future<void> openLaunchTap() async {
    if (launchChecked) return;
    launchChecked = true;
    try {
      final initial = await FirebaseMessaging.instance.getInitialMessage();
      final tap = initial == null ? null : _newsFromData(initial.data);
      if (tap != null) {
        _openNews(tap);
        return;
      }
      final target = initial == null ? null : _targetOf(initial.data);
      if (target != null) {
        open(target);
        return;
      }
    } catch (_) {}
    final payload = await push.launchPayload();
    final news = _newsFromPayload(payload);
    if (news != null) {
      _openNews(news);
      return;
    }
    final target = targetOfPayload(payload);
    if (target != null) open(target);
  }

  void start() {
    push.prepare();
    registerToken();
    openLaunchTap();
    // FCM token rotation → re-register.
    try {
      // ignore: deprecated_member_use
      subs.add(FirebaseMessaging.instance.onTokenRefresh.listen((_) {
        registeredToken = null;
        registerToken();
      }));
    } catch (_) {}
    // Foreground FCM: the socket already displays inbox notifications, so
    // just reconcile the inbox (covers the rare case the socket is
    // momentarily disconnected). News and the daily challenge only come by
    // FCM, so show them.
    try {
      subs.add(FirebaseMessaging.onMessage.listen((message) {
        final news = _newsFromData(message.data);
        if (news != null) {
          push.show(
            message.notification?.title ?? 'StockVirtue news',
            message.notification?.body ?? '',
            news: news,
          );
          return;
        }
        final kind = message.data['kind'] as String?;
        // A live blog's update or start: like news, shown (one at a time
        // for each live blog) and opening the live blog when tapped.
        if (kind == liveBlogKind) {
          final blog = message.data['liveBlogId'];
          push.show(
            message.notification?.title ?? 'StockVirtue live',
            message.notification?.body ?? '',
            payload: notificationPayload(kind, message.data),
            liveTag: blog is String && blog.isNotEmpty ? 'live-$blog' : null,
          );
          return;
        }
        if (kind == challengeKind) {
          push.show(
            message.notification?.title ?? '',
            message.notification?.body ?? '',
            payload: notificationPayload(kind, message.data),
            challenge: true,
          );
          ref.read(challengeProvider.notifier).refresh();
          return;
        }
        ref.read(notificationsProvider.notifier).refresh();
      }));
    } catch (_) {}
    // A push tapped while the app was in the background.
    try {
      subs.add(FirebaseMessaging.onMessageOpenedApp.listen((message) {
        final news = _newsFromData(message.data);
        if (news != null) {
          _openNews(news);
          return;
        }
        final target = _targetOf(message.data);
        if (target != null) open(target);
      }));
    } catch (_) {}
    // Realtime server notifications over the app's Socket.IO connection.
    // Off the screen (it stays open a short while) Android shows the same
    // one from FCM, so showing it here too made two of it.
    subs.add(ref.read(ticksServiceProvider).notifications.listen((json) {
      final kind = kindFromServer(json['kind'] as String?);
      if (appInFront && !ref.read(prefsProvider).isMuted(kind)) {
        push.show(
          (json['title'] as String?) ?? '',
          (json['body'] as String?) ?? '',
          payload: notificationPayload(json['kind'] as String?, json['data']),
        );
      }
      ref.read(notificationsProvider.notifier).onRealtime(json);
    }));
  }

  void stop() {
    for (final s in subs) {
      s.cancel();
    }
    subs.clear();
  }

  ref.onDispose(stop);
  ref.listen(authControllerProvider, (_, _) {
    final user = ref.read(authControllerProvider).value;
    final active = user != null && !user.needsPrivacyNotice;
    if (active && subs.isEmpty) {
      start();
    } else if (!active && subs.isNotEmpty) {
      stop();
    }
  }, fireImmediately: true);
});

String _platform() =>
    defaultTargetPlatform == TargetPlatform.iOS ? 'ios' : 'android';
