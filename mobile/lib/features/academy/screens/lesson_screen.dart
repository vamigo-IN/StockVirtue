import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/design/tokens.dart';
import '../../notifications/notifications_provider.dart';
import '../lesson_definitions.dart';
import '../lesson_progress.dart';
import '../widgets/lesson_chart.dart';
import 'lesson_quiz_screen.dart';

/// Paged lesson reader. Each lesson is a stack of LessonCards; the user
/// swipes (or taps "Next") through its Note, Example and Chart cards, then takes
/// the lesson's quick quiz on its own screen, where the server grades it and
/// a pass earns the lesson's bonus. A lesson without a quiz is recorded as
/// done on the way out, so its notification fires only the first time.
class LessonScreen extends ConsumerStatefulWidget {
  const LessonScreen({super.key, required this.lesson});
  final Lesson lesson;

  @override
  ConsumerState<LessonScreen> createState() => _LessonScreenState();
}

class _LessonScreenState extends ConsumerState<LessonScreen> {
  final _pageController = PageController();
  int _index = 0;

  /// The pages read here: the quiz cards are asked on the quiz screen, so
  /// they aren't shown (with their answers) first.
  late final List<LessonCard> _cards = [
    for (final c in widget.lesson.cards)
      if (c is! LessonQuiz) c,
  ];

  /// A lesson from the server carries no quiz cards, only their count.
  late final bool _hasQuiz = widget.lesson.hasQuiz;

  @override
  void dispose() {
    _pageController.dispose();
    super.dispose();
  }

  Lesson get lesson => widget.lesson;

  bool get _isLast => _index >= _cards.length - 1;

  Future<void> _next() async {
    if (_isLast) {
      if (_hasQuiz) {
        // The quiz replaces the reader: back from it goes to the Academy.
        await Navigator.of(context).pushReplacement(
          MaterialPageRoute(builder: (_) => LessonQuizScreen(lesson: lesson)),
        );
      } else {
        await _complete();
      }
      return;
    }
    _pageController.nextPage(
      duration: const Duration(milliseconds: 280),
      curve: Curves.easeOut,
    );
  }

  Future<void> _complete() async {
    final already =
        (ref.read(lessonProgressProvider).value ?? const {})
            .contains(lesson.id);
    // Always sync (keeps server progress current); the notifier de-dupes
    // the local completed set.
    await ref.read(lessonProgressProvider.notifier).markCompleted(lesson.id);
    if (!already) {
      // Surface completion through the in-app notification log so the user
      // feels rewarded; server-side achievements hook off the same completion.
      ref.read(notificationsProvider.notifier).push(
            kind: AppNotificationKind.info,
            title: 'Lesson done — ${lesson.title}',
            body: 'Tap Academy in your profile to pick the next one.',
          );
    }
    if (!mounted) return;
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final progress = _cards.isEmpty ? 0.0 : (_index + 1) / _cards.length;
    return Scaffold(
      appBar: AppBar(
        title: Text(
          lesson.title,
          style: const TextStyle(fontWeight: FontWeight.w700),
        ),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(2),
          child: LinearProgressIndicator(
            value: progress,
            minHeight: 2,
            backgroundColor: scheme.onSurface.withValues(alpha: 0.08),
            valueColor: AlwaysStoppedAnimation<Color>(lesson.tint),
          ),
        ),
      ),
      body: SafeArea(
        child: Column(
          children: [
            Expanded(
              child: PageView.builder(
                controller: _pageController,
                onPageChanged: (i) => setState(() => _index = i),
                itemCount: _cards.length,
                itemBuilder: (_, i) {
                  final card = _cards[i];
                  // Scrolls when the text runs long (admin-written cards
                  // can be up to 1,500 characters, or large text is on).
                  return SingleChildScrollView(
                    padding: const EdgeInsets.fromLTRB(20, 16, 20, 16),
                    child: switch (card) {
                      LessonNote() => _NoteCard(card: card),
                      LessonExample() => _ExampleCard(card: card),
                      LessonChart() => _ChartCard(card: card),
                      // Asked on the quiz screen, never here.
                      LessonQuiz() => const SizedBox.shrink(),
                    },
                  );
                },
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 8, 20, 16),
              child: Row(
                children: [
                  Text(
                    '${_index + 1} / ${_cards.length}',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w700,
                      color: scheme.onSurface.withValues(alpha: 0.55),
                    ),
                  ),
                  const Spacer(),
                  FilledButton(
                    onPressed: _next,
                    style: FilledButton.styleFrom(
                      backgroundColor: lesson.tint,
                      foregroundColor: Colors.black,
                      minimumSize: const Size(140, 48),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                    child: Text(
                      !_isLast
                          ? 'Next'
                          : _hasQuiz
                              ? 'Take the quiz'
                              : 'Finish',
                      style: const TextStyle(
                        fontWeight: FontWeight.w800,
                        fontSize: 14,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _NoteCard extends StatelessWidget {
  const _NoteCard({required this.card});
  final LessonNote card;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SizedBox(height: 8),
        Text(
          card.heading,
          style: const TextStyle(
            fontSize: 22,
            fontWeight: FontWeight.w800,
            letterSpacing: -0.3,
            height: 1.2,
          ),
        ),
        const SizedBox(height: 14),
        Text(
          card.body,
          style: TextStyle(
            fontSize: 15,
            height: 1.55,
            color: scheme.onSurface.withValues(alpha: 0.85),
          ),
        ),
      ],
    );
  }
}

class _ExampleCard extends StatelessWidget {
  const _ExampleCard({required this.card});
  final LessonExample card;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 64,
          height: 64,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            gradient: LinearGradient(
              colors: [
                card.tint.withValues(alpha: 0.3),
                card.tint.withValues(alpha: 0.08),
              ],
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
            ),
            borderRadius: BorderRadius.circular(18),
            border: Border.all(
              color: card.tint.withValues(alpha: 0.35),
              width: 1.2,
            ),
          ),
          child: Icon(card.icon, color: card.tint, size: 28),
        ),
        const SizedBox(height: 18),
        Text(
          card.heading,
          style: const TextStyle(
            fontSize: 20,
            fontWeight: FontWeight.w800,
            letterSpacing: -0.2,
          ),
        ),
        const SizedBox(height: 12),
        Text(
          card.body,
          style: TextStyle(
            fontSize: 14.5,
            height: 1.5,
            color: scheme.onSurface.withValues(alpha: 0.85),
          ),
        ),
      ],
    );
  }
}

/// A chart card: its heading, the chart (drawn from the lesson's data, as on
/// the website), a line saying the prices are made up, then its text.
class _ChartCard extends StatelessWidget {
  const _ChartCard({required this.card});
  final LessonChart card;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SizedBox(height: 8),
        if (card.heading.isNotEmpty) ...[
          Text(
            card.heading,
            style: const TextStyle(
              fontSize: 20,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.2,
              height: 1.2,
            ),
          ),
          const SizedBox(height: 14),
        ],
        Container(
          width: double.infinity,
          padding: const EdgeInsets.fromLTRB(10, 10, 6, 8),
          decoration: BoxDecoration(
            color: scheme.surface,
            borderRadius: BorderRadius.circular(AppRadius.md),
            border: Border.all(color: context.market.cardBorder),
          ),
          child: LessonChartView(scene: card.scene),
        ),
        const SizedBox(height: 8),
        Text(
          'Illustrative chart: made-up prices that show the idea, not any real share.',
          style: TextStyle(
            fontSize: 12,
            height: 1.4,
            color: scheme.onSurfaceVariant,
          ),
        ),
        const SizedBox(height: 14),
        Text(
          card.body,
          style: TextStyle(
            fontSize: 15,
            height: 1.55,
            color: scheme.onSurface.withValues(alpha: 0.85),
          ),
        ),
      ],
    );
  }
}
