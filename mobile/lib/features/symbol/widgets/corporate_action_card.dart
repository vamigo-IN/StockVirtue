import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../corporate_actions.dart';

/// A stock's coming (or today's) split, bonus or dividend, in plain words:
/// what happens, when, and what it means for someone who holds it. Nothing
/// when there is none, as for most stocks.
class CorporateActionCard extends StatelessWidget {
  const CorporateActionCard({
    super.key,
    required this.actions,
    required this.today,
  });

  final List<CorporateAction> actions;

  /// The IST date now ("2026-12-18").
  final String today;

  @override
  Widget build(BuildContext context) {
    if (actions.isEmpty) return const SizedBox.shrink();
    final scheme = Theme.of(context).colorScheme;
    final color = context.market.info;
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: color.withValues(alpha: 0.35)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final (i, action) in actions.indexed) ...[
            if (i > 0)
              Divider(
                height: 24,
                color: scheme.outlineVariant.withValues(alpha: 0.4),
              ),
            _ActionRow(action: action, today: today, color: color),
          ],
        ],
      ),
    );
  }
}

class _ActionRow extends StatelessWidget {
  const _ActionRow({
    required this.action,
    required this.today,
    required this.color,
  });

  final CorporateAction action;
  final String today;
  final Color color;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: 34,
          height: 34,
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: color.withValues(alpha: 0.18),
            borderRadius: BorderRadius.circular(10),
          ),
          child: Icon(
            switch (action.type) {
              CorporateActionType.dividend => Icons.payments_outlined,
              CorporateActionType.bonus => Icons.card_giftcard_outlined,
              CorporateActionType.split => Icons.call_split,
            },
            color: color,
            size: 18,
          ),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                action.title(today),
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: color,
                ),
              ),
              const SizedBox(height: 2),
              Text(
                action.what,
                style: const TextStyle(
                  fontSize: 14.5,
                  fontWeight: FontWeight.w700,
                ),
              ),
              const SizedBox(height: 4),
              Text(
                action.meaning(today),
                style: TextStyle(
                  fontSize: 12.5,
                  height: 1.4,
                  color: scheme.onSurface.withValues(alpha: 0.72),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}
