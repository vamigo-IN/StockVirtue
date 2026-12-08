import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../core/design/tokens.dart';
import 'academy_catalog.dart';
import 'learn_models.dart';
import 'learn_repository.dart';

/// Whether [bonuses] hold something for this person: a bonus earned and not
/// yet claimed on a lesson the Academy lists ([listed], all of
/// [lessonIds] when not given: one taken down can't be claimed from the
/// list), or, while bonuses are on offer, one of [lessonIds] (the lessons
/// with a quiz) they haven't earned theirs on yet. The Academy's lesson
/// list shows "Claim" or "Earn" chips for the same lessons.
bool academyBonusWaiting(
  AcademyBonuses bonuses,
  Iterable<String> lessonIds, {
  Iterable<String>? listed,
}) {
  final shown = (listed ?? lessonIds).toSet();
  return bonuses.earned.entries.any(
        (e) => !e.value.claimed && shown.contains(e.key),
      ) ||
      (bonuses.offer > 0 &&
          lessonIds.any((id) => !bonuses.earned.containsKey(id)));
}

/// [academyBonusWaiting] for the Academy's lessons, or a bonus quiz with a
/// reward to claim, a try to finish, or a reward or prize still to play
/// for. False while loading, on a server without bonuses, and when the
/// bonus is set to 0 with none left to claim.
final academyBonusWaitingProvider = Provider.autoDispose<bool>((ref) {
  final quizzes = ref.watch(bonusQuizzesProvider).value;
  final bonuses = ref.watch(academyBonusesProvider).value;
  final lessons = ref.watch(academyLessonsProvider);
  if (quizzes != null && quizzes.quizzes.any((q) => q.waiting)) return true;
  if (bonuses == null) return false;
  return academyBonusWaiting(
    bonuses,
    lessons.where((l) => l.hasQuiz).map((l) => l.id),
    listed: lessons.map((l) => l.id),
  );
});

/// The gold "Bonus" tag on the Academy's shortcuts (the Home icon and
/// Profile's Trading Academy tile) while [academyBonusWaitingProvider] says
/// there's a bonus to earn or claim; nothing otherwise.
class AcademyBonusTag extends ConsumerWidget {
  const AcademyBonusTag({super.key, this.onIcon = false});

  /// Drawn over an icon's corner: a ring in the page colour sets it off,
  /// and there's no room for the gift icon.
  final bool onIcon;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!ref.watch(academyBonusWaitingProvider)) {
      return const SizedBox.shrink();
    }
    final gold = context.market.gold;
    // Dark text on the dark theme's light gold, white on the light theme's
    // deep amber: both well over 4.5:1.
    final ink = ThemeData.estimateBrightnessForColor(gold) == Brightness.dark
        ? Colors.white
        : const Color(0xFF2A1A00);
    return MediaQuery.withClampedTextScaling(
      maxScaleFactor: 1.3,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
        decoration: BoxDecoration(
          color: gold,
          borderRadius: BorderRadius.circular(AppRadius.pill),
          border: onIcon
              ? Border.all(
                  color: Theme.of(context).scaffoldBackgroundColor,
                  width: 1.5,
                )
              : null,
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (!onIcon) ...[
              Icon(Icons.redeem_rounded, size: 11, color: ink),
              const SizedBox(width: 3),
            ],
            Text(
              'Bonus',
              style: TextStyle(
                fontSize: 9.5,
                fontWeight: FontWeight.w800,
                letterSpacing: 0.2,
                height: 1.2,
                color: ink,
              ),
            ),
          ],
        ),
      ),
    );
  }
}
