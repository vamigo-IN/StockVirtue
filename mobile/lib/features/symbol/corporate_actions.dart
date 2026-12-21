/// Splits, bonus shares and dividends of a stock, as the server has them
/// (`GET /corporate-actions/:symbol`): those coming up, and today's. The
/// server changes the holdings, the pending orders and the alerts; the app
/// only says what is coming, in plain words.
library;

import '../../core/market_calendar.dart' show isYmd;
import '../../core/money_format.dart';
import '../market/market_calendar_text.dart' show shortDay;

/// The server's notification kind for them.
const corporateActionKind = 'corporate-action';

enum CorporateActionType { dividend, split, bonus }

class CorporateAction {
  const CorporateAction({
    required this.id,
    required this.type,
    required this.exDate,
    this.amount,
    this.sharesBefore,
    this.sharesAfter,
    this.applied = false,
  });

  final String id;
  final CorporateActionType type;

  /// The first day the shares trade without it, in IST ("2026-12-23").
  final String exDate;

  /// A dividend, in rupees a share.
  final double? amount;

  /// A split or bonus: [sharesBefore] shares become [sharesAfter].
  final int? sharesBefore;
  final int? sharesAfter;

  /// Holdings have been changed (or the dividend paid).
  final bool applied;

  /// From the server's list; null for one this app doesn't know.
  static CorporateAction? tryParse(Object? json) {
    if (json is! Map) return null;
    final type = switch (json['kind']) {
      'dividend' => CorporateActionType.dividend,
      'split' => CorporateActionType.split,
      'bonus' => CorporateActionType.bonus,
      _ => null,
    };
    final exDate = json['exDate'];
    if (type == null || !isYmd(exDate)) return null;
    final amount = (json['amount'] as num?)?.toDouble();
    final before = (json['sharesBefore'] as num?)?.toInt();
    final after = (json['sharesAfter'] as num?)?.toInt();
    final complete = type == CorporateActionType.dividend
        ? amount != null && amount > 0
        : before != null && after != null && before > 0 && after > 0;
    if (!complete) return null;
    return CorporateAction(
      id: json['id'] as String? ?? '',
      type: type,
      exDate: exDate as String,
      amount: amount,
      sharesBefore: before,
      sharesAfter: after,
      applied: json['applied'] == true,
    );
  }

  /// "Stock split · Wed 23 Dec", or "… · Today".
  String title(String today) =>
      '$name · ${exDate == today ? 'Today' : shortDay(exDate)}';

  String get name => switch (type) {
    CorporateActionType.dividend => 'Dividend',
    CorporateActionType.bonus => 'Bonus shares',
    CorporateActionType.split =>
      sharesAfter! > sharesBefore! ? 'Stock split' : 'Share consolidation',
  };

  /// What happens, in one line.
  String get what => switch (type) {
    CorporateActionType.dividend =>
      '${formatInr(amount!)} for every share you hold',
    CorporateActionType.bonus =>
      '${_shares(sharesAfter! - sharesBefore!, 'free share')} for every '
          '${sharesBefore == 1 ? 'share' : '$sharesBefore shares'} you hold',
    CorporateActionType.split =>
      '${_shares(sharesBefore!, 'share')} '
          '${sharesBefore == 1 ? 'becomes' : 'become'} $sharesAfter',
  };

  /// What it means for someone who holds it, on [today].
  String meaning(String today) {
    if (type == CorporateActionType.dividend) {
      if (exDate == today) {
        return 'Paid this morning into the virtual wallet of everyone who '
            'held it before today. It counts as profit.';
      }
      return 'Hold it before ${shortDay(exDate)} to get it: shares bought on or '
          'after that day don’t. It’s paid into your virtual wallet and '
          'counts as profit.';
    }
    final fell = sharesAfter! > sharesBefore!;
    if (exDate == today) {
      return 'The price ${fell ? 'fell' : 'rose'} to match, so what you hold '
          'is worth the same. Your shares, average price, pending orders and '
          'alerts were changed for you.';
    }
    return 'The price ${fell ? 'falls' : 'rises'} to match, so what you hold '
        'stays worth the same. Your shares, average price, pending orders '
        'and alerts are changed for you before the market opens.';
  }
}

String _shares(int n, String one) => n == 1 ? '1 $one' : '$n ${one}s';
