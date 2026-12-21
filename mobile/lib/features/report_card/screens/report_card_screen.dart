import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../core/money_format.dart';
import '../../../data/models/report_card.dart';
import '../../../widgets/error_retry_view.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../../widgets/ui/skeletons.dart';
import '../../settings/screens/settings_screen.dart';
import '../report_card_repository.dart';
import '../report_card_text.dart';

/// The weekly report card: the week's P&L, win rate, best and worst trade,
/// holding time and stop-loss use, week by week.
class ReportCardScreen extends ConsumerStatefulWidget {
  const ReportCardScreen({super.key, this.week});

  /// A week's Saturday, from its notification; the last finished week when
  /// null.
  final String? week;

  @override
  ConsumerState<ReportCardScreen> createState() => _ReportCardScreenState();
}

class _ReportCardScreenState extends ConsumerState<ReportCardScreen> {
  late String? _week = widget.week;

  /// The last card shown: its week stays above the next one while it loads.
  ReportCard? _shown;

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(reportCardProvider(_week));
    final card = async.value;
    if (card != null) _shown = card;
    final head = _shown;
    final Widget body;
    if (card != null) {
      body = RefreshIndicator(
        onRefresh: () => ref.refresh(reportCardProvider(_week).future),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: EdgeInsets.fromLTRB(
            AppSpace.md,
            AppSpace.xxs,
            AppSpace.md,
            AppSpace.xxl + MediaQuery.paddingOf(context).bottom,
          ),
          children: [
            // Nothing to add up in a week without orders or dividends.
            if (card.orders > 0 || card.gross != 0 || card.charges != 0)
              _Result(card),
            if (card.trades == 0)
              _NoTrades(card)
            else ...[
              _WinRate(card),
              _Trades(card),
              _Holding(card),
              _Stops(card),
            ],
            const _Notes(),
          ],
        ),
      );
    } else if (async.hasError) {
      body = ErrorRetryView(
        error: async.error,
        onRetry: () => ref.invalidate(reportCardProvider(_week)),
      );
    } else {
      body = const SkeletonList(rows: 5, showHeader: true);
    }
    return Scaffold(
      appBar: AppBar(
        title: const Text(
          'Weekly report card',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      body: Column(
        children: [
          if (head != null)
            _WeekBar(
              card: head,
              // One week at a time: wait for the one asked for.
              onWeek: card == null
                  ? null
                  : (week) => setState(() => _week = week),
            ),
          Expanded(child: body),
        ],
      ),
    );
  }
}

/// "‹ 14–18 Dec ›".
class _WeekBar extends StatelessWidget {
  const _WeekBar({required this.card, required this.onWeek});
  final ReportCard card;
  final ValueChanged<String>? onWeek;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    Widget step(IconData icon, String tooltip, String? week) {
      final go = onWeek;
      return IconButton(
        icon: Icon(icon),
        tooltip: tooltip,
        onPressed: week == null || go == null ? null : () => go(week),
      );
    }

    return Padding(
      padding: const EdgeInsets.fromLTRB(AppSpace.xs, 0, AppSpace.xs, 6),
      child: Row(
        children: [
          step(Icons.chevron_left_rounded, 'Earlier week', card.earlier),
          Expanded(
            child: Column(
              children: [
                Text(
                  reportWeekText(card.from, card.to),
                  textAlign: TextAlign.center,
                  style: t.titleMedium?.copyWith(fontWeight: FontWeight.w800),
                ),
                if (card.running) Text('This week so far', style: t.bodySmall),
              ],
            ),
          ),
          step(Icons.chevron_right_rounded, 'Later week', card.later),
        ],
      ),
    );
  }
}

/// A figure with its name over it, in a card.
class _Figure extends StatelessWidget {
  const _Figure({
    required this.icon,
    required this.label,
    required this.child,
    this.trailing,
  });
  final IconData icon;
  final String label;
  final Widget child;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.only(top: AppSpace.sm),
      child: AppCard(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // Side by side while both fit, below each other in large text.
            Wrap(
              alignment: WrapAlignment.spaceBetween,
              spacing: AppSpace.sm,
              runSpacing: 2,
              children: [
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(icon, size: 16, color: scheme.onSurfaceVariant),
                    const SizedBox(width: 6),
                    Flexible(
                      child: Text(
                        label,
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ),
                  ],
                ),
                ?trailing,
              ],
            ),
            const SizedBox(height: 6),
            child,
          ],
        ),
      ),
    );
  }
}

/// "Week before: 44%", at the right of a figure's name.
class _Before extends StatelessWidget {
  const _Before(this.text);
  final String text;

  @override
  Widget build(BuildContext context) =>
      Text('Week before: $text', style: Theme.of(context).textTheme.bodySmall);
}

TextStyle? _big(BuildContext context, [Color? color]) =>
    Theme.of(context).textTheme.headlineSmall?.copyWith(
      fontWeight: FontWeight.w800,
      color: color,
      fontFeatures: const [FontFeature.tabularFigures()],
    );

/// What the week made, and how that number is put together.
class _Result extends StatelessWidget {
  const _Result(this.card);
  final ReportCard card;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final m = context.market;
    final before = card.before;
    Widget row(String label, double value) => Padding(
      padding: const EdgeInsets.only(top: 4),
      child: Row(
        children: [
          Expanded(child: Text(label, style: t.bodySmall)),
          Text(
            formatInr(value, sign: value != 0),
            style: t.bodySmall?.copyWith(
              fontWeight: FontWeight.w700,
              color: Theme.of(context).colorScheme.onSurface,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ],
      ),
    );
    return AppCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('Net realized P&L, after charges', style: t.bodySmall),
          const SizedBox(height: 4),
          FittedBox(
            fit: BoxFit.scaleDown,
            alignment: Alignment.centerLeft,
            child: Text(
              formatInr(card.net, sign: card.net != 0),
              style: t.headlineMedium?.copyWith(
                fontWeight: FontWeight.w900,
                color: card.net == 0 ? null : m.changeColor(card.net),
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ),
          const SizedBox(height: 8),
          row('Realized P&L, before charges', card.gross),
          if (card.dividends > 0) row('Of it, dividends', card.dividends),
          row('Charges and taxes', -card.charges),
          if (before != null) ...[
            const Divider(height: 20),
            row('Net, the week before', before.net),
          ],
        ],
      ),
    );
  }
}

class _WinRate extends StatelessWidget {
  const _WinRate(this.card);
  final ReportCard card;

  @override
  Widget build(BuildContext context) {
    final m = context.market;
    final lost = card.trades - card.won;
    final before = card.before?.winRate;
    return _Figure(
      icon: Icons.emoji_events_outlined,
      label: 'Win rate',
      trailing: before == null ? null : _Before('$before%'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('${card.winRate ?? 0}%', style: _big(context)),
          const SizedBox(height: 8),
          ExcludeSemantics(
            child: ClipRRect(
              borderRadius: BorderRadius.circular(AppRadius.pill),
              child: SizedBox(
                height: 8,
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    if (card.won > 0)
                      Expanded(
                        flex: card.won,
                        child: ColoredBox(color: m.up),
                      ),
                    if (card.won > 0 && lost > 0) const SizedBox(width: 2),
                    if (lost > 0)
                      Expanded(
                        flex: lost,
                        child: ColoredBox(color: m.down),
                      ),
                  ],
                ),
              ),
            ),
          ),
          const SizedBox(height: 8),
          Text(wonText(card), style: Theme.of(context).textTheme.bodySmall),
        ],
      ),
    );
  }
}

class _Trades extends StatelessWidget {
  const _Trades(this.card);
  final ReportCard card;

  @override
  Widget build(BuildContext context) {
    final best = card.best;
    final worst = card.worst;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (best != null)
          _Figure(
            icon: best.net < 0
                ? Icons.trending_down_rounded
                : Icons.trending_up_rounded,
            label: worst == null ? 'Your trade' : 'Best trade',
            child: _Trade(best),
          ),
        if (worst != null)
          _Figure(
            icon: Icons.trending_down_rounded,
            label: 'Worst trade',
            child: _Trade(worst),
          ),
      ],
    );
  }
}

class _Trade extends StatelessWidget {
  const _Trade(this.trade);
  final ReportTrade trade;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          spacing: AppSpace.sm,
          runSpacing: 2,
          children: [
            Text(
              reportTradeName(trade),
              style: t.titleSmall?.copyWith(fontWeight: FontWeight.w800),
            ),
            Text(
              formatInr(trade.net, sign: trade.net != 0),
              style: t.titleSmall?.copyWith(
                fontWeight: FontWeight.w800,
                color: context.market.changeColor(trade.net),
                fontFeatures: const [FontFeature.tabularFigures()],
              ),
            ),
          ],
        ),
        const SizedBox(height: 3),
        Text(
          '${formatInr(trade.entryPrice)} → ${formatInr(trade.exitPrice)}',
          style: t.bodySmall,
        ),
        const SizedBox(height: 2),
        Text(reportTradeText(trade), style: t.bodySmall),
      ],
    );
  }
}

class _Holding extends StatelessWidget {
  const _Holding(this.card);
  final ReportCard card;

  @override
  Widget build(BuildContext context) {
    final held = card.held;
    if (held == null) return const SizedBox.shrink();
    final before = card.before?.held;
    return _Figure(
      icon: Icons.timelapse_rounded,
      label: 'Average holding time',
      trailing: before == null ? null : _Before(heldText(before.average)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(heldText(held.average), style: _big(context)),
          for (final line in heldLines(card)) ...[
            const SizedBox(height: 4),
            Text(line, style: Theme.of(context).textTheme.bodySmall),
          ],
        ],
      ),
    );
  }
}

class _Stops extends StatelessWidget {
  const _Stops(this.card);
  final ReportCard card;

  @override
  Widget build(BuildContext context) {
    final before = card.before;
    return _Figure(
      icon: Icons.shield_outlined,
      label: 'Stop-loss used',
      trailing: before == null || before.trades == 0
          ? null
          : _Before('${before.withStop} of ${before.trades}'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('${card.withStop} of ${card.trades}', style: _big(context)),
          const SizedBox(height: 4),
          Text(stopText(card), style: Theme.of(context).textTheme.bodySmall),
        ],
      ),
    );
  }
}

class _NoTrades extends StatelessWidget {
  const _NoTrades(this.card);
  final ReportCard card;

  @override
  Widget build(BuildContext context) {
    final (:title, :note) = noTradesText(card);
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.symmetric(
        horizontal: AppSpace.md,
        vertical: AppSpace.xxl,
      ),
      child: Column(
        children: [
          Icon(
            Icons.assessment_outlined,
            size: 40,
            color: Theme.of(context).colorScheme.onSurfaceVariant,
          ),
          const SizedBox(height: AppSpace.sm),
          Text(title, textAlign: TextAlign.center, style: t.titleMedium),
          const SizedBox(height: 4),
          Text(note, textAlign: TextAlign.center, style: t.bodySmall),
        ],
      ),
    );
  }
}

/// What a trade is here, and where the weekend's message is switched.
class _Notes extends StatelessWidget {
  const _Notes();

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(top: AppSpace.md),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'A trade runs from your first buy (or short sale) until the '
          'position is flat again, and its result is after its own charges. '
          'The week’s P&L counts each charge on the day it was paid. Virtual '
          'money only.',
          style: Theme.of(context).textTheme.bodySmall?.copyWith(height: 1.45),
        ),
        TextButton.icon(
          key: const Key('report-card-settings'),
          icon: const Icon(Icons.tune_rounded, size: 18),
          label: const Text('Report card settings'),
          onPressed: () => Navigator.of(context).push(
            MaterialPageRoute<void>(
              builder: (_) =>
                  const SettingsScreen(focus: SettingsSection.weeklyReportCard),
            ),
          ),
        ),
      ],
    ),
  );
}
