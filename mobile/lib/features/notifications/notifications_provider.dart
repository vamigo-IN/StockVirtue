import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/notification_kinds.dart';
import '../../core/preferences.dart';
import 'notifications_repository.dart';

// AppNotificationKind lives in core/notification_kinds.dart so the core
// preferences module can reference it without a feature ↔ core cycle.
export '../../core/notification_kinds.dart' show AppNotificationKind;

/// Maps a backend notification `kind` string to the client's display enum.
/// The server uses: info | order | price | achievement | reminder | admin |
/// trade-summary | corporate-action | report-card.
AppNotificationKind kindFromServer(String? kind) {
  switch (kind) {
    case 'order':
      return AppNotificationKind.orderFilled;
    case 'price':
      return AppNotificationKind.priceAlert;
    case 'trade-summary':
      return AppNotificationKind.tradeSummary;
    case 'corporate-action':
      return AppNotificationKind.corporateAction;
    case 'report-card':
      return AppNotificationKind.reportCard;
    // achievement / reminder / admin / info all render with the info style.
    default:
      return AppNotificationKind.info;
  }
}

class AppNotification {
  final String id;
  final AppNotificationKind kind;

  /// The server's own word for the kind, which says what a tap opens
  /// (notificationTarget); null for one made on this phone.
  final String? serverKind;
  final String title;
  final String body;
  final DateTime at;
  final bool read;

  /// The server's payload for this notification (e.g. a daily trade
  /// summary's window and totals); null when it has none.
  final Map<String, dynamic>? data;

  const AppNotification({
    required this.id,
    required this.kind,
    this.serverKind,
    required this.title,
    required this.body,
    required this.at,
    this.read = false,
    this.data,
  });

  AppNotification copyWith({bool? read}) => AppNotification(
        id: id,
        kind: kind,
        serverKind: serverKind,
        title: title,
        body: body,
        at: at,
        read: read ?? this.read,
        data: data,
      );

  /// From a `/notifications` inbox row.
  static AppNotification fromServer(Map<String, dynamic> json) {
    return AppNotification(
      id: json['id'] as String,
      kind: kindFromServer(json['kind'] as String?),
      serverKind: json['kind'] as String?,
      title: (json['title'] as String?) ?? '',
      body: (json['body'] as String?) ?? '',
      at: DateTime.tryParse(json['createdAt'] as String? ?? '') ??
          DateTime.now(),
      read: json['read'] as bool? ?? false,
      data: json['data'] is Map
          ? Map<String, dynamic>.from(json['data'] as Map)
          : null,
    );
  }
}

/// Server-backed notification inbox. The backend owns the notifications
/// (fills, alerts, achievements, market-close reminders, admin broadcasts);
/// this fetches them, marks them read, deletes them (swiped away, or Clear
/// all: for good, so they never come back), and accepts real-time inserts
/// pushed over the Socket.IO connection.
class NotificationsNotifier extends AsyncNotifier<List<AppNotification>> {
  /// Taken out of the list (swiped away, cleared): a refresh or a late
  /// real-time copy never brings them back, even while the server delete is
  /// still on its way or waits out an Undo.
  final _hidden = <String>{};

  @override
  Future<List<AppNotification>> build() async {
    final rows = await ref.read(notificationsRepositoryProvider).list();
    return rows
        .map(AppNotification.fromServer)
        .where((n) => !_hidden.contains(n.id))
        .toList();
  }

  /// Re-fetch from the server, preserving any optimistic client-only entries
  /// (order placed/cancelled/rejected etc.) the server doesn't persist. Server
  /// rows are the source of truth for everything else.
  Future<void> refresh() async {
    final rows = await ref.read(notificationsRepositoryProvider).list();
    final serverList = rows
        .map(AppNotification.fromServer)
        .where((n) => !_hidden.contains(n.id))
        .toList();
    final localOnly = (state.value ?? const <AppNotification>[])
        .where((n) => n.id.startsWith('local:'));
    final merged = [...localOnly, ...serverList]
      ..sort((a, b) => b.at.compareTo(a.at));
    state = AsyncData(merged);
  }

  /// Optimistic, client-side-only notification for events the server doesn't
  /// emit (order placed / cancelled / rejected, basket & strategy results,
  /// local welcome messages). Server-generated events (fills, alerts,
  /// achievements, reminders, admin) arrive via [onRealtime] / [refresh].
  Future<void> push({
    required AppNotificationKind kind,
    required String title,
    required String body,
  }) async {
    // Respect the user's per-kind mute toggles (Settings → Notifications).
    if (ref.read(prefsProvider).isMuted(kind)) return;
    final entry = AppNotification(
      id: 'local:${DateTime.now().microsecondsSinceEpoch}',
      kind: kind,
      title: title,
      body: body,
      at: DateTime.now(),
    );
    final current = state.value ?? const <AppNotification>[];
    state = AsyncData([entry, ...current].take(60).toList());
  }

  /// Takes [id] out of the list for now (swiped away) and returns it:
  /// [restore] puts it back (Undo), [delete] deletes it for good.
  AppNotification? hide(String id) {
    final list = state.value ?? const <AppNotification>[];
    final index = list.indexWhere((n) => n.id == id);
    if (index < 0) return null;
    _hidden.add(id);
    state = AsyncData([...list]..removeAt(index));
    return list[index];
  }

  /// Puts back one that [hide] took out (Undo, or its delete failed).
  void restore(AppNotification n) {
    _hidden.remove(n.id);
    final list = state.value ?? const <AppNotification>[];
    if (list.any((e) => e.id == n.id)) return;
    state = AsyncData([...list, n]..sort((a, b) => b.at.compareTo(a.at)));
  }

  /// Deletes one that [hide] took out, on the server too (one only on this
  /// phone just goes). Throws when the server can't be reached: the caller
  /// puts it back with [restore].
  Future<void> delete(String id) async {
    _hidden.add(id);
    if (id.startsWith('local:')) return;
    await ref.read(notificationsRepositoryProvider).delete(id);
  }

  /// Clear all, for good: on the server, every notification up to the newest
  /// one shown (one arriving meanwhile stays). Throws when the server can't
  /// be reached, with the list put back.
  Future<void> clear() async {
    final shown = state.value ?? const <AppNotification>[];
    final server = [
      for (final n in shown)
        if (!n.id.startsWith('local:')) n,
    ];
    final ids = {for (final n in server) n.id};
    _hidden.addAll(ids);
    state = const AsyncData([]);
    if (server.isNotEmpty) {
      final newest = server
          .map((n) => n.at)
          .reduce((a, b) => a.isAfter(b) ? a : b);
      try {
        await ref
            .read(notificationsRepositoryProvider)
            .deleteAll(before: newest);
      } catch (_) {
        _hidden.removeAll(ids);
        final now = state.value ?? const <AppNotification>[];
        final there = {for (final n in now) n.id};
        state = AsyncData([
          ...now,
          for (final n in shown)
            if (!there.contains(n.id)) n,
        ]..sort((a, b) => b.at.compareTo(a.at)));
        rethrow;
      }
    }
  }

  /// Prepend a notification delivered in real time. Deduped by id so a
  /// subsequent refresh doesn't double it. A null/absent id (admin broadcast)
  /// triggers a refresh instead, so the caller gets their canonical row.
  Future<void> onRealtime(Map<String, dynamic> json) async {
    final id = json['id'] as String?;
    if (id == null) {
      await refresh();
      return;
    }
    final current = state.value ?? const <AppNotification>[];
    if (_hidden.contains(id) || current.any((n) => n.id == id)) return;
    state = AsyncData([AppNotification.fromServer(json), ...current]);
  }

  Future<void> markAllRead() async {
    final list = state.value ?? const <AppNotification>[];
    state = AsyncData([for (final n in list) n.copyWith(read: true)]);
    try {
      await ref.read(notificationsRepositoryProvider).markAllRead();
    } catch (_) {
      // Best-effort; the next refresh reconciles from the server.
    }
  }
}

final notificationsProvider = AsyncNotifierProvider<NotificationsNotifier,
    List<AppNotification>>(NotificationsNotifier.new);

/// Unread count for the bell badge.
final unreadNotificationsCountProvider = Provider<int>((ref) {
  final list = ref.watch(notificationsProvider).value ?? const [];
  return list.where((n) => !n.read).length;
});
