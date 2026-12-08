// I2 (round 4, 6 Nov 2026): Official updates in the app. Local only: never
// staged or committed (the owner pushes release code only).
//   flutter test --no-pub test/i2/official_updates_test.dart
// With --update-goldens it also writes PNG previews of the News screen into
// the scratch folder (never the repo), from the harness API's real answers
// saved in P/i2/*.json and the harness covers in P/harness-media.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:dio/dio.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/features/news/news_models.dart';
import 'package:stockvirtue/features/news/news_repository.dart';
import 'package:stockvirtue/features/news/screens/news_reader_screen.dart';
import 'package:stockvirtue/features/news/screens/news_screen.dart';
import 'package:stockvirtue/features/news/widgets/news_separate_section.dart';
import 'package:stockvirtue/features/news/widgets/news_tiles.dart';
import 'package:stockvirtue/widgets/ui/market_widgets.dart';

const _p =
    'C:/Users/t20in/AppData/Local/Temp/claude/73a54db374b10e14/ad19e199-2259-45e9-a5ff-71dec2734645/scratchpad';
const _out = '$_p/redesign/checks/R4/I2/goldens/';

// ── Answers shaped like the API's (GET /v1/news, /categories, /:slug) ──

Map<String, dynamic> _card(
  String id,
  String title, {
  String category = 'markets',
  String categoryName = 'Markets',
  DateTime? at,
  bool breaking = false,
}) =>
    {
      'id': id,
      'slug': 'story-$id',
      'title': title,
      'subtitle': null,
      'summary': 'Summary of $title.',
      'publishedAt': (at ?? DateTime.utc(2026, 11, 6, 3)).toIso8601String(),
      'updatedAt': (at ?? DateTime.utc(2026, 11, 6, 3)).toIso8601String(),
      'readingMinutes': 2,
      'isBreaking': breaking,
      'isFeatured': false,
      'isAiGenerated': false,
      'category': {'slug': category, 'name': categoryName},
      'author': null,
      'image': null,
    };

final _main = [
  for (var i = 1; i <= 8; i++) _card('m$i', 'Main story $i'),
];

final _official = [
  for (var i = 1; i <= 4; i++)
    _card(
      'o$i',
      'Official notice $i',
      category: 'official-updates',
      categoryName: 'Official updates',
      at: DateTime.utc(2026, 11, 6 - i, 5),
    ),
];

Map<String, dynamic> _cat(String slug, String name, [Object? separate]) => {
      'slug': slug,
      'name': name,
      'description': '',
      'keepSeparate': ?separate,
      'children': const [],
    };

/// The categories as the API sends them: Official updates last (the
/// migration gives it the highest position), kept separate.
final _categories = [
  _cat('markets', 'Markets', false),
  _cat('economy', 'Economy', false),
  _cat('official-updates', 'Official updates', true),
];

Map<String, dynamic> _article(Map<String, dynamic> card) => {
      ...card,
      'firstPublishedAt': card['publishedAt'],
      'docVersion': 1,
      'doc': {
        'type': 'doc',
        'content': [
          {
            'type': 'paragraph',
            'content': [
              {'type': 'text', 'text': 'The body of ${card['title']}.'},
            ],
          },
        ],
      },
      'imageCaption': null,
      'category': {...card['category'] as Map, 'parent': null},
      'tags': const [],
      'sectors': const [],
      'stocks': const [],
      'sources': [
        {'name': 'Reserve Bank of India', 'note': 'Published 5 Nov 2026'},
      ],
      'retractedAt': null,
      'retractionNote': null,
      'related': const [],
    };

/// A fake API behind the real NewsRepository: the main news for the plain
/// list (as the backend's MAIN_NEWS rule gives it), a category's stories
/// for `?category=`, and records every request.
class _Api implements HttpClientAdapter {
  _Api({
    List<Map<String, dynamic>>? categories,
    List<Map<String, dynamic>>? main,
    List<Map<String, dynamic>>? official,
    this.articles = const {},
  })  : categories = categories ?? _categories,
        main = main ?? _main,
        official = official ?? _official;

  final List<Map<String, dynamic>> categories;
  final List<Map<String, dynamic>> main;
  final List<Map<String, dynamic>> official;

  /// Real `?format=app` answers by slug (the previews); else one is made up.
  final Map<String, Map<String, dynamic>> articles;
  final seen = <String>[];

  List<Map<String, dynamic>> get _all => [...main, ...official];

  @override
  Future<ResponseBody> fetch(
    RequestOptions o,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final q = o.queryParameters;
    seen.add(
      '${o.method} ${o.path}'
      '${q.isEmpty ? '' : '?${q.entries.map((e) => '${e.key}=${e.value}').join('&')}'}',
    );
    if (o.method == 'POST') return _json(202, {'ok': true});
    if (o.path == '/v1/news/categories') return _json(200, categories);
    if (o.path == '/v1/news/breaking') return _json(200, const []);
    if (o.path == '/v1/news') return _json(200, _page(q));
    final slug = o.path.replaceFirst('/v1/news/', '');
    final real = articles[slug];
    if (real != null) return _json(200, real);
    final card = _all.where((c) => c['slug'] == slug).firstOrNull;
    if (card == null) return _json(404, {'message': 'Article not found.'});
    return _json(200, _article(card));
  }

  Map<String, dynamic> _page(Map<String, dynamic> q) {
    final page = q['page'] as int? ?? 1;
    final limit = q['limit'] as int? ?? 12;
    final category = q['category'] as String?;
    final pool = category == 'official-updates'
        ? official
        : category == null && q['sort'] == null
            ? main
            : const <Map<String, dynamic>>[];
    return {
      'items': pool.skip((page - 1) * limit).take(limit).toList(),
      'page': page,
      'pageSize': limit,
      'total': pool.length,
      'totalPages': math.max(1, (pool.length / limit).ceil()),
    };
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

/// Signed out: nothing saved, no account calls.
class _NoBookmarks extends NewsBookmarksNotifier {
  @override
  Future<Set<String>> build() async => <String>{};
}

Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 8; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

/// The News screen on [api], on a phone [width] wide and [height] tall.
Future<void> _pumpNews(
  WidgetTester tester,
  _Api api, {
  ThemeData? theme,
  double width = 390,
  double height = 3200,
  double ratio = 1,
}) async {
  tester.view.physicalSize = Size(width * ratio, height * ratio);
  tester.view.devicePixelRatio = ratio;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        newsRepositoryProvider
            .overrideWithValue(NewsRepository(Dio()..httpClientAdapter = api)),
        newsBookmarksProvider.overrideWith(_NoBookmarks.new),
      ],
      child: MaterialApp(
        theme: theme ?? buildDarkTheme(),
        home: const NewsScreen(),
      ),
    ),
  );
  await _settle(tester);
}

List<String?> _chips(WidgetTester tester) => [
      for (final c in tester.widgetList<ChoiceChip>(find.byType(ChoiceChip)))
        (c.label as Text).data,
    ];

Finder _sectionHead(String title) => find.byWidgetPredicate(
      (w) => w is SectionHeader && w.title == title,
    );

double _top(WidgetTester tester, Finder f) => tester.getTopLeft(f).dy;

/// The News screen's own (vertical) list, not the sideways chip row.
final _feed = find.byWidgetPredicate(
  (w) => w is Scrollable && w.axisDirection == AxisDirection.down,
);

void main() {
  // The app's own font (and icons), so a 390-wide phone fits what a real
  // one does: the test font draws every letter a full square wide.
  setUpAll(_loadFonts);

  group('NewsCategory.keepSeparate', () {
    test('comes from the API', () {
      expect(NewsCategory.fromJson(_cat('press', 'Press', true))!.keepSeparate,
          isTrue);
      expect(
          NewsCategory.fromJson(_cat('markets', 'Markets', false))!
              .keepSeparate,
          isFalse);
    });

    test('an API that doesn’t say: only Official updates is separate', () {
      expect(
          NewsCategory.fromJson(_cat('official-updates', 'Official updates'))!
              .keepSeparate,
          isTrue);
      expect(NewsCategory.fromJson(_cat('markets', 'Markets'))!.keepSeparate,
          isFalse);
    });

    test('the API saying no wins over the slug', () {
      expect(
          NewsCategory.fromJson(
                  _cat('official-updates', 'Official updates', false))!
              .keepSeparate,
          isFalse);
    });

    test('anything else in the field is ignored (the slug decides)', () {
      expect(
          NewsCategory.fromJson(
                  _cat('official-updates', 'Official updates', 'yes'))!
              .keepSeparate,
          isTrue);
    });
  });

  group('News screen', () {
    testWidgets('the Official updates chip comes right after Most read',
        (tester) async {
      await _pumpNews(tester, _Api(), width: 1200);
      expect(_chips(tester), [
        'Latest',
        'Most read',
        'Official updates',
        'Markets',
        'Economy',
      ]);
    });

    testWidgets('on a 390-wide phone the chip is on screen', (tester) async {
      await _pumpNews(tester, _Api());
      final chip = find.widgetWithText(ChoiceChip, 'Official updates');
      expect(chip, findsOneWidget);
      expect(tester.getRect(chip).right, lessThanOrEqualTo(390));
    });

    testWidgets(
        'Latest: six main stories, then the Official updates block, then the rest',
        (tester) async {
      final api = _Api();
      await _pumpNews(tester, api);

      expect(_sectionHead('Official updates'), findsOneWidget);
      final notices = find.byType(NewsNoticeTile);
      expect(notices, findsNWidgets(separateNewsCount));
      for (var i = 1; i <= 3; i++) {
        expect(
          find.descendant(of: notices, matching: find.text('Official notice $i')),
          findsOneWidget,
        );
      }
      expect(find.text('Official notice 4'), findsNothing);
      // The date only, as the website's notices (not "3h ago").
      expect(
        find.descendant(of: notices, matching: find.text('5 Nov 2026')),
        findsOneWidget,
      );
      // The main list never carries an official story.
      expect(
        find.descendant(
          of: find.byType(NewsListTile),
          matching: find.textContaining('Official notice'),
        ),
        findsNothing,
      );
      for (var i = 1; i <= 8; i++) {
        expect(find.text('Main story $i'), findsOneWidget);
      }
      // Placed after the sixth story, before the seventh.
      final head = _top(tester, _sectionHead('Official updates'));
      expect(_top(tester, find.text('Main story 6')), lessThan(head));
      expect(head, lessThan(_top(tester, find.text('Main story 7'))));

      expect(api.seen, contains('GET /v1/news?page=1&limit=12'));
      expect(
        api.seen,
        contains('GET /v1/news?page=1&limit=3&category=official-updates'),
      );
    });

    testWidgets('fewer than six stories: the block comes after all of them',
        (tester) async {
      await _pumpNews(tester, _Api(main: _main.take(2).toList()));
      final head = _top(tester, _sectionHead('Official updates'));
      expect(_top(tester, find.text('Main story 2')), lessThan(head));
    });

    testWidgets('See all opens the Official updates list, from the top',
        (tester) async {
      final api = _Api();
      await _pumpNews(tester, api, height: 900);
      await tester.scrollUntilVisible(find.text('See all'), 300,
          scrollable: _feed.first);
      await tester.tap(find.text('See all'));
      await _settle(tester);

      expect(
        api.seen,
        contains('GET /v1/news?page=1&limit=12&category=official-updates'),
      );
      final chip = tester.widgetList<ChoiceChip>(find.byType(ChoiceChip)).firstWhere(
            (c) => (c.label as Text).data == 'Official updates',
          );
      expect(chip.selected, isTrue);
      // Its own list: every official story, no block, no main story.
      expect(_sectionHead('Official updates'), findsNothing);
      expect(find.text('Official notice 1'), findsOneWidget);
      expect(find.text('Main story 1'), findsNothing);
      // The list starts at its top (the chips are on screen).
      expect(find.text('Latest'), findsOneWidget);
      expect(tester.getTopLeft(find.text('Latest')).dy, lessThan(200));
    });

    testWidgets('the chip opens the same list', (tester) async {
      final api = _Api();
      await _pumpNews(tester, api);
      await tester.tap(find.widgetWithText(ChoiceChip, 'Official updates'));
      await _settle(tester);
      expect(
        api.seen,
        contains('GET /v1/news?page=1&limit=12&category=official-updates'),
      );
      for (var i = 1; i <= 4; i++) {
        expect(find.text('Official notice $i'), findsOneWidget);
      }
      expect(_sectionHead('Official updates'), findsNothing);
    });

    testWidgets('no block on Most read or another category', (tester) async {
      await _pumpNews(tester, _Api(), width: 1200);
      await tester.tap(find.widgetWithText(ChoiceChip, 'Most read'));
      await _settle(tester);
      expect(_sectionHead('Official updates'), findsNothing);
      await tester.tap(find.widgetWithText(ChoiceChip, 'Markets'));
      await _settle(tester);
      expect(_sectionHead('Official updates'), findsNothing);
    });

    testWidgets('no official stories: no block, the chip stays',
        (tester) async {
      await _pumpNews(tester, _Api(official: const []));
      expect(_sectionHead('Official updates'), findsNothing);
      expect(find.widgetWithText(ChoiceChip, 'Official updates'), findsOneWidget);
    });

    testWidgets('an API without keepSeparate: Official updates still has both',
        (tester) async {
      await _pumpNews(
        tester,
        _Api(categories: [
          _cat('markets', 'Markets'),
          _cat('economy', 'Economy'),
          _cat('official-updates', 'Official updates'),
        ]),
      );
      expect(_chips(tester).sublist(0, 3),
          ['Latest', 'Most read', 'Official updates']);
      expect(_sectionHead('Official updates'), findsOneWidget);
    });

    testWidgets('switched off on the website side: an ordinary section again',
        (tester) async {
      await _pumpNews(
        tester,
        _Api(categories: [
          _cat('markets', 'Markets', false),
          _cat('economy', 'Economy', false),
          _cat('official-updates', 'Official updates', false),
        ]),
        width: 1200,
      );
      expect(_chips(tester), [
        'Latest',
        'Most read',
        'Markets',
        'Economy',
        'Official updates',
      ]);
      expect(_sectionHead('Official updates'), findsNothing);
    });

    testWidgets(
        'why it was missed: last in the row, a 390-wide phone doesn’t show it',
        (tester) async {
      // The categories in CMS order with nothing kept separate: the order
      // every app before this change showed (Official updates last).
      await _pumpNews(
        tester,
        _Api(categories: [
          _cat('markets', 'Markets', false),
          _cat('economy', 'Economy', false),
          _cat('official-updates', 'Official updates', false),
        ]),
      );
      final chip = find.widgetWithText(ChoiceChip, 'Official updates');
      if (chip.evaluate().isNotEmpty) {
        expect(tester.getRect(chip).left, greaterThan(390 - 24));
      }
    });

    testWidgets('a notice opens like any story, with its sources',
        (tester) async {
      final api = _Api();
      await _pumpNews(tester, api);
      await tester.tap(find.text('Official notice 1'));
      await _settle(tester);
      expect(find.byType(NewsReaderScreen), findsOneWidget);
      expect(api.seen, contains('GET /v1/news/story-o1?format=app'));
      await tester.scrollUntilVisible(find.text('Sources'), 200,
          scrollable: _feed.last);
      expect(find.text('Sources'), findsOneWidget);
      expect(
        find.text('Reserve Bank of India · Published 5 Nov 2026'),
        findsOneWidget,
      );
    });
  });

  goldens();
}

// ── Golden previews (only with --update-goldens) ────────────────────────

Future<ByteData> _font(String path) async =>
    ByteData.sublistView(File(path).readAsBytesSync());

Future<void> _loadFonts() async {
  final inter = FontLoader('Inter');
  for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold']) {
    inter.addFont(
        _font('D:/Projects/StockVirtue/mobile/assets/fonts/Inter-$w.ttf'));
  }
  await inter.load();
  await (FontLoader('MaterialIcons')
        ..addFont(_font(
          'C:/flutter/bin/cache/artifacts/material_fonts/materialicons-regular.otf',
        )))
      .load();
}

List<Map<String, dynamic>> _items(String file) =>
    ((jsonDecode(File('$_p/i2/$file').readAsStringSync()) as Map)['items']
            as List)
        .cast<Map<String, dynamic>>();

/// Serves the harness covers (http://localhost:3999/media/...) from
/// P/harness-media, so story pictures draw in the previews.
class _Covers implements HttpClient {
  @override
  Future<HttpClientRequest> getUrl(Uri url) async => _CoverRequest(url);
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

class _CoverRequest implements HttpClientRequest {
  _CoverRequest(this.url);
  final Uri url;
  @override
  final HttpHeaders headers = _NoHeaders();
  @override
  Future<HttpClientResponse> close() async {
    final f = File('$_p/harness-media${url.path}');
    return _CoverResponse(f.existsSync() ? f.readAsBytesSync() : null);
  }

  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

class _NoHeaders implements HttpHeaders {
  @override
  void add(String name, Object value, {bool preserveHeaderCase = false}) {}
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

class _CoverResponse extends Stream<List<int>> implements HttpClientResponse {
  _CoverResponse(this.bytes);
  final Uint8List? bytes;
  @override
  int get statusCode => bytes == null ? 404 : 200;
  @override
  int get contentLength => bytes?.length ?? 0;
  @override
  HttpClientResponseCompressionState get compressionState =>
      HttpClientResponseCompressionState.notCompressed;
  @override
  StreamSubscription<List<int>> listen(
    void Function(List<int>)? onData, {
    Function? onError,
    void Function()? onDone,
    bool? cancelOnError,
  }) =>
      Stream<List<int>>.fromIterable([?bytes]).listen(
        onData,
        onError: onError,
        onDone: onDone,
        cancelOnError: cancelOnError,
      );
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

/// Draws every cover the screen asks for, then lets the frames settle.
Future<void> _drawCovers(WidgetTester tester) async {
  await tester.runAsync(() async {
    for (final e in tester.elementList(find.byType(Image))) {
      final image = (e.widget as Image).image;
      await precacheImage(image, e);
    }
  });
  await _settle(tester);
}

void goldens() {
  final skip = !autoUpdateGoldenFiles;

  group('previews', () {
    setUpAll(() async {
      if (skip) return;
      goldenFileComparator =
          LocalFileComparator(Uri.file('${_out}official_updates_test.dart'));
    });

    // Set per test and cleared at the end of its body (a painting debug
    // variable still set when the body ends fails the test).
    setUp(() {
      if (skip) return;
      debugNetworkImageHttpClientProvider = _Covers.new;
    });

    /// The harness's real answers: its main news, and its one official test
    /// story with two more test notices (as a busy day would have).
    _Api harness() {
      final real = _items('official.json');
      final cats = (jsonDecode(File('$_p/i2/cats.json').readAsStringSync())
              as List)
          .cast<Map<String, dynamic>>();
      final story =
          (jsonDecode(File('$_p/i2/app.json').readAsStringSync()) as Map)
              .cast<String, dynamic>();
      return _Api(
        categories: cats,
        articles: {story['slug'] as String: story},
        main: _items('latest.json'),
        official: [
          ...real,
          _card('t2', 'Test notice: SEBI circular for the app check',
              category: 'official-updates',
              categoryName: 'Official updates',
              at: DateTime.utc(2026, 11, 5, 11)),
          _card('t3', 'Test notice: PIB release for the app check',
              category: 'official-updates',
              categoryName: 'Official updates',
              at: DateTime.utc(2026, 11, 4, 9)),
        ],
      );
    }

    Future<void> shot(String name, [Type of = NewsScreen]) async {
      await expectLater(find.byType(of), matchesGoldenFile('$name.png'));
      debugNetworkImageHttpClientProvider = null;
    }

    testWidgets('Latest with the Official updates block, dark', skip: skip,
        (tester) async {
      await _pumpNews(tester, harness(), height: 2300, ratio: 2);
      await _drawCovers(tester);
      await shot('01_latest_official_block_dark');
    });

    testWidgets('Latest with the Official updates block, light', skip: skip,
        (tester) async {
      await _pumpNews(tester, harness(),
          theme: buildLightTheme(), height: 2300, ratio: 2);
      await _drawCovers(tester);
      await shot('02_latest_official_block_light');
    });

    testWidgets('what a 390x844 phone shows first (the chip in view), dark',
        skip: skip, (tester) async {
      await _pumpNews(tester, harness(), height: 844, ratio: 2);
      await _drawCovers(tester);
      await shot('03_fold_390x844_dark');
    });

    testWidgets('the block on a 390x844 phone, dark', skip: skip,
        (tester) async {
      await _pumpNews(tester, harness(), height: 844, ratio: 2);
      await tester.scrollUntilVisible(_sectionHead('Official updates'), 400,
          scrollable: _feed.first);
      await tester.drag(_feed.first, const Offset(0, 120));
      await _drawCovers(tester);
      await shot('04_block_390x844_dark');
    });

    testWidgets('the Official updates list, dark', skip: skip, (tester) async {
      await _pumpNews(tester, harness(), height: 844, ratio: 2);
      await tester.tap(find.widgetWithText(ChoiceChip, 'Official updates'));
      await _settle(tester);
      await _drawCovers(tester);
      await shot('05_official_list_dark');
    });

    testWidgets('a notice opened in the reader, dark', skip: skip,
        (tester) async {
      await _pumpNews(tester, harness(), height: 1200, ratio: 2);
      await tester.tap(find.widgetWithText(ChoiceChip, 'Official updates'));
      await _settle(tester);
      await tester.tap(find.text(_items('official.json').first['title'] as String));
      await _settle(tester);
      await _drawCovers(tester);
      await shot('06_notice_reader_dark', NewsReaderScreen);
    });
  });
}
