/// The weekly report card's words. Pure, so they are tested without widgets.
library;

import '../../core/market_calendar.dart' show IstMoment;
import '../../data/models/report_card.dart';
import '../../widgets/fno_badge.dart' show prettyContract;
import '../market/market_calendar_text.dart' show shortDay;

String _trades(int n) => n == 1 ? '1 trade' : '$n trades';

/// "14–18 Dec", "30 Nov – 4 Dec", or "18 Dec" when one day traded.
String reportWeekText(String from, String to) {
  // shortDay is "Mon 14 Dec".
  final first = shortDay(from).substring(4);
  final last = shortDay(to).substring(4);
  if (from == to) return last;
  return from.substring(0, 7) == to.substring(0, 7)
      ? '${first.split(' ').first}–$last'
      : '$first – $last';
}

/// "under a minute", "42 min", "3 h 10 min", "2 days 4 h", "12 days".
String heldText(Duration held) {
  final minutes = (held.inSeconds / 60).round();
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return '$minutes min';
  final hours = minutes ~/ 60;
  if (hours < 24) {
    return minutes % 60 == 0 ? '$hours h' : '$hours h ${minutes % 60} min';
  }
  final days = hours ~/ 24;
  final text = days == 1 ? '1 day' : '$days days';
  // Hours say something about a hold of days, not about one of weeks.
  return days < 7 && hours % 24 != 0 ? '$text ${hours % 24} h' : text;
}

/// "RELIANCE", "NIFTY 23 Dec 26000 PE".
String reportTradeName(ReportTrade t) =>
    _cash(t) ? t.symbol : prettyContract(t.tradingsymbol, exchange: t.exchange);

bool _cash(ReportTrade t) => t.exchange == 'NSE' || t.exchange == 'BSE';

/// "100 shares · Intraday · closed on Tue 15 Dec, after 2 h".
String reportTradeText(ReportTrade t) => [
  if (_cash(t))
    t.quantity == 1 ? '1 share' : '${t.quantity} shares'
  else
    'Qty ${t.quantity}',
  if (t.intraday) 'Intraday' else if (_cash(t)) 'Delivery' else 'Carry forward',
  if (t.short) 'sold short',
  'closed on ${shortDay(IstMoment.at(t.closedAt).date)}, '
      'after ${heldText(t.held)}',
].join(' · ');

/// Under the win rate: "7 of 12 trades made money."
String wonText(ReportCard c) {
  if (c.trades == 1) {
    return c.won == 1
        ? 'Your one trade made money.'
        : 'Your one trade didn’t make money.';
  }
  if (c.won == 0) return 'None of your ${c.trades} trades made money.';
  if (c.won == c.trades) return 'All ${c.trades} trades made money.';
  return '${c.won} of ${c.trades} trades made money.';
}

/// Under the holding time when quick trades and longer ones are mixed; one
/// average of the two says little.
List<String> heldLines(ReportCard c) => [
  if (c.sameDay case final HeldTime quick when c.longer != null)
    'Closed the same day: ${heldText(quick.average)} (${_trades(quick.trades)})',
  if (c.longer case final HeldTime slow when c.sameDay != null)
    'Held overnight or longer: ${heldText(slow.average)} (${_trades(slow.trades)})',
];

/// What the stop-loss count means, and what a stop is for when none was used.
String stopText(ReportCard c) {
  const why =
      'It sells for you if the price falls to a level you set, so one bad '
      'trade can’t cost more than you planned.';
  if (c.trades == 1) {
    return c.withStop == 1
        ? 'Your trade had a stop-loss waiting.'
        : 'Your trade had no stop-loss. $why';
  }
  if (c.withStop == 0) return 'No trade had a stop-loss. $why';
  if (c.withStop == c.trades) return 'Every trade had a stop-loss waiting.';
  return '${c.withStop} of ${c.trades} trades had a stop-loss waiting.';
}

/// When the week closed no trade.
({String title, String note}) noTradesText(ReportCard c) => (
  title: c.running ? 'No trades closed this week yet' : 'No trades closed',
  note: switch (c.orders) {
    0 =>
      c.running
          ? 'Your card fills in once you close a trade.'
          : 'You didn’t trade in this week.',
    final n =>
      '${n == 1 ? '1 order was' : '$n orders were'} filled, but no trade was '
          'finished. A trade counts here once its position is fully closed.',
  },
);
