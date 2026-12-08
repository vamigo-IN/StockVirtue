import 'dart:math' as math;

import 'package:dio/dio.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/company_names.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/features/home/indices_universe.dart';
import 'package:stockvirtue/features/news/news_models.dart';
import 'package:stockvirtue/features/news/news_repository.dart';
import 'package:stockvirtue/features/news/reader/doc_view.dart';
import 'package:stockvirtue/features/news/reader/story_widgets.dart';
import 'package:stockvirtue/widgets/ui/market_widgets.dart';

/// Our newsroom with [stories] stories (null = an older backend without it)
/// and the headline feed with [headlinesTotal], both honouring paging like
/// the backend.
class _FakeNews extends NewsRepository {
  _FakeNews({this.stories, this.headlinesTotal = 0}) : super(Dio());
  final int? stories;
  final int headlinesTotal;
  final headlineLimits = <int>[];
  final pages = <int>[];

  @override
  Future<List<NewsHeadline>> headlines({String? symbol, int limit = 20}) async {
    headlineLimits.add(limit);
    return List.generate(
      math.min(limit, headlinesTotal),
      (i) => NewsHeadline(
        title: 'Headline $i',
        link: 'https://example.com/$i',
        source: 'Test',
        publishedAt: null,
        summary: '',
      ),
    );
  }

  @override
  Future<NewsPage> latest({
    int page = 1,
    int limit = 12,
    String? category,
    bool trending = false,
  }) async {
    final total = stories;
    if (total == null) {
      throw DioException(
        requestOptions: RequestOptions(path: '/v1/news'),
        response: Response(
          requestOptions: RequestOptions(path: '/v1/news'),
          statusCode: 404,
        ),
        type: DioExceptionType.badResponse,
      );
    }
    pages.add(page);
    final start = (page - 1) * limit;
    final n = math.max(0, math.min(limit, total - start));
    return NewsPage(
      items: [
        for (var i = start; i < start + n; i++)
          NewsCard(id: 'id-$i', slug: 'story-$i', title: 'Story $i'),
      ],
      page: page,
      totalPages: math.max(1, (total / limit).ceil()),
      total: total,
    );
  }
}

Future<void> _pumpDoc(WidgetTester tester, Map<String, dynamic> doc) async {
  await tester.pumpWidget(
    ProviderScope(
      child: MaterialApp(
        theme: buildDarkTheme(),
        home: Scaffold(
          body: SingleChildScrollView(
            child: StoryDocView(
              doc: doc,
              articleUrl: 'https://stockvirtue.com/news/x',
            ),
          ),
        ),
      ),
    ),
  );
}

void main() {
  group('company logos', () {
    final dir = CompanyDirectory.instance;
    tearDown(() => dir.logoTemplate = CompanyDirectory.defaultLogoTemplate);

    test('builds the CDN url from the ticker stem, escaping symbols', () {
      expect(
        dir.logoUrlFor('KOTAKBANK-EQ'),
        'https://images.financialmodelingprep.com/symbol/KOTAKBANK.NS.png',
      );
      expect(dir.logoUrlFor('M&M'), contains('/M%26M.NS.png'));
      expect(dir.logoUrlFor('BAJAJ-AUTO'), contains('/BAJAJ-AUTO.NS.png'));
    });

    test('follows the server template, and a template without {symbol} '
        'turns logos off', () {
      dir.logoTemplate = 'https://cdn.example.com/logos/{symbol}.png';
      expect(dir.logoUrlFor('TCS'), 'https://cdn.example.com/logos/TCS.png');
      dir.logoTemplate = 'none';
      expect(dir.logoUrlFor('TCS'), isNull);
    });

    test('recognises indices so they keep the monogram', () {
      expect(isIndexSymbol('NIFTY'), isTrue);
      expect(isIndexSymbol('banknifty'), isTrue);
      expect(isIndexSymbol('INDIA VIX'), isTrue);
      expect(isIndexSymbol('RELIANCE'), isFalse);
    });
  });

  group('day change', () {
    Future<String> render(WidgetTester tester, double? c, double? p) async {
      await tester.pumpWidget(
        MaterialApp(home: DayChange(change: c, percent: p)),
      );
      return tester.widget<Text>(find.byType(Text)).data!;
    }

    testWidgets('prints points first with the percentage beside', (t) async {
      expect(await render(t, 12.4, 0.957), '+12.40 (+0.96%)');
      expect(await render(t, -1234.5, -0.52), '-1,234.50 (-0.52%)');
      expect(await render(t, 0, 0), '0.00 (0.00%)');
      expect(await render(t, null, 1), '—');
    });
  });

  group('markets news', () {
    Future<(ProviderContainer, _FakeNews)> boot(_FakeNews fake) async {
      final container = ProviderContainer(
        overrides: [newsRepositoryProvider.overrideWithValue(fake)],
      );
      addTearDown(container.dispose);
      // Keep the auto-dispose provider alive for the whole test.
      container.listen(marketsNewsProvider, (_, _) {});
      await container.read(marketsNewsProvider.future);
      return (container, fake);
    }

    test('shows our own stories a page at a time', () async {
      final (c, fake) = await boot(_FakeNews(stories: 25, headlinesTotal: 50));
      var feed = c.read(marketsNewsProvider).value!;
      expect(feed.stories, hasLength(10));
      expect(feed.headlines, isEmpty);
      expect(feed.hasMore, isTrue);
      await c.read(marketsNewsProvider.notifier).loadMore();
      await c.read(marketsNewsProvider.notifier).loadMore();
      feed = c.read(marketsNewsProvider).value!;
      expect(feed.stories.map((s) => s.id).toSet(), hasLength(25));
      expect(feed.hasMore, isFalse, reason: 'the newsroom ran out');
      expect(fake.pages, [1, 2, 3]);
      expect(fake.headlineLimits, isEmpty);
    });

    test('falls back to headlines while the newsroom has nothing out', () async {
      final (c, fake) = await boot(_FakeNews(stories: 0, headlinesTotal: 25));
      var feed = c.read(marketsNewsProvider).value!;
      expect(feed.stories, isEmpty);
      expect(feed.headlines, hasLength(10));
      await c.read(marketsNewsProvider.notifier).loadMore();
      await c.read(marketsNewsProvider.notifier).loadMore();
      feed = c.read(marketsNewsProvider).value!;
      expect(feed.headlines, hasLength(25));
      expect(feed.hasMore, isFalse);
      expect(fake.headlineLimits, [10, 20, 30]);
    });

    test('falls back on a backend without the newsroom, up to the cap', () async {
      final (c, fake) = await boot(_FakeNews(headlinesTotal: 500));
      for (var i = 0; i < 12; i++) {
        await c.read(marketsNewsProvider.notifier).loadMore();
      }
      final feed = c.read(marketsNewsProvider).value!;
      expect(feed.headlines, hasLength(100));
      expect(feed.hasMore, isFalse);
      expect(fake.headlineLimits.last, 100);
    });
  });

  group('story parsing', () {
    test('reads a full story and tolerates missing or odd fields', () {
      final a = NewsArticle.fromJson({
        'id': 'a1',
        'slug': 'sensex-rallies',
        'title': 'Sensex rallies',
        'publishedAt': '2026-11-02T10:00:00.000Z',
        'firstPublishedAt': '2026-11-02T09:00:00.000Z',
        'updatedAt': '2026-11-02T10:30:00.000Z',
        'isBreaking': true,
        'category': {'slug': 'markets', 'name': 'Markets'},
        'image': {
          'url': 'https://cdn/x.jpg',
          'width': 1600,
          'height': 900,
          'variants': [
            {'url': 'https://cdn/x-1200.webp', 'width': 1200},
            {'url': 'https://cdn/x-480.webp', 'width': 480},
          ],
        },
        'stocks': [
          {'exchange': 'NSE', 'symbol': 'INFY', 'name': 'Infosys Limited'},
          {'symbol': 42},
        ],
        'tags': 'not a list',
        'doc': {'type': 'doc', 'content': []},
        'docVersion': 1,
        'futureField': {'anything': true},
      });
      expect(a.title, 'Sensex rallies');
      expect(a.card.isBreaking, isTrue);
      expect(a.card.category?.name, 'Markets');
      expect(a.stocks.single.symbol, 'INFY');
      expect(a.tags, isEmpty);
      expect(a.wasUpdated, isTrue);
      expect(a.card.image!.urlFor(400), 'https://cdn/x-480.webp');
      expect(a.card.image!.urlFor(2000), 'https://cdn/x.jpg');
      expect(NewsCard.fromJson({'id': 'x'}), isNull);
    });
  });

  group('story widgets', () {
    test('knows every widget the editor offers, and nothing newer', () {
      expect(kStoryWidgetVersions, hasLength(20));
      expect(storyWidgetSupported('stock_quote', 1), isTrue);
      expect(storyWidgetSupported('stock_quote', 2), isFalse);
      expect(storyWidgetSupported('options_chain', 1), isFalse);
    });

    testWidgets('draws text, lists and editorial widgets; unknown or newer '
        'blocks point to the website', (tester) async {
      await _pumpDoc(tester, {
        'type': 'doc',
        'content': [
          {
            'type': 'heading',
            'attrs': {'level': 2},
            'content': [
              {'type': 'text', 'text': 'What happened'},
            ],
          },
          {
            'type': 'paragraph',
            'content': [
              {'type': 'text', 'text': 'Markets '},
              {
                'type': 'text',
                'text': 'rallied',
                'marks': [
                  {'type': 'bold'},
                  {'type': 'sparkle'},
                ],
              },
            ],
          },
          {
            'type': 'bulletList',
            'content': [
              {
                'type': 'listItem',
                'content': [
                  {
                    'type': 'paragraph',
                    'content': [
                      {'type': 'text', 'text': 'Banks led'},
                    ],
                  },
                ],
              },
            ],
          },
          {
            'type': 'marketWidget',
            'attrs': {
              'widget': 'key_takeaways',
              'v': 1,
              'config': {
                'title': 'Key takeaways',
                'items': ['Point one', 'Point two'],
              },
            },
          },
          {
            'type': 'marketWidget',
            'attrs': {'widget': 'options_chain', 'v': 1, 'config': {}},
          },
          {
            'type': 'marketWidget',
            'attrs': {'widget': 'key_takeaways', 'v': 9, 'config': {}},
          },
          {'type': 'hologram', 'attrs': {}},
        ],
      });
      expect(find.text('What happened'), findsOneWidget);
      expect(find.textContaining('rallied', findRichText: true), findsOneWidget);
      expect(find.textContaining('Banks led', findRichText: true), findsOneWidget);
      expect(find.text('Point two'), findsOneWidget);
      expect(find.text('View on stockvirtue.com'), findsNWidgets(3));
    });
  });
}
