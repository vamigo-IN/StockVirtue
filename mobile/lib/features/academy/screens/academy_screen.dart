import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/design/tokens.dart';
import '../../../core/money_format.dart';
import '../academy_catalog.dart';
import '../learn_models.dart';
import '../learn_repository.dart';
import '../lesson_definitions.dart';
import '../lesson_progress.dart';
import '../widgets/bonus_quizzes_section.dart';
import 'lesson_quiz_screen.dart';
import 'lesson_screen.dart';
import '../../ads/ad_places.dart';
import '../../ads/widgets/bottom_ad_banner.dart';

/// The Trading Academy: the admin's bonus quizzes, then the lessons, module
/// by module, as the admin console lists them.
class AcademyScreen extends ConsumerStatefulWidget {
  const AcademyScreen({super.key});

  @override
  ConsumerState<AcademyScreen> createState() => _AcademyScreenState();
}

class _AcademyScreenState extends ConsumerState<AcademyScreen> {
  @override
  void initState() {
    super.initState();
    // The lessons and quizzes may have changed in the admin console since
    // they were last loaded: ask again as the Academy opens. (Quizzes not
    // loaded yet, e.g. by Home's tag, load as this screen asks for them.)
    final quizzesLoaded = ref.read(bonusQuizzesProvider.exists);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      if (quizzesLoaded) ref.invalidate(bonusQuizzesProvider);
      ref.read(academyCatalogProvider.notifier).refreshIfStale();
    });
  }

  Future<void> _refresh() async {
    ref.invalidate(academyBonusesProvider);
    ref.invalidate(bonusQuizzesProvider);
    await ref.read(academyCatalogProvider.notifier).refresh();
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final done = ref.watch(lessonProgressProvider).value ?? const {};
    final (completed, total) = ref.watch(lessonProgressSummaryProvider);
    final progress = total == 0 ? 0.0 : completed / total;
    final catalog = ref.watch(academyCatalogProvider).value;
    final modules = catalog?.modules ?? const <LessonModule>[];
    final anyQuiz = modules.any((m) => m.lessons.any((l) => l.hasQuiz));
    // Bonuses for passing each lesson's quiz (none on an older server).
    final bonuses =
        ref.watch(academyBonusesProvider).value ?? const AcademyBonuses();
    return BottomAdBanner(place: AdPlaces.academy, child: Scaffold(
      appBar: AppBar(
        title: const Text(
          'Trading Academy',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
        children: [
          Container(
            padding: const EdgeInsets.fromLTRB(18, 16, 18, 16),
            decoration: BoxDecoration(
              gradient: LinearGradient(
                colors: [
                  scheme.primaryContainer.withValues(alpha: 0.5),
                  scheme.tertiaryContainer.withValues(alpha: 0.4),
                ],
                begin: Alignment.topLeft,
                end: Alignment.bottomRight,
              ),
              borderRadius: BorderRadius.circular(16),
              border: Border.all(
                color: scheme.outlineVariant.withValues(alpha: 0.3),
              ),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Container(
                      width: 38,
                      height: 38,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: scheme.primary.withValues(alpha: 0.18),
                        borderRadius: BorderRadius.circular(11),
                      ),
                      child: Icon(
                        Icons.school,
                        color: scheme.primary,
                        size: 20,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '$completed of $total lessons complete',
                            style: const TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -0.2,
                            ),
                          ),
                          Text(
                            'Short lessons, two minutes each.',
                            style: TextStyle(
                              fontSize: 12,
                              color: scheme.onSurface.withValues(alpha: 0.65),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                ClipRRect(
                  borderRadius: BorderRadius.circular(6),
                  child: LinearProgressIndicator(
                    value: progress,
                    minHeight: 6,
                    backgroundColor:
                        scheme.onSurface.withValues(alpha: 0.08),
                    valueColor:
                        AlwaysStoppedAnimation<Color>(scheme.primary),
                  ),
                ),
              ],
            ),
          ),
          if (bonuses.offer > 0 && anyQuiz) ...[
            const SizedBox(height: 12),
            _BonusNote(amount: bonuses.offer),
          ],
          const SizedBox(height: 22),
          // It arrives after the lessons: the notifier has their boxes
          // painted where it pushes them.
          const SizeChangedLayoutNotifier(child: BonusQuizzesSection()),
          if (catalog == null)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 32),
              child: Center(child: CircularProgressIndicator()),
            )
          else if (modules.isEmpty)
            const _NoLessons(),
          for (final module in modules) ...[
            _ModuleHeader(module: module),
            const SizedBox(height: 10),
            for (final lesson in module.lessons) ...[
              _LessonTile(
                lesson: lesson,
                completed: done.contains(lesson.id),
                bonus: _bonusFor(bonuses, lesson),
              ),
              const SizedBox(height: 10),
            ],
            const SizedBox(height: 12),
          ],
        ],
      ),
      ),
    ));
  }
}

/// A lesson's bonus chip: on offer (pass its quiz to earn), earned (claim
/// it) or claimed; null when there's no bonus (or no quiz to pass).
({int amount, String state})? _bonusFor(AcademyBonuses b, Lesson lesson) {
  final earned = b.earned[lesson.id];
  if (earned != null) {
    return (
      amount: earned.amount,
      state: earned.claimed ? 'claimed' : 'earned',
    );
  }
  return b.offer > 0 && lesson.hasQuiz
      ? (amount: b.offer, state: 'available')
      : null;
}

/// No lessons are published right now.
class _NoLessons extends StatelessWidget {
  const _NoLessons();

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 32, horizontal: 16),
      child: Column(
        children: [
          Icon(
            Icons.menu_book_outlined,
            size: 36,
            color: scheme.onSurface.withValues(alpha: 0.45),
          ),
          const SizedBox(height: 10),
          const Text(
            'New lessons are on their way',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 15, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 4),
          Text(
            'Pull down to check again.',
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: 12.5,
              color: scheme.onSurface.withValues(alpha: 0.6),
            ),
          ),
        ],
      ),
    );
  }
}

String _rupees(int amount) => formatInr(amount.toDouble(), decimals: 0);

/// Under the progress card: what passing a lesson's quiz earns.
class _BonusNote extends StatelessWidget {
  const _BonusNote({required this.amount});
  final int amount;

  @override
  Widget build(BuildContext context) {
    final gold = context.market.gold;
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
      decoration: BoxDecoration(
        color: gold.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(AppRadius.sm),
        border: Border.all(color: gold.withValues(alpha: 0.35)),
      ),
      child: Row(
        children: [
          Icon(Icons.workspace_premium_rounded, color: gold, size: 20),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              'Pass a lesson’s quick quiz to earn a ${_rupees(amount)} bonus '
              'in your cash balance, once per lesson.',
              style: const TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w600,
                height: 1.35,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _BonusChip extends StatelessWidget {
  const _BonusChip({required this.amount, required this.state});
  final int amount;
  final String state;

  @override
  Widget build(BuildContext context) {
    final market = context.market;
    final (String label, Color color, IconData icon) = switch (state) {
      'earned' => (
          'Claim ${_rupees(amount)}',
          market.gold,
          Icons.redeem_rounded,
        ),
      'claimed' => (
          '${_rupees(amount)} claimed',
          market.up,
          Icons.check_circle_rounded,
        ),
      _ => (
          'Earn ${_rupees(amount)}',
          market.gold,
          Icons.workspace_premium_rounded,
        ),
    };
    final filled = state == 'earned';
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withValues(alpha: filled ? 0.22 : 0.1),
        borderRadius: BorderRadius.circular(AppRadius.pill),
        border: Border.all(
          color: color.withValues(alpha: filled ? 0.7 : 0.35),
        ),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 12, color: color),
          const SizedBox(width: 4),
          Text(
            label,
            style: TextStyle(
              fontSize: 10.5,
              fontWeight: FontWeight.w800,
              color: color,
            ),
          ),
        ],
      ),
    );
  }
}

class _ModuleHeader extends StatelessWidget {
  const _ModuleHeader({required this.module});
  final LessonModule module;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            module.title,
            style: const TextStyle(
              fontSize: 15,
              fontWeight: FontWeight.w800,
              letterSpacing: -0.2,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            module.blurb,
            style: TextStyle(
              fontSize: 11.5,
              color: scheme.onSurface.withValues(alpha: 0.55),
            ),
          ),
        ],
      ),
    );
  }
}

class _LessonTile extends StatelessWidget {
  const _LessonTile({
    required this.lesson,
    required this.completed,
    this.bonus,
  });
  final Lesson lesson;
  final bool completed;
  final ({int amount, String state})? bonus;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final chip = bonus;
    // An earned bonus waiting to be claimed opens the claim, not the lesson.
    final claim = chip?.state == 'earned';
    final readable = lesson.readableCount;
    return InkWell(
      borderRadius: BorderRadius.circular(14),
      onTap: () => Navigator.of(context).push(
        MaterialPageRoute(
          builder: (_) => claim
              ? LessonQuizScreen(lesson: lesson)
              : LessonScreen(lesson: lesson),
        ),
      ),
      child: Ink(
        padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
        decoration: BoxDecoration(
          color: completed
              ? lesson.tint.withValues(alpha: 0.08)
              : scheme.surfaceContainerHighest.withValues(alpha: 0.4),
          borderRadius: BorderRadius.circular(14),
          border: Border.all(
            color: completed
                ? lesson.tint.withValues(alpha: 0.35)
                : scheme.outlineVariant.withValues(alpha: 0.3),
          ),
        ),
        child: Row(
          children: [
            Container(
              width: 38,
              height: 38,
              alignment: Alignment.center,
              decoration: BoxDecoration(
                color: lesson.tint.withValues(alpha: 0.18),
                borderRadius: BorderRadius.circular(11),
              ),
              child: Icon(lesson.icon, color: lesson.tint, size: 18),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Flexible(
                        child: Text(
                          lesson.title,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontWeight: FontWeight.w800,
                            fontSize: 14,
                          ),
                        ),
                      ),
                      if (completed) ...[
                        const SizedBox(width: 6),
                        Icon(
                          Icons.check_circle,
                          color: lesson.tint,
                          size: 14,
                        ),
                      ],
                    ],
                  ),
                  const SizedBox(height: 2),
                  Text(
                    lesson.blurb,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: 11.5,
                      color: scheme.onSurface.withValues(alpha: 0.6),
                    ),
                  ),
                  if (chip != null) ...[
                    const SizedBox(height: 6),
                    _BonusChip(amount: chip.amount, state: chip.state),
                  ],
                ],
              ),
            ),
            const SizedBox(width: 6),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
              decoration: BoxDecoration(
                color: scheme.surface.withValues(alpha: 0.55),
                borderRadius: BorderRadius.circular(5),
              ),
              child: Text(
                '$readable cards',
                style: TextStyle(
                  fontSize: 10,
                  color: scheme.onSurface.withValues(alpha: 0.6),
                  fontWeight: FontWeight.w700,
                  letterSpacing: 0.3,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
