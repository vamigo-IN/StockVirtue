import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stockvirtue/core/secure_storage.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/features/academy/bonus_quiz_models.dart';
import 'package:stockvirtue/features/academy/learn_repository.dart';
import 'package:stockvirtue/features/academy/screens/academy_screen.dart';
import 'package:stockvirtue/features/ads/ads_config.dart';
import 'package:stockvirtue/features/ads/ads_providers.dart';
import 'package:stockvirtue/features/ads/personalised_ads.dart';
import 'package:stockvirtue/features/announcements/announcement_actions.dart';
import 'package:stockvirtue/features/announcements/announcement_models.dart';
import 'package:stockvirtue/features/announcements/announcements_repository.dart';
import 'package:stockvirtue/features/announcements/featured_quiz.dart';
import 'package:stockvirtue/features/announcements/widgets/home_banners.dart';
import 'package:stockvirtue/features/privacy/privacy_repository.dart';
import 'package:stockvirtue/features/privacy/screens/privacy_screen.dart';

String _iso(DateTime t) => t.toUtc().toIso8601String();

Map<String, dynamic> _me({
  int attempts = 0,
  int attemptsLeft = 3,
  bool passed = false,
  Map<String, dynamic>? open,
}) => {
  'attempts': attempts,
  'attemptsLeft': attemptsLeft,
  'bestRight': 0,
  'bestDurationMs': 0,
  'passed': passed,
  'score': 0,
  'rank': null,
  'prize': null,
  'open': open,
};

/// A quiz as GET /learn/bonus-quizzes sends it.
Map<String, dynamic> _quiz({
  String id = 'q1',
  String title = 'Weekend markets quiz',
  String status = 'live',
  Duration startsIn = const Duration(hours: -1),
  Duration endsIn = const Duration(hours: 3),
  String reward = 'available',
  Map<String, dynamic>? me,
}) {
  final now = DateTime.now();
  return {
    'id': id,
    'title': title,
    'description': '',
    'status': status,
    'startsAt': _iso(now.add(startsIn)),
    'endsAt': _iso(now.add(endsIn)),
    'questions': 3,
    'timeLimitSec': 300,
    'maxAttempts': 3,
    'passPercent': 60,
    'passMark': 2,
    'reward': {
      'amount': 10000,
      'state': reward,
      'needsAd': false,
      'verify': 'app',
      'noAdFallback': true,
      'retryWithAd': false,
    },
    'prizes': [100000, 50000, 25000],
    'me': me,
  };
}

BonusQuizList _list(List<Map<String, dynamic>> quizzes) =>
    BonusQuizList.fromJson({
      'serverNow': _iso(DateTime.now()),
      'quizzes': quizzes,
    });

const _notice = Announcement(
  id: 'aaaaaaaaaaaa',
  version: 1,
  title: 'Markets shut on Friday',
  body: 'Trading resumes on Monday at 9:15 am.',
);

Future<List<dynamic>> _saved() async {
  final raw = await appSecureStorage.read(key: DismissedBanners.storageKey);
  return raw == null ? const [] : jsonDecode(raw) as List<dynamic>;
}

/// Frames for the banner's size animation and the snack bar. Not
/// pumpAndSettle: a countdown ticks every second.
Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 12; i++) {
    await tester.pump(const Duration(milliseconds: 60));
  }
}

Future<void> _pumpBanners(
  WidgetTester tester, {
  HomeAnnouncements announcements = HomeAnnouncements.none,
  BonusQuizList quizzes = BonusQuizList.empty,
}) async {
  tester.view.physicalSize = const Size(1080, 2400);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        homeAnnouncementsProvider.overrideWith((ref) async => announcements),
        bonusQuizzesProvider.overrideWith((ref) async => quizzes),
      ],
      child: MaterialApp(
        theme: buildDarkTheme(),
        home: const Scaffold(body: SingleChildScrollView(child: HomeBanners())),
      ),
    ),
  );
  await _settle(tester);
}

/// Unmounts the banners, so their countdowns and timers stop.
Future<void> _done(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 3));
}

class _Ads extends AdsController {
  _Ads(this.initial);
  final AdsState initial;

  @override
  AdsState build() => initial;
}

const _privacy = PrivacyStatus(
  needsNotice: false,
  analytics: false,
  nominee: null,
  openRequests: 0,
  info: PrivacyInfo(
    noticeVersion: '2026-12-09',
    legalName: 'StockVirtue',
    officerName: null,
    officerEmail: 'support@example.com',
    officerPhone: null,
    responseDays: 30,
  ),
);

Future<void> _pumpPrivacy(WidgetTester tester, AdsConfig config) async {
  tester.view.physicalSize = const Size(1080, 2400);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        privacyStatusProvider.overrideWith((ref) async => _privacy),
        adsProvider.overrideWith(
          () => _Ads(AdsState(config: config, ready: true)),
        ),
        adPrivacyOptionsProvider.overrideWith((ref) async => false),
      ],
      child: MaterialApp(theme: buildDarkTheme(), home: const PrivacyScreen()),
    ),
  );
  await _settle(tester);
}

void main() {
  setUp(() => FlutterSecureStorage.setMockInitialValues(<String, String>{}));

  group('announcement models', () {
    test('a button opens a known screen or an https page, nothing else', () {
      final screen = AnnouncementButton.fromJson({
        'label': ' Open ',
        'screen': 'academy',
      })!;
      expect(screen.label, 'Open');
      expect(screen.screen, 'academy');
      expect(screen.url, isNull);
      final page = AnnouncementButton.fromJson({
        'label': 'Read',
        'url': 'https://stockvirtue.com/news/holiday',
      })!;
      expect(page.url.toString(), 'https://stockvirtue.com/news/holiday');
      expect(page.screen, isNull);
      // A screen this version doesn't have, plain http, scripts, no label.
      for (final raw in [
        {'label': 'New', 'screen': 'wallet2'},
        {'label': 'Plain', 'url': 'http://stockvirtue.com'},
        {'label': 'Script', 'url': 'javascript:alert(1)'},
        {'label': 'No host', 'url': 'https:///x'},
        {'label': '  ', 'screen': 'news'},
      ]) {
        expect(AnnouncementButton.fromJson(raw), isNull, reason: '$raw');
      }
      expect(AnnouncementButton.fromJson(null), isNull);
      expect(AnnouncementButton.fromJson('news'), isNull);
    });

    test('every screen the admin can pick opens', () {
      for (final id in kAnnouncementScreens) {
        expect(announcementScreen(id), isNotNull, reason: id);
      }
      expect(announcementScreen('academy'), isA<AcademyScreen>());
      expect(announcementScreen('wallet2'), isNull);
      expect(announcementScreen(null), isNull);
    });

    test('an announcement from the server', () {
      final a = Announcement.fromJson({
        'id': 'aaaaaaaaaaaa',
        'version': 3,
        'title': ' Markets shut ',
        'body': ' Friday. ',
        'tone': 'warning',
        'dismissible': false,
        'button': {'label': 'Calendar', 'screen': 'news'},
        'endsAt': '2026-12-10T10:00:00.000Z',
      })!;
      expect(a.title, 'Markets shut');
      expect(a.body, 'Friday.');
      expect(a.tone, AnnouncementTone.warning);
      expect(a.dismissible, isFalse);
      expect(a.button?.screen, 'news');
      expect(a.endsAt, DateTime.utc(2026, 12, 10, 10));
      expect(a.dismissKey, 'a:aaaaaaaaaaaa:3');

      final plain = Announcement.fromJson({
        'id': 'b',
        'title': 'Hi',
        'tone': 'neon',
      })!;
      expect(plain.tone, AnnouncementTone.info);
      expect(plain.dismissible, isTrue);
      expect(plain.version, 1);
      expect(plain.body, '');
      expect(plain.button, isNull);
      expect(plain.endsAt, isNull);

      expect(Announcement.fromJson({'id': '', 'title': 'x'}), isNull);
      expect(Announcement.fromJson({'id': 'c', 'title': '  '}), isNull);
      expect(Announcement.fromJson('nope'), isNull);
    });

    test('the banner list, and the server clock', () {
      final home = HomeAnnouncements.fromJson({
        'serverNow': _iso(DateTime.now().add(const Duration(minutes: 5))),
        'showBonusQuiz': false,
        'announcements': [
          {'id': 'a', 'title': 'One'},
          {'title': 'No id'},
          7,
          {'id': 'b', 'title': 'Two'},
        ],
      });
      expect(home.items.map((a) => a.id), ['a', 'b']);
      expect(home.showBonusQuiz, isFalse);
      expect(
        (home.offset - const Duration(minutes: 5)).abs(),
        lessThan(const Duration(seconds: 5)),
      );
      final old = HomeAnnouncements.fromJson(const {});
      expect(old.items, isEmpty);
      expect(old.showBonusQuiz, isTrue);
      expect(old.offset, Duration.zero);
    });

    test('a server from before announcements: none', () async {
      Dio answering(int status, [Map<String, dynamic>? data]) => Dio()
        ..interceptors.add(
          InterceptorsWrapper(
            onRequest: (o, h) {
              if (status == 200) {
                h.resolve(
                  Response(requestOptions: o, statusCode: 200, data: data),
                );
              } else {
                h.reject(
                  DioException(
                    requestOptions: o,
                    response: Response(requestOptions: o, statusCode: status),
                  ),
                );
              }
            },
          ),
        );
      final none = await AnnouncementsRepository(answering(404)).fetch();
      expect(none.items, isEmpty);
      expect(none.showBonusQuiz, isTrue);
      final some = await AnnouncementsRepository(
        answering(200, <String, dynamic>{
          'announcements': [
            {'id': 'a', 'title': 'One'},
          ],
          'showBonusQuiz': true,
        }),
      ).fetch();
      expect(some.items.single.title, 'One');
      await expectLater(
        AnnouncementsRepository(answering(500)).fetch(),
        throwsA(isA<DioException>()),
      );
    });
  });

  group('the featured bonus quiz', () {
    final now = DateTime.now();

    test('a reward to claim comes first', () {
      final f = featuredQuiz(
        _list([
          _quiz(id: 'live1'),
          _quiz(
            id: 'done1',
            status: 'finished',
            startsIn: const Duration(hours: -5),
            endsIn: const Duration(hours: -1),
            reward: 'earned',
            me: _me(attempts: 1, attemptsLeft: 2, passed: true),
          ),
        ]),
        now,
      )!;
      expect(f.quiz.id, 'done1');
      expect(f.stage, QuizStage.claim);
      expect(f.dismissKey, 'q:done1:claim');
      expect(featuredQuizAction(f), 'Claim your reward');
    });

    test('then a live one: a try under way, else the one closing first', () {
      final soonest = featuredQuiz(
        _list([
          _quiz(id: 'late', endsIn: const Duration(hours: 5)),
          _quiz(id: 'soon', endsIn: const Duration(hours: 1)),
          _quiz(
            id: 'up',
            status: 'upcoming',
            startsIn: const Duration(minutes: 30),
            endsIn: const Duration(hours: 4),
          ),
        ]),
        now,
      )!;
      expect(soonest.quiz.id, 'soon');
      expect(soonest.stage, QuizStage.live);
      expect(soonest.dismissKey, 'q:soon:live');

      final mine = featuredQuiz(
        _list([
          _quiz(id: 'soon', endsIn: const Duration(hours: 1)),
          _quiz(
            id: 'mine',
            endsIn: const Duration(hours: 5),
            me: _me(
              attempts: 1,
              attemptsLeft: 2,
              open: {
                'attemptId': 'a1',
                'number': 1,
                'deadline': _iso(now.add(const Duration(minutes: 4))),
              },
            ),
          ),
        ]),
        now,
      )!;
      expect(mine.quiz.id, 'mine');
      expect(featuredQuizAction(mine), 'Finish your try');
    });

    test('then the next to open, then the latest results', () {
      final next = featuredQuiz(
        _list([
          _quiz(
            id: 'later',
            status: 'upcoming',
            startsIn: const Duration(hours: 5),
            endsIn: const Duration(hours: 8),
          ),
          _quiz(
            id: 'next',
            status: 'upcoming',
            startsIn: const Duration(hours: 1),
            endsIn: const Duration(hours: 3),
          ),
          _quiz(
            id: 'paid',
            status: 'finished',
            startsIn: const Duration(hours: -9),
            endsIn: const Duration(hours: -2),
          ),
        ]),
        now,
      )!;
      expect(next.quiz.id, 'next');
      expect(next.stage, QuizStage.upcoming);
      expect(featuredQuizAction(next), 'See the prizes and rules');

      final settling = featuredQuiz(
        _list([
          _quiz(
            id: 'paid',
            status: 'finished',
            startsIn: const Duration(hours: -9),
            endsIn: const Duration(hours: -2),
          ),
          _quiz(
            id: 'closing',
            status: 'ended',
            startsIn: const Duration(hours: -3),
            endsIn: const Duration(minutes: -1),
          ),
        ]),
        now,
      )!;
      expect(settling.quiz.id, 'closing');
      expect(settling.stage, QuizStage.settling);
      expect(featuredQuizAction(settling), isNull);

      final results = featuredQuiz(
        _list([
          _quiz(
            id: 'paid',
            status: 'finished',
            startsIn: const Duration(hours: -9),
            endsIn: const Duration(hours: -2),
          ),
        ]),
        now,
      )!;
      expect(results.stage, QuizStage.results);
      expect(results.dismissKey, 'q:paid:results');
      expect(featuredQuizAction(results), 'See the results');

      // Results stay two days.
      final gone = _list([
        _quiz(
          id: 'old',
          status: 'finished',
          startsIn: const Duration(days: -4),
          endsIn: const Duration(days: -3),
        ),
      ]);
      expect(featuredQuiz(gone, now), isNull);
      expect(featuredQuiz(BonusQuizList.empty, now), isNull);
    });

    test("a live quiz's action follows this person's standing", () {
      String? action(Map<String, dynamic>? me) =>
          featuredQuizAction(featuredQuiz(_list([_quiz(me: me)]), now)!);
      expect(action(null), 'Play now');
      expect(action(_me(attempts: 1, attemptsLeft: 2)), 'Try again');
      expect(action(_me(attempts: 3, attemptsLeft: 0)), 'See the leaderboard');
      expect(
        action(_me(attempts: 1, attemptsLeft: 2, passed: true)),
        'See the leaderboard',
      );
    });
  });

  group('closed banners on this phone', () {
    test('the newest 100 are kept; closing again moves one to the end; '
        'Undo puts it back', () async {
      final c = ProviderContainer();
      addTearDown(c.dispose);
      expect(await c.read(dismissedBannersProvider.future), isEmpty);
      final banners = c.read(dismissedBannersProvider.notifier);
      for (var i = 0; i < 105; i++) {
        await banners.dismiss('a:$i:1');
      }
      var kept = c.read(dismissedBannersProvider).value!;
      expect(kept.length, DismissedBanners.keep);
      expect(kept.first, 'a:5:1');
      expect(kept.last, 'a:104:1');

      await banners.dismiss('a:50:1');
      kept = c.read(dismissedBannersProvider).value!;
      expect(kept.length, DismissedBanners.keep);
      expect(kept.last, 'a:50:1');
      expect(kept.where((k) => k == 'a:50:1').length, 1);
      expect(banners.isDismissed('a:50:1'), isTrue);

      await banners.restore('a:50:1');
      expect(banners.isDismissed('a:50:1'), isFalse);

      // Kept on the phone.
      final again = ProviderContainer();
      addTearDown(again.dispose);
      final saved = await again.read(dismissedBannersProvider.future);
      expect(saved.length, DismissedBanners.keep - 1);
      expect(saved, isNot(contains('a:50:1')));
    });

    test('an unreadable list hides nothing', () async {
      FlutterSecureStorage.setMockInitialValues(<String, String>{
        DismissedBanners.storageKey: 'not json',
      });
      final c = ProviderContainer();
      addTearDown(c.dispose);
      expect(await c.read(dismissedBannersProvider.future), isEmpty);
    });
  });

  group('personalised ads', () {
    test('on unless turned off, and kept on the phone', () async {
      final c = ProviderContainer();
      addTearDown(c.dispose);
      expect(await c.read(personalisedAdsProvider.future), isTrue);
      await c.read(personalisedAdsProvider.notifier).set(false);
      expect(c.read(personalisedAdsProvider).value, isFalse);
      expect(
        await appSecureStorage.read(key: PersonalisedAdsChoice.storageKey),
        'off',
      );
      final again = ProviderContainer();
      addTearDown(again.dispose);
      expect(await again.read(personalisedAdsProvider.future), isFalse);
      await again.read(personalisedAdsProvider.notifier).set(true);
      expect(
        await appSecureStorage.read(key: PersonalisedAdsChoice.storageKey),
        'on',
      );
    });

    test('the ad requests follow the choice', () async {
      final c = ProviderContainer();
      addTearDown(c.dispose);
      c.listen(adsProvider, (_, _) {});
      // Not read yet: non-personalised.
      expect(c.read(adsProvider).personAllows, isFalse);
      await c.read(personalisedAdsProvider.future);
      await Future<void>.delayed(Duration.zero);
      expect(c.read(adsProvider).personAllows, isTrue);

      // The admin hasn't offered them (no settings yet): still not.
      expect(c.read(adsProvider).personalised, isFalse);

      await c.read(personalisedAdsProvider.notifier).set(false);
      await Future<void>.delayed(Duration.zero);
      expect(c.read(adsProvider).personAllows, isFalse);
      expect(c.read(adsProvider).request().nonPersonalizedAds, isTrue);
    });

    testWidgets('Privacy has the switch while the admin offers them', (
      tester,
    ) async {
      await _pumpPrivacy(
        tester,
        const AdsConfig(enabled: true, personalised: true),
      );
      expect(find.text('Personalised ads'), findsOneWidget);
      expect(find.textContaining('advertising ID'), findsOneWidget);
      final toggle = find.byType(Switch).last;
      expect(tester.widget<Switch>(toggle).value, isTrue);
      await tester.tap(toggle);
      await tester.pump();
      expect(tester.widget<Switch>(find.byType(Switch).last).value, isFalse);
      expect(
        await appSecureStorage.read(key: PersonalisedAdsChoice.storageKey),
        'off',
      );
      await _done(tester);

      // Not offered: no switch.
      await _pumpPrivacy(tester, const AdsConfig(enabled: true));
      expect(find.text('Personalised ads'), findsNothing);
      await _done(tester);
    });
  });

  group('Home banners', () {
    testWidgets('nothing to show takes no room', (tester) async {
      await _pumpBanners(tester);
      expect(find.byType(AnnouncementCard), findsNothing);
      expect(find.byType(BonusQuizBanner), findsNothing);
      expect(tester.getSize(find.byType(HomeBanners)).height, 0);
      await _done(tester);
    });

    testWidgets('an announcement closes, comes back with Undo, and stays '
        'closed until the admin shows a change again', (tester) async {
      const home = HomeAnnouncements(items: [_notice]);
      await _pumpBanners(tester, announcements: home);
      expect(find.text('ANNOUNCEMENT'), findsOneWidget);
      expect(find.text('Markets shut on Friday'), findsOneWidget);
      expect(
        find.text('Trading resumes on Monday at 9:15 am.'),
        findsOneWidget,
      );

      await tester.tap(find.byTooltip('Close'));
      await _settle(tester);
      expect(find.text('Markets shut on Friday'), findsNothing);
      expect(find.text('Announcement closed'), findsOneWidget);
      expect(await _saved(), ['a:aaaaaaaaaaaa:1']);

      await tester.tap(find.text('Undo'));
      await _settle(tester);
      expect(find.text('Markets shut on Friday'), findsOneWidget);
      expect(await _saved(), isEmpty);

      await tester.tap(find.byTooltip('Close'));
      await _settle(tester);
      await _done(tester);

      // The next launch: still closed.
      await _pumpBanners(tester, announcements: home);
      expect(find.text('Markets shut on Friday'), findsNothing);
      await _done(tester);

      // "Show it again": a new version.
      await _pumpBanners(
        tester,
        announcements: const HomeAnnouncements(
          items: [
            Announcement(
              id: 'aaaaaaaaaaaa',
              version: 2,
              title: 'Markets shut on Friday',
            ),
          ],
        ),
      );
      expect(find.text('Markets shut on Friday'), findsOneWidget);
      await _done(tester);
    });

    testWidgets('a permanent one has no close; an ended one is gone', (
      tester,
    ) async {
      await _pumpBanners(
        tester,
        announcements: HomeAnnouncements(
          items: [
            const Announcement(
              id: 'bbbbbbbbbbbb',
              version: 1,
              title: 'Read the new rules',
              tone: AnnouncementTone.warning,
              dismissible: false,
              button: AnnouncementButton(
                label: 'Open Academy',
                screen: 'academy',
              ),
            ),
            Announcement(
              id: 'cccccccccccc',
              version: 1,
              title: 'Yesterday only',
              endsAt: DateTime.now().subtract(const Duration(minutes: 1)),
            ),
          ],
        ),
      );
      expect(find.text('Read the new rules'), findsOneWidget);
      expect(find.text('Open Academy'), findsOneWidget);
      expect(find.byTooltip('Close'), findsNothing);
      expect(find.text('Yesterday only'), findsNothing);
      await _done(tester);
    });

    testWidgets('the live quiz: status, countdown to the second, what it '
        'pays, and a close that lasts until it moves on', (tester) async {
      await _pumpBanners(
        tester,
        announcements: const HomeAnnouncements(items: [_notice]),
        quizzes: _list([_quiz()]),
      );
      expect(find.text('BONUS QUIZ'), findsOneWidget);
      expect(find.text('LIVE'), findsOneWidget);
      expect(find.text('Weekend markets quiz'), findsOneWidget);
      expect(
        find.textContaining(RegExp(r'^Closes in 2:59:\d\d$')),
        findsOneWidget,
      );
      expect(find.textContaining('Pass: '), findsOneWidget);
      expect(find.textContaining('Top 3: up to'), findsOneWidget);
      expect(find.text('Play now'), findsOneWidget);
      // Announcements first, then the quiz.
      expect(
        tester.getTopLeft(find.text('ANNOUNCEMENT')).dy,
        lessThan(tester.getTopLeft(find.text('BONUS QUIZ')).dy),
      );

      await tester.tap(find.byTooltip('Close').last);
      await _settle(tester);
      expect(find.text('BONUS QUIZ'), findsNothing);
      expect(find.text('Markets shut on Friday'), findsOneWidget);
      expect(find.text('Hidden until the quiz moves on'), findsOneWidget);
      expect(await _saved(), ['q:q1:live']);
      await _done(tester);

      // Passed: a reward to claim brings it back.
      await _pumpBanners(
        tester,
        quizzes: _list([
          _quiz(
            reward: 'earned',
            me: _me(attempts: 1, attemptsLeft: 2, passed: true),
          ),
        ]),
      );
      expect(find.text('REWARD WAITING'), findsOneWidget);
      expect(find.textContaining('Claim '), findsWidgets);
      expect(find.text('Claim your reward'), findsOneWidget);
      await _done(tester);
    });

    testWidgets('coming up, days away, being settled and settled', (
      tester,
    ) async {
      await _pumpBanners(
        tester,
        quizzes: _list([
          _quiz(
            status: 'upcoming',
            startsIn: const Duration(hours: 2),
            endsIn: const Duration(hours: 5),
          ),
        ]),
      );
      expect(find.text('SOON'), findsOneWidget);
      expect(
        find.textContaining(RegExp(r'^Opens in 1:59:\d\d$')),
        findsOneWidget,
      );
      expect(find.text('See the prizes and rules'), findsOneWidget);
      await _done(tester);

      await _pumpBanners(
        tester,
        quizzes: _list([_quiz(endsIn: const Duration(days: 2, hours: 4))]),
      );
      expect(
        find.textContaining(RegExp(r'^Closes in 2 d 03:59:\d\d$')),
        findsOneWidget,
      );
      await _done(tester);

      await _pumpBanners(
        tester,
        quizzes: _list([
          _quiz(
            status: 'ended',
            startsIn: const Duration(hours: -3),
            endsIn: const Duration(minutes: -1),
          ),
        ]),
      );
      expect(find.text('RESULTS SOON'), findsOneWidget);
      expect(find.textContaining('results in a minute'), findsOneWidget);
      expect(find.byType(TextButton), findsNothing);
      await _done(tester);

      await _pumpBanners(
        tester,
        quizzes: _list([
          _quiz(
            status: 'finished',
            startsIn: const Duration(hours: -9),
            endsIn: const Duration(hours: -2),
          ),
        ]),
      );
      expect(find.text('RESULTS OUT'), findsOneWidget);
      expect(find.text('See the results'), findsOneWidget);
      await _done(tester);
    });

    testWidgets('the admin can keep the quiz off the banner', (tester) async {
      await _pumpBanners(
        tester,
        announcements: const HomeAnnouncements(showBonusQuiz: false),
        quizzes: _list([_quiz()]),
      );
      expect(find.text('BONUS QUIZ'), findsNothing);
      await _done(tester);
    });
  });
}
