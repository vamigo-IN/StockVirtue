import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/design/tokens.dart';
import '../../../core/market_calendar.dart' show IstMoment, hhmm;
import '../../../core/money_format.dart';
import '../../../core/pnl.dart';
import '../../../data/models/order.dart';
import '../../../widgets/error_retry_view.dart';
import '../../../widgets/fno_badge.dart';
import '../../orders/orders_repository.dart';
import '../../settings/screens/settings_screen.dart';
import '../trade_summary.dart';
import '../../ads/ad_places.dart';
import '../../ads/widgets/bottom_ad_banner.dart';

/// The fills of a summary's window, oldest first (from the trade export).
/// The summary is of the person's own account, even while they trade in a
/// tournament's.
final tradeSummaryFillsProvider = FutureProvider.autoDispose
    .family<List<OrderRecord>, ({DateTime start, DateTime end})>(
      (ref, window) => ref
          .watch(ordersRepositoryProvider)
          .filledBetween(window.start, window.end, ownAccount: true),
    );

/// The daily trade summary, opened from its inbox item (or its push): the
/// day's realised P&L before charges, the charges and the net, exactly as
/// the server summed them, then every trade in the window.
class TradeSummaryScreen extends ConsumerWidget {
  const TradeSummaryScreen({super.key, required this.note});

  final TradeSummaryNote note;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final scheme = Theme.of(context).colorScheme;
    final muted = scheme.onSurface.withValues(alpha: 0.6);
    final window = (start: note.start, end: note.end);
    final fills = ref.watch(tradeSummaryFillsProvider(window));
    return BottomAdBanner(place: AdPlaces.tradeSummary, child: Scaffold(
      appBar: AppBar(
        title: const Text(
          'Daily summary',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 32),
        children: [
          Text(
            'Your trades on ${note.dayLabel}',
            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 4),
          Text(note.windowLabel, style: TextStyle(fontSize: 12, color: muted)),
          const SizedBox(height: 14),
          _PnlCard(note: note),
          const SizedBox(height: 18),
          const _SectionTitle('TRADES'),
          fills.when(
            loading: () => const Padding(
              padding: EdgeInsets.symmetric(vertical: 24),
              child: Center(child: CircularProgressIndicator()),
            ),
            error: (e, _) => ErrorRetryView(
              error: e,
              compact: true,
              onRetry: () => ref.invalidate(tradeSummaryFillsProvider(window)),
            ),
            data: (list) => list.isEmpty
                ? Padding(
                    padding: const EdgeInsets.symmetric(vertical: 12),
                    child: Text(
                      'No trades found for this window.',
                      style: TextStyle(color: muted),
                    ),
                  )
                : _Card(
                    children: [
                      for (var i = 0; i < list.length; i++) ...[
                        if (i > 0) const _Divider(),
                        _TradeRow(order: list[i], summaryDate: note.date),
                      ],
                    ],
                  ),
          ),
          const SizedBox(height: 16),
          Text(
            'Realized P&L is before charges; each trade’s charges are '
            'counted once, in the totals. MCX and currency trades after the '
            'cut-off are in the next summary. Virtual money only.',
            style: TextStyle(fontSize: 11.5, color: muted, height: 1.4),
          ),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              key: const Key('summary-settings'),
              icon: const Icon(Icons.tune, size: 18),
              label: const Text('Summary settings'),
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute<void>(
                  builder: (_) => const SettingsScreen(
                    focus: SettingsSection.dailyTradeSummary,
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    ));
  }
}

/// Realised before charges, the charges, net realised (and unrealised at
/// the cut-off when the server had prices), in core/pnl.dart's words.
class _PnlCard extends StatelessWidget {
  const _PnlCard({required this.note});

  final TradeSummaryNote note;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final muted = scheme.onSurface.withValues(alpha: 0.6);
    final rows = pnlRows(note.breakdown, includeOpen: note.hasUnrealized);
    final closed = note.realizedPositions;
    return _Card(
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      children: [
        for (final row in rows)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 5),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    row.kind == PnlRowKind.unrealized
                        ? 'Unrealized P&L at the cut-off (open)'
                        : row.label,
                    style: TextStyle(
                      fontSize: 13,
                      color: row.kind == PnlRowKind.realizedNet
                          ? scheme.onSurface
                          : muted,
                      fontWeight: row.kind == PnlRowKind.realizedNet
                          ? FontWeight.w700
                          : FontWeight.w500,
                    ),
                  ),
                ),
                Text(
                  row.text,
                  style: TextStyle(
                    fontSize: row.kind == PnlRowKind.realizedNet ? 16 : 13.5,
                    fontWeight: FontWeight.w800,
                    color: row.isCharge
                        ? scheme.onSurface.withValues(alpha: 0.8)
                        : market.changeColor(row.value),
                  ),
                ),
              ],
            ),
          ),
        const SizedBox(height: 6),
        Text(
          [
            '${note.fills} ${note.fills == 1 ? 'trade' : 'trades'}',
            if (closed != null)
              closed == 0
                  ? 'no position closed'
                  : '$closed ${closed == 1 ? 'position' : 'positions'} closed',
          ].join(' · '),
          style: TextStyle(fontSize: 12, color: muted),
        ),
      ],
    );
  }
}

/// One fill: side, contract, time and place, quantity at price, and what it
/// realised when it closed something.
class _TradeRow extends StatelessWidget {
  const _TradeRow({required this.order, required this.summaryDate});

  final OrderRecord order;
  final String summaryDate;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final muted = scheme.onSurface.withValues(alpha: 0.6);
    final buy = order.side == OrderSide.buy;
    final at = IstMoment.at(order.filledAt!);
    final time = at.date == summaryDate
        ? hhmm(at.minutes)
        : '${summaryDayLabel(at.date)} ${hhmm(at.minutes)}';
    final cash = order.exchange == 'NSE' || order.exchange == 'BSE';
    final product = order.isIntraday
        ? 'Intraday'
        : cash
        ? 'Delivery'
        : 'Carry forward';
    final pnl = order.pnl;
    return Padding(
      padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 40,
            padding: const EdgeInsets.symmetric(vertical: 3),
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: (buy ? market.up : market.down).withValues(alpha: 0.14),
              borderRadius: BorderRadius.circular(6),
            ),
            child: Text(
              buy ? 'BUY' : 'SELL',
              style: TextStyle(
                fontSize: 10,
                fontWeight: FontWeight.w800,
                color: buy ? market.up : market.down,
              ),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  cash
                      ? order.symbol
                      : prettyContract(
                          order.tradingsymbol,
                          exchange: order.exchange,
                        ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontWeight: FontWeight.w700,
                    fontSize: 13.5,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  '$time · ${order.exchange} · $product',
                  style: TextStyle(fontSize: 11.5, color: muted),
                ),
                if (pnl != null && pnl.closed) ...[
                  const SizedBox(height: 3),
                  Text.rich(
                    TextSpan(
                      style: TextStyle(fontSize: 11.5, color: muted),
                      children: [
                        const TextSpan(text: 'Realized '),
                        TextSpan(
                          text: pnlText(pnl.realizedGross),
                          style: TextStyle(
                            fontWeight: FontWeight.w700,
                            color: market.changeColor(pnl.realizedGross),
                          ),
                        ),
                        const TextSpan(text: ' before charges'),
                      ],
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(width: 8),
          Column(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Text(
                '${order.quantity} @ ${formatInr(order.fillPrice ?? 0)}',
                style: const TextStyle(
                  fontWeight: FontWeight.w700,
                  fontSize: 12.5,
                ),
              ),
              const SizedBox(height: 2),
              Text(
                'charges ${chargesText(order.fees)}',
                style: TextStyle(fontSize: 11, color: muted),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(4, 0, 4, 10),
    child: Text(
      text,
      style: TextStyle(
        fontSize: 11,
        fontWeight: FontWeight.w800,
        letterSpacing: 0.6,
        color: Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.55),
      ),
    ),
  );
}

class _Card extends StatelessWidget {
  const _Card({required this.children, this.padding = EdgeInsets.zero});
  final List<Widget> children;
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: padding,
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest.withValues(alpha: 0.4),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: scheme.outlineVariant.withValues(alpha: 0.3)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: children,
      ),
    );
  }
}

class _Divider extends StatelessWidget {
  const _Divider();

  @override
  Widget build(BuildContext context) => Container(
    height: 1,
    margin: const EdgeInsets.symmetric(horizontal: 14),
    color: Theme.of(context).colorScheme.outlineVariant.withValues(alpha: 0.2),
  );
}
