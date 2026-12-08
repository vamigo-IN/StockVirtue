import 'package:material_ui/material_ui.dart';

/// The icons an Academy lesson or example card can show, by the name the
/// server stores. The admin console offers the same names
/// (backend/src/learn/academy-content.ts, ACADEMY_ICONS): keep both lists in
/// step. Every entry is a const reference, so icon tree shaking still works.
const academyIcons = <String, IconData>{
  'account_balance': Icons.account_balance,
  'account_balance_outlined': Icons.account_balance_outlined,
  'account_tree_outlined': Icons.account_tree_outlined,
  'auto_graph': Icons.auto_graph,
  'bar_chart': Icons.bar_chart,
  'bolt': Icons.bolt,
  'calculate_outlined': Icons.calculate_outlined,
  'call_split': Icons.call_split,
  'candlestick_chart': Icons.candlestick_chart,
  'compare_arrows': Icons.compare_arrows,
  'currency_rupee': Icons.currency_rupee,
  'directions_car_outlined': Icons.directions_car_outlined,
  'emoji_events_outlined': Icons.emoji_events_outlined,
  'event_repeat': Icons.event_repeat,
  'gavel': Icons.gavel,
  'horizontal_split': Icons.horizontal_split,
  'insights': Icons.insights,
  'lightbulb_outline': Icons.lightbulb_outline,
  'local_fire_department_outlined': Icons.local_fire_department_outlined,
  'memory': Icons.memory,
  'menu_book_outlined': Icons.menu_book_outlined,
  'newspaper': Icons.newspaper,
  'percent': Icons.percent,
  'pie_chart_outline': Icons.pie_chart_outline,
  'psychology_outlined': Icons.psychology_outlined,
  'quiz_outlined': Icons.quiz_outlined,
  'receipt_long_outlined': Icons.receipt_long_outlined,
  'savings_outlined': Icons.savings_outlined,
  'school': Icons.school,
  'shield_outlined': Icons.shield_outlined,
  'shopping_basket_outlined': Icons.shopping_basket_outlined,
  'show_chart': Icons.show_chart,
  'speed': Icons.speed,
  'stacked_line_chart': Icons.stacked_line_chart,
  'straighten': Icons.straighten,
  'swap_vert': Icons.swap_vert,
  'timeline': Icons.timeline,
  'timer_outlined': Icons.timer_outlined,
  'trending_down': Icons.trending_down,
  'trending_up': Icons.trending_up,
  'tune': Icons.tune,
  'verified_outlined': Icons.verified_outlined,
  'warning_amber_rounded': Icons.warning_amber_rounded,
  'workspace_premium_outlined': Icons.workspace_premium_outlined,
};

/// The icon named [name]; a graduation cap for a name this app doesn't know
/// (one added to the admin console after this version).
IconData academyIcon(String? name) => academyIcons[name] ?? Icons.school;

/// A tint the server sends as '#RRGGBB'; the Academy's green otherwise.
Color academyTint(Object? hex) {
  if (hex is String) {
    final m = RegExp(r'^#?([0-9a-fA-F]{6})$').firstMatch(hex.trim());
    if (m != null) {
      return Color(0xFF000000 | int.parse(m.group(1)!, radix: 16));
    }
  }
  return const Color(0xFF22C55E);
}
