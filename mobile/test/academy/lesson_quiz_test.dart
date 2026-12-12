import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/features/academy/learn_models.dart';
import 'package:stockvirtue/features/academy/learn_repository.dart';
import 'package:stockvirtue/features/academy/lesson_definitions.dart';
import 'package:stockvirtue/features/academy/lesson_progress.dart';
import 'package:stockvirtue/features/academy/screens/lesson_quiz_screen.dart';
import 'package:stockvirtue/features/academy/screens/lesson_screen.dart';
import 'package:stockvirtue/features/notifications/notifications_provider.dart';

const _lesson = Lesson(
  id: 'candles',
  title: 'Candlestick basics',
  blurb: 'Test lesson',
  icon: Icons.candlestick_chart,
  tint: Color(0xFF22C55E),
  cards: [
    LessonNote(heading: 'Read me', body: 'A note.'),
    LessonQuiz(
      question: 'Local question one?',
      options: ['L-wrong', 'L-right'],
      correctIndex: 1,
      explanation: 'Local why one.',
    ),
    LessonNote(heading: 'And me', body: 'Another note.'),
    LessonQuiz(
      question: 'Local question two?',
      options: ['L2-right', 'L2-wrong'],
      correctIndex: 0,
      explanation: 'Local why two.',
    ),
  ],
);

/// The server's quiz: 2 questions, right answers [1, 0].
class _FakeLearn extends LearnRepository {
  _FakeLearn({
    this.serverQuiz = true,
    this.bonusState = 'available',
    this.needsAd = false,
    this.noAdFallback = true,
    this.retryWithAd = false,
  }) : super(Dio());

  final bool serverQuiz;
  String bonusState;
  final bool needsAd;
  final bool noAdFallback;
  final bool retryWithAd;
  final submitted = <List<int>>[];
  final claims = <({String? ticket, bool noAd})>[];
  int tickets = 0;

  LessonBonus get _bonus => LessonBonus.fromJson({
    'amount': 10000,
    'state': bonusState,
    'needsAd': needsAd,
    'verify': 'app',
    'noAdFallback': noAdFallback,
    'retryWithAd': retryWithAd,
  });

  @override
  Future<ServerQuiz?> quiz(String lessonId) async {
    if (!serverQuiz) return null;
    return ServerQuiz(
      questions: const [
        QuizQuestion(question: 'Server Q1?', options: ['A1', 'B1']),
        QuizQuestion(question: 'Server Q2?', options: ['A2', 'B2']),
      ],
      bonus: _bonus,
    );
  }

  @override
  Future<QuizResult> submitQuiz(String lessonId, List<int> answers) async {
    submitted.add(answers);
    final right = [answers[0] == 1, answers[1] == 0];
    final passed = !right.contains(false);
    if (passed && bonusState == 'available') bonusState = 'earned';
    return QuizResult(
      passed: passed,
      score: right.where((r) => r).length,
      total: 2,
      marks: [
        for (var i = 0; i < 2; i++)
          passed
              ? QuestionMark(
                  correct: true,
                  answer: [1, 0][i],
                  why: 'Server why ${i + 1}.',
                )
              : QuestionMark(correct: right[i]),
      ],
      completedLessons: passed ? {'candles'} : {},
      bonus: _bonus,
    );
  }

  @override
  Future<String> bonusTicket(String lessonId) async {
    tickets++;
    return 'ab' * 16;
  }

  @override
  Future<BonusClaim> claimBonus(
    String lessonId, {
    String? ticket,
    bool noAd = false,
  }) async {
    claims.add((ticket: ticket, noAd: noAd));
    bonusState = 'claimed';
    return const BonusClaim(claimed: true, amount: 10000);
  }
}

class _FakeProgress extends LessonProgressNotifier {
  final applied = <Set<String>>[];
  final marked = <(String, int?, int?)>[];

  @override
  Future<Set<String>> build() async => <String>{};

  @override
  Future<void> applyServer(Set<String> serverSet) async {
    applied.add(serverSet);
    state = AsyncData({...?state.value, ...serverSet});
  }

  @override
  Future<void> markCompleted(String lessonId, {int? score, int? total}) async {
    marked.add((lessonId, score, total));
    state = AsyncData({...?state.value, lessonId});
  }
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

Future<({_FakeProgress progress, _FakeNotifications notes})> _pump(
  WidgetTester tester,
  _FakeLearn learn, {
  Widget? home,
}) async {
  final progress = _FakeProgress();
  final notes = _FakeNotifications();
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        learnRepositoryProvider.overrideWithValue(learn),
        lessonProgressProvider.overrideWith(() => progress),
        notificationsProvider.overrideWith(() => notes),
      ],
      child: MaterialApp(
        theme: buildDarkTheme(),
        home: home ?? const LessonQuizScreen(lesson: _lesson),
      ),
    ),
  );
  await tester.pumpAndSettle();
  return (progress: progress, notes: notes);
}

Future<void> _tapText(WidgetTester tester, String text) async {
  await tester.ensureVisible(find.text(text));
  await tester.tap(find.text(text));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('fail, retry, pass, then claim the bonus (no ad needed)', (
    tester,
  ) async {
    final learn = _FakeLearn();
    final t = await _pump(tester, learn);
    expect(find.text('Pass to earn a ₹10,000 bonus'), findsOneWidget);
    expect(find.text('Answer every question'), findsOneWidget);

    // Q1 wrong, Q2 right.
    await _tapText(tester, 'A1');
    await _tapText(tester, 'A2');
    await _tapText(tester, 'Check answers');
    expect(learn.submitted.single, [0, 0]);
    expect(find.text('1 of 2 right'), findsOneWidget);
    expect(find.text('Not this one. Have another look.'), findsOneWidget);
    // The right answer stays hidden until the pass.
    expect(find.textContaining('Server why'), findsNothing);

    await _tapText(tester, 'Try again');
    // The right answer is kept; the wrong one is cleared.
    expect(find.text('Answer every question'), findsOneWidget);
    await _tapText(tester, 'B1');
    await _tapText(tester, 'Check answers');
    expect(learn.submitted.last, [1, 0]);
    expect(find.text('All right! Lesson complete.'), findsOneWidget);
    expect(find.text('Server why 1.'), findsOneWidget);
    expect(t.progress.applied.single, {'candles'});
    expect(t.notes.titles, ['Lesson done — Candlestick basics']);
    expect(find.text('₹10,000 bonus earned'), findsOneWidget);

    await _tapText(tester, 'Claim ₹10,000');
    expect(learn.claims.single, (ticket: null, noAd: false));
    expect(find.text('₹10,000 bonus claimed'), findsOneWidget);
    expect(find.text('Back to Academy'), findsOneWidget);
    expect(t.notes.titles.last, 'Bonus added: ₹10,000');
  });

  testWidgets('on a phone, the result scrolls into view, and Try again goes '
      'back to the first wrong answer', (tester) async {
    tester.view.physicalSize = const Size(1080, 1920);
    tester.view.devicePixelRatio = 3;
    addTearDown(tester.view.reset);
    await _pump(tester, _FakeLearn());
    await _tapText(tester, 'A1');
    await _tapText(tester, 'A2');
    await _tapText(tester, 'Check answers');
    expect(find.text('1 of 2 right').hitTestable(), findsOneWidget);

    await _tapText(tester, 'Try again');
    expect(find.text('Server Q1?').hitTestable(), findsOneWidget);
  });

  testWidgets('with ads on but no ad to show: the retry is not held back, '
      'and the bonus is paid without one', (tester) async {
    final learn = _FakeLearn(needsAd: true, retryWithAd: true);
    await _pump(tester, learn);
    await _tapText(tester, 'A1');
    await _tapText(tester, 'A2');
    await _tapText(tester, 'Check answers');
    await _tapText(tester, 'Watch an ad to try again');
    // Ads aren't ready in a test: no ad, so the retry goes ahead.
    expect(find.text('Answer every question'), findsOneWidget);
    await _tapText(tester, 'B1');
    await _tapText(tester, 'Check answers');

    await _tapText(tester, 'Watch an ad to claim ₹10,000');
    expect(learn.tickets, 1);
    expect(learn.claims.single, (ticket: null, noAd: true));
    expect(find.text('₹10,000 bonus claimed'), findsOneWidget);
  });

  testWidgets('no ad and no fallback: nothing is paid, and it says why', (
    tester,
  ) async {
    final learn = _FakeLearn(needsAd: true, noAdFallback: false);
    await _pump(tester, learn);
    await _tapText(tester, 'B1');
    await _tapText(tester, 'A2');
    await _tapText(tester, 'Check answers');
    await _tapText(tester, 'Watch an ad to claim ₹10,000');
    expect(learn.claims, isEmpty);
    expect(
      find.text('No ad is available right now. Try again in a little while.'),
      findsOneWidget,
    );
    expect(find.text('₹10,000 bonus earned'), findsOneWidget);
  });

  testWidgets('a bonus earned earlier opens straight to the claim', (
    tester,
  ) async {
    final learn = _FakeLearn(bonusState: 'earned');
    await _pump(tester, learn);
    expect(find.text('You passed this quiz.'), findsOneWidget);
    expect(find.text('Server Q1?'), findsNothing);
    await _tapText(tester, 'Claim ₹10,000');
    expect(learn.claims, hasLength(1));
    expect(find.text('₹10,000 bonus claimed'), findsOneWidget);
  });

  testWidgets('a claimed bonus: the quiz can be retaken, with no claim', (
    tester,
  ) async {
    final learn = _FakeLearn(bonusState: 'claimed');
    await _pump(tester, learn);
    expect(find.text('₹10,000 bonus claimed'), findsOneWidget);
    await _tapText(tester, 'B1');
    await _tapText(tester, 'A2');
    await _tapText(tester, 'Check answers');
    expect(find.text('All right! Lesson complete.'), findsOneWidget);
    expect(find.textContaining('Claim'), findsNothing);
    expect(learn.claims, isEmpty);
  });

  testWidgets('a server without quizzes: the lesson’s own questions, graded '
      'here, completed the old way', (tester) async {
    final learn = _FakeLearn(serverQuiz: false);
    final t = await _pump(tester, learn);
    expect(find.text('Local question one?'), findsOneWidget);
    expect(find.textContaining('bonus'), findsNothing);
    await _tapText(tester, 'L-wrong');
    await _tapText(tester, 'L2-right');
    await _tapText(tester, 'Check answers');
    expect(find.text('1 of 2 right'), findsOneWidget);
    await _tapText(tester, 'Try again');
    await _tapText(tester, 'L-right');
    await _tapText(tester, 'Check answers');
    expect(find.text('All right! Lesson complete.'), findsOneWidget);
    expect(find.text('Local why one.'), findsOneWidget);
    expect(t.progress.marked.single, ('candles', 2, 2));
    expect(learn.submitted, isEmpty);
  });

  testWidgets('the lesson reader skips the quiz cards and ends with the quiz', (
    tester,
  ) async {
    final learn = _FakeLearn();
    await _pump(tester, learn, home: const LessonScreen(lesson: _lesson));
    expect(find.text('1 / 2'), findsOneWidget);
    expect(find.text('Local question one?'), findsNothing);
    await _tapText(tester, 'Next');
    expect(find.text('2 / 2'), findsOneWidget);
    await _tapText(tester, 'Take the quiz');
    expect(find.text('Quick quiz'), findsOneWidget);
    expect(find.text('Server Q1?'), findsOneWidget);
  });
}
