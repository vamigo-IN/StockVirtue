import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/response_cache.dart';
import '../auth/auth_controller.dart';
import 'learn_repository.dart';
import 'lesson_definitions.dart';

/// The Trading Academy's modules and lessons. They're written in the admin
/// console and listed by GET /learn/catalog; the app keeps the last list it
/// was sent for when it's offline, and ships with the lessons as they were
/// when it was built (a first start offline, or a server from before the
/// admin console wrote them).
@immutable
class AcademyCatalog {
  const AcademyCatalog({required this.modules, this.loadedAt});

  /// The server's list; null when [raw] isn't one.
  static AcademyCatalog? tryParse(Object? raw, {DateTime? loadedAt}) {
    if (raw is! Map || raw['modules'] is! List) return null;
    return AcademyCatalog(
      modules: [
        for (final m in raw['modules'] as List)
          if (m is Map && m['id'] is String) LessonModule.fromJson(m),
      ],
      loadedAt: loadedAt,
    );
  }

  /// The lessons this version of the app shipped with.
  static const bundled = AcademyCatalog(modules: academyModules);

  final List<LessonModule> modules;

  /// When the server sent this list; null: kept from before, or bundled.
  final DateTime? loadedAt;

  List<Lesson> get lessons => [for (final m in modules) ...m.lessons];

  /// Worth asking the server again when the Academy opens.
  bool get stale {
    final at = loadedAt;
    return at == null || DateTime.now().difference(at) > _freshFor;
  }
}

const _cacheKey = 'academy.catalog';
const _freshFor = Duration(minutes: 10);

/// The Academy's lessons: the list kept from before (or the bundled one)
/// at once, then the server's when it comes. Asked again by
/// [AcademyCatalogNotifier.refresh] (the Academy opening, pull to refresh).
class AcademyCatalogNotifier extends AsyncNotifier<AcademyCatalog> {
  bool _fetching = false;

  /// The server's list version last saved on this phone, this run.
  String? _savedVersion;

  @override
  Future<AcademyCatalog> build() async {
    final userId = ref.watch(authControllerProvider.select((s) => s.value?.id));
    final kept = await _kept();
    // Signed out: the catalog needs a session, so what was kept will do.
    if (userId != null) unawaited(Future.microtask(refresh));
    return kept;
  }

  /// Asks the server for the list; keeps what's shown when that fails.
  Future<void> refresh() async {
    if (_fetching) return;
    _fetching = true;
    try {
      final raw = await ref.read(learnRepositoryProvider).catalog();
      // The list kept from before is in place first (a refresh can start
      // while it's read), so it can't replace the server's.
      await future;
      if (!ref.mounted) return;
      final fresh = AcademyCatalog.tryParse(raw, loadedAt: DateTime.now());
      if (fresh == null) return;
      state = AsyncData(fresh);
      final version = raw['version'];
      if (version is! String || version != _savedVersion) {
        _savedVersion = version is String ? version : null;
        unawaited(ref.read(responseCacheProvider).write(_cacheKey, raw));
      }
    } catch (e) {
      // Offline, or a server without the catalog: what's shown stays.
      debugPrint('Academy catalog refresh failed: $e');
    } finally {
      _fetching = false;
    }
  }

  /// [refresh] when the list shown is [AcademyCatalog.stale].
  Future<void> refreshIfStale() async {
    final shown = state.value;
    if (shown == null || shown.stale) await refresh();
  }

  Future<AcademyCatalog> _kept() async {
    final raw = await ref.read(responseCacheProvider).read<Object>(_cacheKey);
    return AcademyCatalog.tryParse(raw) ?? AcademyCatalog.bundled;
  }
}

final academyCatalogProvider =
    AsyncNotifierProvider<AcademyCatalogNotifier, AcademyCatalog>(
      AcademyCatalogNotifier.new,
    );

/// The lessons shown now: the bundled ones until the list has loaded.
final academyLessonsProvider = Provider<List<Lesson>>((ref) {
  final catalog = ref.watch(academyCatalogProvider).value;
  return (catalog ?? AcademyCatalog.bundled).lessons;
});
