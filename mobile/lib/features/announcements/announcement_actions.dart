import 'package:material_ui/material_ui.dart';

import '../academy/screens/academy_screen.dart';
import '../achievements/screens/achievements_screen.dart';
import '../ipo/screens/ipo_screen.dart';
import '../leaderboard/screens/leaderboard_screen.dart';
import '../market/screens/stock_search_screen.dart';
import '../news/screens/news_screen.dart';
import '../notifications/screens/notifications_screen.dart';
import '../privacy/widgets/consent_box.dart' show openWebPage;
import '../rooms/screens/rooms_landing_screen.dart';
import 'announcement_models.dart';

/// The screen an announcement's in-app button opens, by the server's id;
/// null for one this version doesn't have.
Widget? announcementScreen(String? id) => switch (id) {
  'academy' => const AcademyScreen(),
  'ipo' => const IpoScreen(),
  'leaderboard' => const LeaderboardScreen(),
  'rooms' => const RoomsLandingScreen(),
  'news' => const NewsScreen(),
  'notifications' => const NotificationsScreen(),
  'achievements' => const AchievementsScreen(),
  'search' => const StockSearchScreen(),
  _ => null,
};

/// Opens what [button] points at: a screen of the app, or a web page in
/// the in-app browser.
Future<void> openAnnouncementButton(
  BuildContext context,
  AnnouncementButton button,
) async {
  final url = button.url;
  if (url != null) return openWebPage(context, url.toString());
  final screen = announcementScreen(button.screen);
  if (screen == null) return;
  await Navigator.of(
    context,
  ).push(MaterialPageRoute<void>(builder: (_) => screen));
}
