import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../data/api_client.dart';
import 'live_models.dart';

/// Live blogs from the newsroom (/api/v1/news/live). No sign-in needed.
class LiveRepository {
  LiveRepository(this._dio);
  final Dio _dio;

  /// Live blogs, running ones first. [runningOnly] leaves out the ended
  /// ones; [category] keeps one section's (its subsections' included);
  /// [featured] keeps the ones staff put in the "Live now" strip.
  Future<List<LiveCard>> list({
    bool runningOnly = true,
    String? category,
    bool featured = false,
    int limit = 4,
  }) async {
    final res = await _dio.get<Map<String, dynamic>>(
      '/v1/news/live',
      queryParameters: {
        'status': runningOnly ? 'live' : 'all',
        'category': ?category,
        if (featured) 'featured': 'true',
        'limit': limit,
      },
    );
    return LiveCard.listFrom(res.data?['items']);
  }

  /// A live blog with its newest updates; [before] (an update's id) asks
  /// for the page of updates older than it.
  Future<LiveBlog> blog(String slug, {String? before}) async {
    final res = await _dio.get<Map<String, dynamic>>(
      '/v1/news/live/${Uri.encodeComponent(slug)}',
      queryParameters: {'format': 'app', 'before': ?before},
    );
    return LiveBlog.fromJson(res.data!);
  }

  /// Whether a live blog changed since it was loaded (a small answer).
  Future<LiveRevision> revision(String slug) async {
    final res = await _dio.get<Map<String, dynamic>>(
      '/v1/news/live/${Uri.encodeComponent(slug)}/revision',
    );
    return LiveRevision.fromJson(res.data!);
  }
}

final liveRepositoryProvider = Provider<LiveRepository>((ref) {
  return LiveRepository(ref.watch(apiClientProvider).dio);
});

/// Which running live blogs a strip shows: the featured ones, or one
/// section's.
typedef LiveQuery = ({String? category, bool featured});

/// Running live blogs for a "Live now" strip. Nothing (rather than an error)
/// when they can't be loaded, as from a backend without live blogs: the
/// strip simply isn't there.
final runningLiveBlogsProvider = FutureProvider.autoDispose
    .family<List<LiveCard>, LiveQuery>((ref, q) async {
      try {
        final blogs = await ref
            .watch(liveRepositoryProvider)
            .list(category: q.category, featured: q.featured);
        return [
          for (final b in blogs)
            if (b.isRunning) b,
        ];
      } catch (e) {
        if (kDebugMode) debugPrint('[Live] no live blogs: $e');
        return const [];
      }
    });
