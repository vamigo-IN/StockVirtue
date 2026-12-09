import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../core/secure_storage.dart';
import '../../data/api_client.dart';
import '../auth/auth_controller.dart';
import 'announcement_models.dart';

class AnnouncementsRepository {
  AnnouncementsRepository(this._dio);
  final Dio _dio;

  /// GET /app/announcements; none on a server from before them.
  Future<HomeAnnouncements> fetch() async {
    try {
      final res = await _dio.get<Map<String, dynamic>>('/app/announcements');
      return HomeAnnouncements.fromJson(res.data ?? const {});
    } on DioException catch (e) {
      if (e.response?.statusCode == 404) return HomeAnnouncements.none;
      rethrow;
    }
  }
}

final announcementsRepositoryProvider = Provider<AnnouncementsRepository>((
  ref,
) {
  return AnnouncementsRepository(ref.watch(apiClientProvider).dio);
});

/// The Home banner's announcements. Asked again for each account signed
/// in, on pulling Home down, and on coming back to the app (HomeBanners).
final homeAnnouncementsProvider = FutureProvider.autoDispose<HomeAnnouncements>(
  (ref) {
    final userId = ref.watch(authControllerProvider.select((s) => s.value?.id));
    if (userId == null) return HomeAnnouncements.none;
    return ref.watch(announcementsRepositoryProvider).fetch();
  },
);

/// Where the dismissed banners are kept (a provider, so tests can swap it).
final bannerStorageProvider = Provider<FlutterSecureStorage>(
  (ref) => appSecureStorage,
);

/// The Home banners closed on this phone: an announcement's version
/// ([Announcement.dismissKey]) or a bonus quiz's stage. The newest
/// [DismissedBanners.keep] are kept; older ones are long gone from Home.
class DismissedBanners extends AsyncNotifier<List<String>> {
  static const storageKey = 'stockvirtue.dismissedBanners';
  static const keep = 100;

  @override
  Future<List<String>> build() async {
    try {
      final raw = await ref.read(bannerStorageProvider).read(key: storageKey);
      if (raw == null || raw.isEmpty) return const [];
      final list = jsonDecode(raw);
      return list is List
          ? [
              for (final k in list)
                if (k is String) k,
            ]
          : [];
    } catch (e) {
      debugPrint('Dismissed banners not read: $e');
      return const [];
    }
  }

  bool isDismissed(String key) => state.value?.contains(key) ?? false;

  Future<void> dismiss(String key) =>
      _save([...?state.value?.where((k) => k != key), key]);

  /// Undo: shows [key] again.
  Future<void> restore(String key) =>
      _save([...?state.value?.where((k) => k != key)]);

  Future<void> _save(List<String> keys) async {
    final kept = keys.length > keep ? keys.sublist(keys.length - keep) : keys;
    state = AsyncData(kept);
    try {
      await ref
          .read(bannerStorageProvider)
          .write(key: storageKey, value: jsonEncode(kept));
    } catch (e) {
      // Still hidden for now; it may show again after a restart.
      debugPrint('Dismissed banners not saved: $e');
    }
  }
}

final dismissedBannersProvider =
    AsyncNotifierProvider<DismissedBanners, List<String>>(DismissedBanners.new);
