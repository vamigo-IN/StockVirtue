import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../core/secure_storage.dart';
import '../academy/lesson_progress.dart';
import '../auth/auth_controller.dart';
import '../orders/orders_providers.dart';
import '../portfolio/portfolio_providers.dart';
import '../referral/referrals_repository.dart';
import 'achievements_repository.dart';
import 'badge_definitions.dart';

/// Local cache of the server's unlocked-badge set, keyed PER USER. Lets the
/// achievements UI render offline (a shared device never leaks one account's
/// badges into another's).
class AchievementsStorage {
  AchievementsStorage(this._storage);
  final FlutterSecureStorage _storage;

  String _keyFor(String userId) => 'stockvirtue.achievements.$userId';

  /// Stored set, or null when nothing has ever been cached for this user.
  Future<Set<String>?> read(String userId) async {
    final raw = await _storage.read(key: _keyFor(userId));
    if (raw == null) return null;
    if (raw.isEmpty) return <String>{};
    try {
      return (jsonDecode(raw) as List).cast<String>().toSet();
    } catch (_) {
      return <String>{};
    }
  }

  Future<void> write(String userId, Set<String> ids) async {
    await _storage.write(key: _keyFor(userId), value: jsonEncode(ids.toList()));
  }
}

final achievementsStorageProvider = Provider<AchievementsStorage>((ref) {
  return AchievementsStorage(appSecureStorage);
});

/// Server-authoritative set of unlocked badge ids for the signed-in user.
/// Fetches GET /achievements and falls back to the local cache when offline.
/// Achievement *decisions* are made on the server (off trades, referrals,
/// lessons); this notifier just surfaces and caches them. It notifies
/// nothing: the server's own "Badge unlocked" notification (one per badge,
/// in Notifications) is the only one. (The app used to add its own copy,
/// and a re-sync racing the first one re-announced every badge on each
/// start: the repeated badge notifications of 14 Dec 2026.)
class AchievementsNotifier extends AsyncNotifier<Set<String>> {
  String? _userId;
  bool _fetching = false;

  @override
  Future<Set<String>> build() async {
    final userId = ref.watch(authControllerProvider).value?.id;
    _userId = userId;
    if (userId == null) return <String>{};

    final cached = await ref.read(achievementsStorageProvider).read(userId);

    // The server grants badges off trades, referrals and lessons. Re-sync when
    // any of those change so a fresh unlock appears promptly.
    // The orders list reloads after a trade; "Load more" only adds older
    // orders, which can't unlock anything.
    ref.listen(ordersListProvider(null), (prev, next) {
      final paging = (prev?.value?.loadingMore ?? false) ||
          (next.value?.loadingMore ?? false);
      if (next.hasValue && !next.isLoading && !paging) unawaited(_refresh());
    });
    ref.listen(portfolioProvider, (_, _) => unawaited(_refresh()));
    ref.listen(referralStatsProvider, (_, _) => unawaited(_refresh()));
    ref.listen(lessonProgressProvider, (_, _) => unawaited(_refresh()));

    try {
      final server =
          await ref.read(achievementsRepositoryProvider).fetchUnlocked();
      await _persist(userId, server);
      return server;
    } catch (_) {
      // Offline / transient: show whatever we last cached.
      return cached ?? <String>{};
    }
  }

  Future<void> _refresh() async {
    final userId = _userId;
    if (userId == null || _fetching) return;
    _fetching = true;
    try {
      final server =
          await ref.read(achievementsRepositoryProvider).fetchUnlocked();
      await _persist(userId, server);
      state = AsyncData(server);
    } catch (_) {
      // Keep current state on transient failures.
    } finally {
      _fetching = false;
    }
  }

  Future<void> _persist(String userId, Set<String> ids) async {
    try {
      await ref.read(achievementsStorageProvider).write(userId, ids);
    } catch (e, st) {
      debugPrint('Achievements persist failed: $e\n$st');
    }
  }
}

final achievementsProvider =
    AsyncNotifierProvider<AchievementsNotifier, Set<String>>(
  AchievementsNotifier.new,
);

/// Convenience selector for the profile chip ("3 / 20 unlocked").
final achievementsProgressProvider = Provider<(int unlocked, int total)>((ref) {
  final unlocked = ref.watch(achievementsProvider).value ?? const {};
  return (unlocked.length, allBadges.length);
});
