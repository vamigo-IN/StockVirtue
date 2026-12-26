/// What a tapped notification opens. One place for the inbox, for a push
/// tapped while the app was closed or in the background, and for one the
/// open app showed, so a new kind of notification needs adding only here.
library;

import 'dart:convert';

import 'package:flutter/widgets.dart';

import '../../data/models/challenge.dart';
import '../../data/models/report_card.dart';
import '../../data/models/tournament.dart';
import '../academy/bonus_quiz_models.dart';
import '../academy/screens/bonus_quiz_screen.dart';
import '../news/live/live_blog_screen.dart';
import '../news/live/live_models.dart' show liveBlogKind;
import '../quiz/screens/quiz_screen.dart';
import '../report_card/screens/report_card_screen.dart';
import '../symbol/corporate_actions.dart';
import '../symbol/screens/symbol_detail_screen.dart';
import '../tournaments/screens/tournament_detail_screen.dart';
import 'screens/trade_summary_screen.dart';
import 'trade_summary.dart';

/// The screen a notification opens, or null when it opens none. [kind] is
/// the server's, [data] what it carries (a push has every value as a string).
Widget? notificationTarget(String? kind, Map<String, dynamic>? data) {
  // A live blog's notification opens the live blog.
  if (kind == liveBlogKind) {
    final slug = data?['slug'];
    final campaign = data?['campaignId'];
    if (slug is String && slug.isNotEmpty) {
      return LiveBlogScreen(
        slug: slug,
        campaignId: campaign is String && campaign.isNotEmpty ? campaign : null,
      );
    }
  }
  if (kind == tradeSummaryKind) {
    final note = TradeSummaryNote.tryParse(data);
    if (note != null) return TradeSummaryScreen(note: note);
  }
  // A bonus quiz's prize note opens the quiz (its results).
  final quizId = bonusQuizIdOf(data);
  if (quizId != null) return BonusQuizScreen(quizId: quizId);
  // A hosted tournament's note, or anything in its account, opens it.
  final tournamentId = tournamentIdOf(data);
  if (tournamentId != null) return TournamentDetailScreen(id: tournamentId);
  // A split, bonus or dividend opens the stock.
  if (kind == corporateActionKind) return _stock(data);
  // The daily challenge's last call or result: the Quiz tab (a tapped push
  // switches to the tab; see push_service.dart).
  if (kind == challengeKind) return const QuizScreen();
  // A week's report card; without a readable week, the last one.
  if (kind == reportCardKind) {
    final week = data?['week'];
    return ReportCardScreen(
      week: week is String && _ymd.hasMatch(week) ? week : null,
    );
  }
  return null;
}

final _ymd = RegExp(r'^\d{4}-\d{2}-\d{2}$');

Widget? _stock(Map<String, dynamic>? data) {
  String? text(String key) {
    final v = data?[key];
    return v is String && v.isNotEmpty ? v : null;
  }

  final symbol = text('symbol');
  final exchange = text('exchange');
  final token = text('symboltoken');
  if (symbol == null || exchange == null || token == null) return null;
  return SymbolDetailScreen(
    symbol: symbol,
    tradingsymbol: text('tradingsymbol') ?? symbol,
    symboltoken: token,
    exchange: exchange,
  );
}

const _prefix = 'open|';

/// What a notification shown by the open app carries, to open the same
/// screen when it's tapped; null when it opens none.
String? notificationPayload(String? kind, Object? data) {
  final map = data is Map ? Map<String, dynamic>.from(data) : null;
  return notificationTarget(kind, map) == null
      ? null
      : '$_prefix${jsonEncode({'kind': kind, 'data': map})}';
}

/// The screen behind a [notificationPayload].
Widget? targetOfPayload(String? payload) {
  if (payload == null || !payload.startsWith(_prefix)) return null;
  try {
    final json = jsonDecode(payload.substring(_prefix.length));
    if (json is! Map) return null;
    final data = json['data'];
    return notificationTarget(
      json['kind'] as String?,
      data is Map ? Map<String, dynamic>.from(data) : null,
    );
  } catch (_) {
    return null;
  }
}
