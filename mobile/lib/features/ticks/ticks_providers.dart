import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/app_front.dart';
import '../../core/config.dart';
import '../../data/api_client.dart';
import '../../data/auth_storage.dart';
import '../../data/models/tick.dart';
import '../auth/auth_controller.dart';
import '../notifications/notifications_provider.dart';
import '../orders/orders_providers.dart';
import '../portfolio/portfolio_providers.dart';
import 'ticks_service.dart';

final ticksServiceProvider = Provider<TicksService>((ref) {
  final service = TicksService();
  ref.onDispose(service.dispose);
  return service;
});

/// How long the live connection stays open after the app leaves the screen:
/// a quick look at another app, or a full-screen ad, finds it running.
const kLiveAwayGrace = Duration(seconds: 30);

/// Connects the Socket.IO client while a user is signed in and has accepted
/// the current privacy notice, and disconnects otherwise: on sign-out, and
/// while a notice waits to be accepted (the server refuses the socket then,
/// under the app notice gate, and the app is behind the notice screen
/// anyway). It connects once the notice is accepted.
///
/// Off the screen it closes after [kLiveAwayGrace]: prices nobody sees would
/// only use the phone's battery and data, and the server pushes a fill or an
/// alert to the phone by itself (FCM). Back on the screen it connects again,
/// and fetches what changed meanwhile. Watch this from the top of the widget
/// tree.
final socketLifecycleProvider = Provider<void>((ref) {
  final service = ref.read(ticksServiceProvider);
  // Whose connection it is: never carried over to someone else's.
  String? userId;
  // When the app left the screen; null while it's on it.
  DateTime? leftAt = appInFront ? null : DateTime.now();
  Timer? closing;
  // Back after a while away, and not caught up with it yet.
  var behind = false;

  void sync() {
    final user = ref.read(authControllerProvider).value;
    final id = user == null || user.needsPrivacyNotice ? null : user.id;
    if (userId != null && userId != id) service.disconnect();
    userId = id;
    if (id == null || leftAt != null) return;
    service.connect(
      defaultApiBaseUrl(),
      () => freshAccessToken(
        ref.read(apiClientProvider).dio,
        ref.read(authStorageProvider),
      ),
    );
  }

  void close() {
    service.suspend();
    behind = true;
  }

  final front = watchAppFront((inFront) {
    closing?.cancel();
    if (!inFront) {
      leftAt = DateTime.now();
      closing = Timer(kLiveAwayGrace, close);
      return;
    }
    final left = leftAt;
    leftAt = null;
    // Android may have frozen the app before the timer ran: the old
    // connection can look open and be long gone.
    if (left != null && DateTime.now().difference(left) >= kLiveAwayGrace) {
      close();
    }
    sync();
  });

  final states = service.connectionState.listen((connected) {
    // Once connected, not before: the network is there by then.
    if (!connected || !behind) return;
    behind = false;
    unawaited(_catchUp(ref));
  });

  ref.onDispose(() {
    front.dispose();
    closing?.cancel();
    states.cancel();
  });
  ref.listen(authControllerProvider, (_, _) => sync(), fireImmediately: true);
});

/// What the server told this account while the app was away: the inbox, and
/// if an order was filled among it, the portfolio and orders it changed.
Future<void> _catchUp(Ref ref) async {
  List<AppNotification> inbox() =>
      ref.read(notificationsProvider).value ?? const [];
  final known = {for (final n in inbox()) n.id};
  try {
    await ref.read(notificationsProvider.notifier).refresh();
  } catch (_) {
    return; // Still there the next time the inbox is opened.
  }
  if (!ref.mounted) return;
  final filled = inbox().any(
    (n) => n.kind == AppNotificationKind.orderFilled && !known.contains(n.id),
  );
  if (!filled) return;
  ref
    ..invalidate(portfolioProvider)
    ..invalidate(ordersListProvider)
    ..invalidate(todayPnlProvider);
}

/// Map of `${exchange}:${token}` → latest tick. Components watch this with
/// `.select((m) => m[key])` to rebuild only when their own row updates.
///
/// At busy times a full screen gets dozens of ticks a second, and each one
/// used to copy this map and wake every widget that watches it. Ticks that
/// come close together now go out together: the first at once, then whatever
/// came meanwhile every [kTicksTogether], which still reads as live.
class LatestTicks extends Notifier<Map<String, Tick>> {
  final _waiting = <String, Tick>{};
  Timer? _pause;

  @override
  Map<String, Tick> build() {
    final service = ref.watch(ticksServiceProvider);
    final ticks = service.ticks.listen((tick) {
      _waiting[tick.key] = tick;
      if (_pause == null) _publish();
    });
    ref.onDispose(() {
      ticks.cancel();
      _pause?.cancel();
      _pause = null;
      _waiting.clear();
    });
    return {};
  }

  void _publish() {
    state = {...state, ..._waiting};
    _waiting.clear();
    _pause = Timer(kTicksTogether, () {
      _pause = null;
      if (_waiting.isNotEmpty) _publish();
    });
  }
}

/// The shortest time between two updates of the prices on the screen.
const kTicksTogether = Duration(milliseconds: 150);

final latestTicksProvider =
    NotifierProvider<LatestTicks, Map<String, Tick>>(LatestTicks.new);

final socketConnectedProvider = StreamProvider<bool>((ref) {
  return ref.watch(ticksServiceProvider).connectionState;
});
