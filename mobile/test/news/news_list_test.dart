import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/features/ads/ad_places.dart';
import 'package:stockvirtue/features/ads/ads_config.dart';
import 'package:stockvirtue/features/ads/ads_providers.dart';
import 'package:stockvirtue/features/news/news_repository.dart';
import 'package:stockvirtue/features/news/screens/news_screen.dart';

Map<String, dynamic> _card(int i) => {
      'id': 's$i',
      'slug': 'story-$i',
      'title': 'Story $i',
      'subtitle': null,
      'summary': 'Summary of story $i.',
      'publishedAt': DateTime.utc(2026, 12, 8, 3).toIso8601String(),
      'updatedAt': DateTime.utc(2026, 12, 8, 3).toIso8601String(),
      'readingMinutes': 2,
      'isBreaking': false,
      'isFeatured': false,
      'isAiGenerated': false,
      'category': {'slug': 'markets', 'name': 'Markets'},
      'author': null,
      'image': null,
    };

/// The news API: [total] stories, pages as asked; [failPage] fails once.
class _Api implements HttpClientAdapter {
  _Api({this.total = 30, this.failPage});
  final int total;
  int? failPage;
  final pages = <int>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions o,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    if (o.path == '/v1/news/categories') return _json(200, const []);
    if (o.path == '/v1/news/breaking') return _json(200, const []);
    if (o.path != '/v1/news') return _json(404, {'message': 'Not found'});
    final page = o.queryParameters['page'] as int? ?? 1;
    final limit = o.queryParameters['limit'] as int? ?? 12;
    pages.add(page);
    if (page == failPage) {
      failPage = null;
      return _json(503, {'message': 'Try again'});
    }
    final from = (page - 1) * limit;
    return _json(200, {
      'items': [
        for (var i = from + 1; i <= total && i <= from + limit; i++) _card(i),
      ],
      'page': page,
      'pageSize': limit,
      'total': total,
      'totalPages': (total / limit).ceil(),
    });
  }

  ResponseBody _json(int status, Object? body) => ResponseBody.fromString(
        jsonEncode(body),
        status,
        headers: {
          Headers.contentTypeHeader: [Headers.jsonContentType],
        },
      );

  @override
  void close({bool force = false}) {}
}

class _NoBookmarks extends NewsBookmarksNotifier {
  @override
  Future<Set<String>> build() async => <String>{};
}

/// Ads on, with the list's place [format]. No ad unit on this test
/// platform, so nothing is asked of Google: only where the slots go.
class _Ads extends AdsController {
  _Ads(this.format);
  final AdFormat format;

  @override
  AdsState build() => AdsState(
        ready: true,
        config: AdsConfig(
          enabled: true,
          testMode: false,
          places: {AdPlaces.newsList: format},
          newsListEvery: 5,
        ),
      );
}

final _feed = find.byWidgetPredicate(
  (w) => w is Scrollable && w.axisDirection == AxisDirection.down,
);

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 8; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

Future<void> _pump(
  WidgetTester tester,
  _Api api, {
  AdFormat ads = AdFormat.native,
  double height = 844,
}) async {
  // No ad unit ids on this platform: the slots never call Google's SDK.
  debugDefaultTargetPlatformOverride = TargetPlatform.fuchsia;
  tester.view.physicalSize = Size(390, height);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        newsRepositoryProvider
            .overrideWithValue(NewsRepository(Dio()..httpClientAdapter = api)),
        newsBookmarksProvider.overrideWith(_NoBookmarks.new),
        adsProvider.overrideWith(() => _Ads(ads)),
      ],
      child: MaterialApp(theme: buildDarkTheme(), home: const NewsScreen()),
    ),
  );
  await _settle(tester);
}

double _top(WidgetTester tester, Finder f) => tester.getTopLeft(f).dy;

void main() {
  group('where the All news ads go', () {
    test('after every n stories, never after the last', () {
      expect(newsListAdBreaks(12, every: 5), [5, 10]);
      expect(newsListAdBreaks(10, every: 5), [5]);
      expect(newsListAdBreaks(11, every: 5), [5, 10]);
      expect(newsListAdBreaks(5, every: 5), isEmpty);
      expect(newsListAdBreaks(0, every: 5), isEmpty);
      expect(newsListAdBreaks(24, every: 5), [5, 10, 15, 20]);
    });

    test('none when the place is off (every 0)', () {
      expect(newsListAdBreaks(30, every: 0), isEmpty);
    });

    test('never against the Official updates block: a story further down',
        () {
      // The block comes after 6 stories.
      expect(newsListAdBreaks(24, every: 6, avoid: 6), [7, 12, 18]);
      expect(newsListAdBreaks(24, every: 3, avoid: 6), [3, 7, 9, 12, 15, 18, 21]);
      expect(newsListAdBreaks(7, every: 6, avoid: 6), isEmpty);
      // Never two in a row, however small the spacing.
      expect(newsListAdBreaks(9, every: 1, avoid: 6), [1, 2, 3, 4, 5, 7, 8]);
      expect(newsListAdBreaks(12, every: 5, avoid: 6), [5, 10]);
    });

    test('the app reads the spacing, with a default for an older server', () {
      expect(AdsConfig.fromJson({'newsListEvery': 8}).newsListEvery, 8);
      expect(AdsConfig.fromJson(const {}).newsListEvery, 5);
      expect(AdsConfig.fromJson({'newsListEvery': 0}).newsListEvery, 5);
    });
  });

  group('All news screen', () {
    tearDown(() => debugDefaultTargetPlatformOverride = null);

    testWidgets('a page at a time: scrolling to the end loads nothing more',
        (tester) async {
      final api = _Api();
      await _pump(tester, api);
      for (var i = 0; i < 4; i++) {
        await tester.drag(_feed.first, const Offset(0, -1500));
        await _settle(tester);
      }
      expect(api.pages, [1]);
      expect(find.text('Story 12'), findsOneWidget);
      expect(find.text('Story 13'), findsNothing);

      await tester.tap(find.text('Load more news'));
      await _settle(tester);
      expect(api.pages, [1, 2]);
      await tester.scrollUntilVisible(find.text('Story 13'), 300,
          scrollable: _feed.first);
      expect(find.text('Story 13'), findsOneWidget);
      debugDefaultTargetPlatformOverride = null;
    });

    testWidgets('a failed page offers to try again, then loads it',
        (tester) async {
      final api = _Api(failPage: 2);
      await _pump(tester, api, height: 4000);
      await tester.tap(find.text('Load more news'));
      await _settle(tester);
      expect(find.text("Couldn't load — try again"), findsOneWidget);
      expect(find.text('Story 13'), findsNothing);

      await tester.tap(find.text("Couldn't load — try again"));
      await _settle(tester);
      expect(api.pages, [1, 2, 2]);
      expect(find.text('Story 13'), findsOneWidget);
      debugDefaultTargetPlatformOverride = null;
    });

    testWidgets('the last page: no button, all caught up', (tester) async {
      final api = _Api(total: 20);
      await _pump(tester, api, height: 6000);
      await tester.tap(find.text('Load more news'));
      await _settle(tester);
      expect(find.text('Story 20'), findsOneWidget);
      expect(find.text('Load more news'), findsNothing);
      expect(find.text('You’re all caught up.'), findsOneWidget);
      debugDefaultTargetPlatformOverride = null;
    });

    testWidgets('an ad between the stories, every five', (tester) async {
      final api = _Api();
      await _pump(tester, api, height: 4000);
      final five = find.byKey(const ValueKey('news-ad-5'));
      final ten = find.byKey(const ValueKey('news-ad-10'));
      expect(five, findsOneWidget);
      expect(ten, findsOneWidget);
      // Not after the 12th: the page ends there.
      expect(find.byKey(const ValueKey('news-ad-12')), findsNothing);
      expect(_top(tester, five), greaterThan(_top(tester, find.text('Story 5'))));
      expect(_top(tester, five), lessThan(_top(tester, find.text('Story 6'))));
      expect(_top(tester, ten), greaterThan(_top(tester, find.text('Story 10'))));
      expect(_top(tester, ten), lessThan(_top(tester, find.text('Story 11'))));

      await tester.tap(find.text('Load more news'));
      await _settle(tester);
      expect(find.byKey(const ValueKey('news-ad-15')), findsOneWidget);
      expect(find.byKey(const ValueKey('news-ad-20')), findsOneWidget);
      // The first page's ads are the same slots, not new ones.
      expect(five, findsOneWidget);
      debugDefaultTargetPlatformOverride = null;
    });

    testWidgets('no slots when the place is off', (tester) async {
      final api = _Api();
      await _pump(tester, api, ads: AdFormat.off, height: 4000);
      expect(find.byKey(const ValueKey('news-ad-5')), findsNothing);
      expect(find.text('Story 6'), findsOneWidget);
      debugDefaultTargetPlatformOverride = null;
    });
  });
}
