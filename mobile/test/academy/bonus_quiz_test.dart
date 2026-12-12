import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stockvirtue/core/response_cache.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/data/models/user.dart';
import 'package:stockvirtue/features/academy/academy_bonus_tag.dart';
import 'package:stockvirtue/features/academy/academy_catalog.dart';
import 'package:stockvirtue/features/academy/academy_icons.dart';
import 'package:stockvirtue/features/academy/bonus_quiz_format.dart';
import 'package:stockvirtue/features/academy/bonus_quiz_models.dart';
import 'package:stockvirtue/features/academy/learn_models.dart';
import 'package:stockvirtue/features/academy/learn_repository.dart';
import 'package:stockvirtue/features/academy/lesson_definitions.dart';
import 'package:stockvirtue/features/academy/lesson_progress.dart';
import 'package:stockvirtue/features/academy/screens/academy_screen.dart';
import 'package:stockvirtue/features/academy/screens/bonus_quiz_screen.dart';
import 'package:stockvirtue/features/auth/auth_controller.dart';
import 'package:stockvirtue/features/notifications/notifications_provider.dart';

String _iso(DateTime t) => t.toUtc().toIso8601String();

Map<String, dynamic> _reward(String state) => {
  'amount': 10000,
  'state': state,
  'needsAd': false,
  'verify': 'app',
  'noAdFallback': true,
  'retryWithAd': false,
};

Map<String, dynamic> _quizJson({
  String status = 'live',
  Duration startsIn = const Duration(hours: -1),
  Duration endsIn = const Duration(hours: 3),
  Map<String, dynamic>? me,
  String reward = 'available',
}) {
  final now = DateTime.now();
  return {
    'id': '11111111-2222-3333-4444-555555555555',
    'title': 'Weekend markets quiz',
    'description': 'Three questions on the week.',
    'status': status,
    'startsAt': _iso(now.add(startsIn)),
    'endsAt': _iso(now.add(endsIn)),
    'questions': 3,
    'timeLimitSec': 300,
    'maxAttempts': 3,
    'passPercent': 60,
    'passMark': 2,
    'reward': _reward(reward),
    'prizes': [100000, 50000, 25000],
    'scoring': {
      'pointsRight': 100,
      'penaltyWrong': 25,
      'penaltyRetry': 100,
      'speedBonus': 100,
    },
    'me': me,
  };
}

const _questions = [
  {
    'question': 'Q1?',
    'options': ['A1', 'B1'],
  },
  {
    'question': 'Q2?',
    'options': ['A2', 'B2'],
  },
  {
    'question': 'Q3?',
    'options': ['A3', 'B3', 'C3'],
  },
];

/// The server, for one quiz: right answers [1, 0, 2], pass mark 2.
class _FakeLearn extends LearnRepository {
  _FakeLearn() : super(Dio());

  Map<String, dynamic> quizData = _quizJson();
  List<Map<String, dynamic>> leaders = const [];
  int passers = 0;
  List<Map<String, dynamic>>? review;
  Duration tryTime = const Duration(minutes: 5);
  Map<String, dynamic>? catalogJson;
  final submitted = <List<int>>[];
  final claims = <({String? ticket, bool noAd})>[];
  int starts = 0;
  Map<String, dynamic>? _open;

  Map<String, dynamic> _standing({
    required int right,
    required bool passed,
    Map<String, dynamic>? open,
  }) => {
    'attempts': starts,
    'attemptsLeft': 3 - starts,
    'bestRight': right,
    'bestDurationMs': 65000,
    'passed': passed,
    'score': passed ? 250 : 0,
    'rank': passed ? 1 : null,
    'prize': null,
    'open': open,
  };

  @override
  Future<BonusQuizDetail> bonusQuiz(String id) async =>
      BonusQuizDetail.fromJson({
        ...quizData,
        'serverNow': _iso(DateTime.now()),
        'passers': passers,
        'leaders': leaders,
        'review': review,
      });

  @override
  Future<BonusQuizList> bonusQuizzes() async => BonusQuizList.fromJson({
    'serverNow': _iso(DateTime.now()),
    'quizzes': [quizData],
  });

  @override
  Future<StartedTry> startBonusTry(String id) async {
    // The try still running comes back as it is.
    final open =
        _open ??
        {
          'attemptId': 'a${++starts}',
          'number': starts,
          'deadline': _iso(DateTime.now().add(tryTime)),
        };
    _open = open;
    quizData = {
      ...quizData,
      'me': _standing(right: 0, passed: false, open: open),
    };
    return StartedTry.fromJson({
      ...open,
      'serverNow': _iso(DateTime.now()),
      'questions': _questions,
    });
  }

  @override
  Future<TryResult> submitBonusTry(
    String id,
    String attemptId,
    List<int> answers,
  ) async {
    submitted.add(answers);
    _open = null;
    final right = [
      answers[0] == 1,
      answers[1] == 0,
      answers[2] == 2,
    ].where((r) => r).length;
    final passed = right >= 2;
    final me = _standing(right: right, passed: passed);
    final reward = _reward(passed ? 'earned' : 'available');
    quizData = {...quizData, 'me': me, 'reward': reward};
    return TryResult.fromJson({
      'right': right,
      'total': 3,
      'passed': passed,
      'passMark': 2,
      'timedOut': false,
      'me': me,
      'reward': reward,
    });
  }

  @override
  Future<String> quizRewardTicket(String id) async => 'ab' * 16;

  @override
  Future<BonusClaim> claimQuizReward(
    String id, {
    String? ticket,
    bool noAd = false,
  }) async {
    claims.add((ticket: ticket, noAd: noAd));
    quizData = {...quizData, 'reward': _reward('claimed')};
    return const BonusClaim(claimed: true, amount: 10000);
  }

  @override
  Future<Map<String, dynamic>> catalog() async {
    final json = catalogJson;
    if (json == null) throw DioException(requestOptions: RequestOptions());
    return json;
  }

  @override
  Future<AcademyBonuses> bonuses() async => const AcademyBonuses();

  @override
  Future<Set<String>> fetchCompleted() async => const {};
}

class _FakeNotifications extends NotificationsNotifier {
  final titles = <String>[];

  @override
  Future<List<AppNotification>> build() async => const [];

  @override
  Future<void> push({
    required AppNotificationKind kind,
    required String title,
    required String body,
  }) async {
    titles.add(title);
  }
}

class _MemoryCache extends ResponseCache {
  _MemoryCache() : super(const FlutterSecureStorage());
  final values = <String, Object>{};

  @override
  Future<void> write(String key, Object value) async =>
      values[key] = jsonDecode(jsonEncode(value)) as Object;

  @override
  Future<T?> read<T>(String key) async => values[key] as T?;
}

const _user = AppUser(
  id: 'u1',
  phone: null,
  email: 'someone@example.com',
  displayName: 'Someone',
  avatarUrl: null,
  tradeEmailsOptIn: false,
  status: 'ACTIVE',
  profileComplete: true,
  authProvider: 'email',
  createdAt: null,
  lastLoginAt: null,
  referralCode: null,
  referredById: null,
);

class _SignedIn extends AuthController {
  @override
  Future<AppUser?> build() async => _user;
}

class _NoProgress extends LessonProgressNotifier {
  @override
  Future<Set<String>> build() async => {'s1'};
}

/// Frames for page and dialog transitions. Not pumpAndSettle: a countdown
/// ticks every second.
Future<void> _settle(WidgetTester tester) async {
  for (var i = 0; i < 12; i++) {
    await tester.pump(const Duration(milliseconds: 60));
  }
}

Future<_FakeNotifications> _pump(
  WidgetTester tester,
  _FakeLearn learn, {
  Widget home = const BonusQuizScreen(
    quizId: '11111111-2222-3333-4444-555555555555',
  ),
  List<dynamic> extra = const [],
}) async {
  // Tall enough that every section of the page is built (a lazy list).
  tester.view.physicalSize = const Size(1290, 12000);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.reset);
  final notes = _FakeNotifications();
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        learnRepositoryProvider.overrideWithValue(learn),
        notificationsProvider.overrideWith(() => notes),
        ...extra.cast(),
      ],
      child: MaterialApp(theme: buildDarkTheme(), home: home),
    ),
  );
  await _settle(tester);
  return notes;
}

Future<void> _tap(WidgetTester tester, Finder finder) async {
  await tester.ensureVisible(finder);
  await tester.pump();
  await tester.tap(finder);
  await _settle(tester);
}

Finder _inDialog(String text) =>
    find.descendant(of: find.byType(AlertDialog), matching: find.text(text));

/// Unmounts the screens, so their countdowns stop.
Future<void> _done(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 3));
}

void main() {
  group('models and formats', () {
    test('a catalog lesson from the server', () {
      final catalog = AcademyCatalog.tryParse({
        'version': 'v1',
        'modules': [
          {
            'id': 'basics',
            'title': 'Basics',
            'blurb': 'Start here.',
            'lessons': [
              {
                'id': 's1',
                'title': 'Shares',
                'blurb': 'What a share is.',
                'icon': 'show_chart',
                'tint': '#06b6d4',
                'cards': [
                  {'kind': 'note', 'heading': 'One', 'body': 'Text one.'},
                  {
                    'kind': 'example',
                    'heading': 'Two',
                    'body': 'Text two.',
                    'icon': 'no_such_icon',
                    'tint': 'nope',
                  },
                  {'kind': 'note', 'heading': 'Bad'},
                ],
                'quizSize': 2,
              },
              {
                'id': 's2',
                'title': 'Read only',
                'blurb': '',
                'icon': 'school',
                'tint': '#22C55E',
                'cards': [
                  {'kind': 'note', 'heading': 'H', 'body': 'B'},
                ],
                'quizSize': 0,
              },
              {'title': 'No id'},
            ],
          },
        ],
      })!;
      expect(catalog.modules.single.lessons.map((l) => l.id), ['s1', 's2']);
      final s1 = catalog.lessons.first;
      expect(s1.icon, Icons.show_chart);
      expect(s1.tint, const Color(0xFF06B6D4));
      expect(s1.cards.length, 2);
      final example = s1.cards[1] as LessonExample;
      expect(example.icon, Icons.school);
      expect(example.tint, const Color(0xFF22C55E));
      expect(s1.quizSize, 2);
      expect(s1.hasQuiz, isTrue);
      expect(s1.readableCount, 2);
      expect(catalog.lessons[1].hasQuiz, isFalse);
      expect(catalog.stale, isTrue);
      expect(AcademyCatalog.tryParse({'modules': 'x'}), isNull);
      expect(AcademyCatalog.tryParse(null), isNull);
      // The bundled lessons count their own quiz cards.
      final bundled = AcademyCatalog.bundled.lessons;
      expect(bundled.length, 17);
      expect(bundled.every((l) => l.quizSize > 0), isTrue);
    });

    test('tints and formats', () {
      expect(academyTint('#ec4899'), const Color(0xFFEC4899));
      expect(academyTint('EC4899'), const Color(0xFFEC4899));
      expect(academyTint(null), const Color(0xFF22C55E));
      expect(quizDuration(42000), '42 s');
      expect(quizDuration(180000), '3 min');
      expect(quizDuration(185000), '3 min 05 s');
      expect(countdownText(const Duration(minutes: 3, seconds: 7)), '3:07');
      expect(countdownText(const Duration(seconds: 42)), '0:42');
      expect(countdownText(const Duration(hours: 2, minutes: 5)), '2:05:00');
      expect(
        countdownText(const Duration(hours: 3, minutes: 12, seconds: 5)),
        '3:12:05',
      );
      expect(countdownText(const Duration(days: 2, hours: 4)), '2 d 04:00:00');
      expect(
        countdownText(
          const Duration(days: 1, hours: 13, minutes: 2, seconds: 9),
        ),
        '1 d 13:02:09',
      );
      expect(countdownText(const Duration(seconds: -3)), '0:00');
      expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 101].map(ordinal), [
        '1st',
        '2nd',
        '3rd',
        '4th',
        '11th',
        '12th',
        '13th',
        '21st',
        '22nd',
        '101st',
      ]);
      expect(bonusQuizIdOf({'bonusQuizId': 'q'}), 'q');
      expect(bonusQuizIdOf({'bonusQuizId': ''}), isNull);
      expect(bonusQuizIdOf(null), isNull);
    });

    test('a quiz waits for this person while there is something to do', () {
      BonusQuiz q(Map<String, dynamic> j) => BonusQuiz.fromJson(j);
      expect(q(_quizJson()).waiting, isTrue);
      expect(q(_quizJson(status: 'upcoming')).waiting, isFalse);
      expect(q(_quizJson(status: 'finished')).waiting, isFalse);
      expect(
        q(_quizJson(status: 'finished', reward: 'earned')).waiting,
        isTrue,
      );
      final passed = {
        'attempts': 1,
        'attemptsLeft': 2,
        'bestRight': 3,
        'bestDurationMs': 1,
        'passed': true,
        'score': 1,
      };
      expect(q(_quizJson(me: passed, reward: 'claimed')).waiting, isFalse);
      final out = {...passed, 'passed': false, 'attemptsLeft': 0};
      expect(q(_quizJson(me: out)).waiting, isFalse);
      final running = {
        ...out,
        'open': {
          'attemptId': 'a',
          'number': 3,
          'deadline': _iso(DateTime.now()),
        },
      };
      expect(q(_quizJson(me: running)).waiting, isTrue);
      final parsed = q(_quizJson());
      expect(parsed.prizes, [100000, 50000, 25000]);
      expect(parsed.scoring.penaltyRetry, 100);
      expect(parsed.passMark, 2);
      expect(parsed.reward.onOffer, isTrue);
    });

    test('the bonus tag counts only listed lessons', () {
      const bonuses = AcademyBonuses(
        earned: {'gone': (amount: 5000, claimed: false)},
      );
      expect(academyBonusWaiting(bonuses, ['l1'], listed: ['l1']), isFalse);
      expect(academyBonusWaiting(bonuses, ['gone']), isTrue);
      const offered = AcademyBonuses(offer: 10000);
      // A lesson without a quiz has no bonus to earn.
      expect(academyBonusWaiting(offered, const [], listed: ['l2']), isFalse);
    });
  });

  group('catalog', () {
    ProviderContainer container(_FakeLearn learn, _MemoryCache cache) {
      final c = ProviderContainer(
        overrides: [
          learnRepositoryProvider.overrideWithValue(learn),
          responseCacheProvider.overrideWithValue(cache),
          authControllerProvider.overrideWith(_SignedIn.new),
        ],
      );
      addTearDown(c.dispose);
      return c;
    }

    final server = {
      'version': 'v2',
      'modules': [
        {
          'id': 'm',
          'title': 'Server module',
          'blurb': '',
          'lessons': [
            {
              'id': 'x1',
              'title': 'Server lesson',
              'blurb': '',
              'icon': 'school',
              'tint': '#22C55E',
              'cards': [
                {'kind': 'note', 'heading': 'H', 'body': 'B'},
              ],
              'quizSize': 1,
            },
          ],
        },
      ],
    };

    test(
      'shows what was kept, then the server\'s list, and keeps it',
      () async {
        final learn = _FakeLearn()..catalogJson = server;
        final cache = _MemoryCache();
        final c = container(learn, cache);
        c.listen(academyCatalogProvider, (_, _) {});
        await c.read(authControllerProvider.future);
        final first = await c.read(academyCatalogProvider.future);
        expect(first.lessons.length, 17, reason: 'bundled at first');
        for (var i = 0; i < 5; i++) {
          await Future<void>.delayed(Duration.zero);
        }
        final now = c.read(academyCatalogProvider).value!;
        expect(now.lessons.single.id, 'x1');
        expect(now.stale, isFalse);
        expect(cache.values['academy.catalog'], isNotNull);
        expect(c.read(lessonProgressSummaryProvider).$2, 1);
      },
    );

    test('offline: the kept list stays', () async {
      final learn = _FakeLearn(); // catalog() fails
      final cache = _MemoryCache()..values['academy.catalog'] = server;
      final c = container(learn, cache);
      c.listen(academyCatalogProvider, (_, _) {});
      await c.read(authControllerProvider.future);
      final first = await c.read(academyCatalogProvider.future);
      expect(first.lessons.single.id, 'x1');
      for (var i = 0; i < 5; i++) {
        await Future<void>.delayed(Duration.zero);
      }
      expect(c.read(academyCatalogProvider).value!.lessons.single.id, 'x1');
    });
  });

  testWidgets('a live quiz: start, hand in with one skipped, pass, claim', (
    tester,
  ) async {
    final learn = _FakeLearn();
    final notes = await _pump(tester, learn);
    expect(find.text('LIVE'), findsWidgets);
    expect(find.text('₹1,00,000'), findsOneWidget);
    expect(find.text('₹50,000'), findsOneWidget);
    expect(find.text('₹25,000'), findsOneWidget);
    expect(
      find.text('100 points for each right answer in your best try.'),
      findsOneWidget,
    );
    expect(
      find.text('25 off for each wrong or skipped answer, in every try.'),
      findsOneWidget,
    );
    expect(find.text('100 off for each try after your first.'), findsOneWidget);
    expect(find.textContaining('Closes in'), findsOneWidget);

    await _tap(tester, find.text('Start the quiz'));
    expect(find.text('Start the quiz?'), findsOneWidget);
    await _tap(tester, _inDialog('Start'));
    expect(find.text('QUESTION 1 OF 3'), findsOneWidget);
    expect(find.text('Try 1 of 3'), findsOneWidget);
    expect(find.text('0 of 3 answered'), findsOneWidget);

    await _tap(tester, find.text('B1'));
    await _tap(tester, find.text('A2'));
    expect(find.text('2 of 3 answered'), findsOneWidget);
    await _tap(tester, find.widgetWithText(FilledButton, 'Hand in'));
    expect(
      find.text('One question has no answer: it counts as wrong.'),
      findsOneWidget,
    );
    await _tap(tester, _inDialog('Hand in'));
    expect(learn.submitted.single, [1, 0, -1]);

    // Back on the quiz's page: how it went, and the reward to claim.
    expect(find.text('2 of 3 right: you passed!'), findsOneWidget);
    expect(find.text('You’ve earned ₹10,000'), findsOneWidget);
    await _tap(tester, find.text('Claim ₹10,000'));
    expect(learn.claims.single, (ticket: null, noAd: false));
    expect(notes.titles, contains('Bonus added: ₹10,000'));
    expect(find.text('₹10,000 added to your cash balance.'), findsOneWidget);
    expect(find.text('Claim ₹10,000'), findsNothing);
    expect(find.text('Try again for a better score'), findsOneWidget);
    await _done(tester);
  });

  testWidgets('time up: the try hands itself in', (tester) async {
    final learn = _FakeLearn()..tryTime = const Duration(seconds: -1);
    await _pump(tester, learn);
    await _tap(tester, find.text('Start the quiz'));
    await _tap(tester, _inDialog('Start'));
    await _settle(tester);
    expect(learn.submitted.single, [-1, -1, -1]);
    expect(find.text('0 of 3 right'), findsNWidgets(2));
    expect(
      find.text('You need 2 to pass. You have 2 tries left.'),
      findsOneWidget,
    );
    expect(find.text('Try again (2 tries left)'), findsOneWidget);
    await _done(tester);
  });

  testWidgets('leaving a try asks first, and going back keeps the answers', (
    tester,
  ) async {
    final learn = _FakeLearn();
    await _pump(tester, learn);
    await _tap(tester, find.text('Start the quiz'));
    await _tap(tester, _inDialog('Start'));
    await _tap(tester, find.text('B1'));

    await tester.pageBack();
    await _settle(tester);
    expect(find.text('Leave this try?'), findsOneWidget);
    await _tap(tester, _inDialog('Stay'));
    expect(find.text('QUESTION 1 OF 3'), findsOneWidget);

    await tester.pageBack();
    await _settle(tester);
    await _tap(tester, _inDialog('Leave'));
    expect(find.text('QUESTION 1 OF 3'), findsNothing);
    expect(learn.submitted, isEmpty);

    // The try is still running: no new one, and B1 is still chosen.
    await _tap(tester, find.text('Go back to your try'));
    expect(find.text('Start the quiz?'), findsNothing);
    expect(learn.starts, 1);
    expect(find.text('1 of 3 answered'), findsOneWidget);
    await _done(tester);
  });

  testWidgets('a try that ran out while the page was open: no new try', (
    tester,
  ) async {
    final learn = _FakeLearn()
      ..quizData = _quizJson(
        me: {
          'attempts': 1,
          'attemptsLeft': 2,
          'bestRight': 0,
          'bestDurationMs': 0,
          'passed': false,
          'score': 0,
          'open': {
            'attemptId': 'a1',
            'number': 1,
            'deadline': _iso(
              DateTime.now().subtract(const Duration(seconds: 5)),
            ),
          },
        },
      );
    await _pump(tester, learn);
    await _tap(tester, find.text('Go back to your try'));
    expect(learn.starts, 0);
    expect(
      find.text('Your try’s time ran out, so it counts as all wrong.'),
      findsOneWidget,
    );
    expect(find.text('QUESTION 1 OF 3'), findsNothing);
    await _done(tester);
  });

  testWidgets('coming up: no start yet', (tester) async {
    final learn = _FakeLearn()
      ..quizData = _quizJson(
        status: 'upcoming',
        startsIn: const Duration(hours: 2),
        endsIn: const Duration(hours: 5),
      );
    await _pump(tester, learn);
    expect(find.text('COMING UP'), findsOneWidget);
    // To the second: 1:59:5x
    expect(find.textContaining(RegExp(r'Opens in 1:59:\d\d')), findsWidgets);
    expect(find.text('Start the quiz'), findsNothing);
    expect(
      find.text('The leaders show here once the quiz opens.'),
      findsOneWidget,
    );
    await _done(tester);
  });

  testWidgets('finished: the places, the prize and the answers', (
    tester,
  ) async {
    final learn = _FakeLearn()
      ..quizData = _quizJson(
        status: 'finished',
        startsIn: const Duration(days: -2),
        endsIn: const Duration(days: -1),
        reward: 'claimed',
        me: {
          'attempts': 2,
          'attemptsLeft': 1,
          'bestRight': 3,
          'bestDurationMs': 95000,
          'passed': true,
          'score': 412,
          'rank': 2,
          'prize': 50000,
        },
      )
      ..passers = 3
      ..leaders = [
        {
          'rank': 1,
          'name': 'Asha',
          'score': 467,
          'bestRight': 3,
          'bestDurationMs': 60000,
          'attempts': 1,
          'prize': 100000,
          'me': false,
        },
        {
          'rank': 2,
          'name': 'Someone',
          'score': 412,
          'bestRight': 3,
          'bestDurationMs': 95000,
          'attempts': 2,
          'prize': 50000,
          'me': true,
        },
        {
          'rank': 3,
          'name': null,
          'score': 333,
          'bestRight': 2,
          'bestDurationMs': 120000,
          'attempts': 1,
          'prize': 25000,
          'me': false,
        },
      ]
      ..review = [
        {
          'question': 'Q1?',
          'options': ['A1', 'B1'],
          'answer': 1,
          'why': 'Because B.',
          'chosen': 1,
        },
        {
          'question': 'Q2?',
          'options': ['A2', 'B2'],
          'answer': 0,
          'why': '',
          'chosen': 1,
        },
      ];
    await _pump(tester, learn);
    expect(find.text('FINAL'), findsOneWidget);
    expect(
      find.text('You won ₹50,000 for 2nd place. It’s in your cash balance.'),
      findsOneWidget,
    );
    expect(find.text('Asha'), findsOneWidget);
    expect(find.text('You'), findsOneWidget);
    expect(find.text('A trader'), findsOneWidget);
    expect(find.text('3 passed.'), findsOneWidget);
    expect(find.text('Your best try: 1 of 2 right.'), findsOneWidget);
    expect(find.text('QUESTION 1 OF 2 · RIGHT'), findsOneWidget);
    expect(find.text('QUESTION 2 OF 2 · WRONG'), findsOneWidget);
    expect(find.text('Because B.'), findsOneWidget);
    // Nothing to do: no button.
    expect(find.byType(FilledButton), findsNothing);
    await _done(tester);
  });

  testWidgets('the Academy lists the server\'s lessons and the quiz', (
    tester,
  ) async {
    final learn = _FakeLearn()
      ..catalogJson = {
        'version': 'v3',
        'modules': [
          {
            'id': 'm',
            'title': 'Admin module',
            'blurb': 'Written in the console.',
            'lessons': [
              {
                'id': 's1',
                'title': 'Admin lesson',
                'blurb': 'A lesson from the server.',
                'icon': 'school',
                'tint': '#22C55E',
                'cards': [
                  {'kind': 'note', 'heading': 'H', 'body': 'B'},
                  {'kind': 'note', 'heading': 'H2', 'body': 'B2'},
                ],
                'quizSize': 0,
              },
            ],
          },
        ],
      };
    await _pump(
      tester,
      learn,
      home: const AcademyScreen(),
      extra: [
        authControllerProvider.overrideWith(_SignedIn.new),
        responseCacheProvider.overrideWithValue(_MemoryCache()),
        lessonProgressProvider.overrideWith(_NoProgress.new),
      ],
    );
    await _settle(tester);
    expect(find.text('Admin module'), findsOneWidget);
    expect(find.text('Admin lesson'), findsOneWidget);
    expect(find.text('2 cards'), findsOneWidget);
    expect(find.text('1 of 1 lessons complete'), findsOneWidget);
    expect(find.text('Bonus quizzes'), findsOneWidget);
    expect(find.text('Weekend markets quiz'), findsOneWidget);
    expect(find.text('Pass: ₹10,000'), findsOneWidget);
    expect(find.text('Top 3: up to ₹1,00,000'), findsOneWidget);
    await _tap(tester, find.text('Weekend markets quiz'));
    expect(find.text('Start the quiz'), findsOneWidget);
    await _done(tester);
  });
}
