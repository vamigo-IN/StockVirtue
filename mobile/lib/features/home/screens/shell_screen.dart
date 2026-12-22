import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
// StateProvider moved to the legacy import in Riverpod 3.x.
import 'package:flutter_riverpod/legacy.dart';

import '../../../core/analytics.dart';
import '../../../core/app_native.dart';
import '../../../data/api_client.dart';
import '../../../data/models/user.dart';
import '../../orders/screens/orders_screen.dart';
import '../../portfolio/screens/portfolio_screen.dart';
import '../../quiz/screens/quiz_screen.dart';
import '../../quiz/widgets/quiz_tab_icon.dart';
import '../../rooms/screens/rooms_landing_screen.dart';
import '../../tournaments/widgets/tournament_account_strip.dart';
import 'home_tab.dart';

/// 0 = Home, 1 = Portfolio, 2 = Quiz, 3 = Orders, 4 = Rooms.
final shellTabIndexProvider = StateProvider<int>((_) => 0);

/// The Quiz tab, in the middle of the bar.
const quizTabIndex = 2;

/// Screen names logged to Firebase Analytics on tab switch (the tabs live in
/// an IndexedStack, which the route observer can't see).
const _tabScreenNames = ['Home', 'Portfolio', 'Quiz', 'Orders', 'Rooms'];

class ShellScreen extends ConsumerWidget {
  const ShellScreen({super.key, required this.user});
  final AppUser user;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final index = ref.watch(shellTabIndexProvider);
    final tabs = [
      HomeTab(user: user),
      const PortfolioScreen(),
      const QuizScreen(inTab: true),
      const OrdersScreen(),
      const RoomsLandingScreen(),
    ];
    return PopScope(
      // We intercept the system back gesture at the app root: from a sub-tab
      // it returns to Home; from Home it asks before exiting the app.
      canPop: false,
      onPopInvokedWithResult: (didPop, _) async {
        if (didPop) return;
        if (ref.read(shellTabIndexProvider) != 0) {
          ref.read(shellTabIndexProvider.notifier).state = 0;
          return;
        }
        final shouldExit = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            title: const Text('Exit StockVirtue?'),
            content: const Text('Are you sure you want to close the app?'),
            actions: [
              TextButton(
                onPressed: () => Navigator.of(ctx).pop(false),
                child: const Text('Stay'),
              ),
              FilledButton(
                onPressed: () => Navigator.of(ctx).pop(true),
                child: const Text('Exit'),
              ),
            ],
          ),
        );
        if (shouldExit != true) return;
        await settleTokenRefresh();
        await closeApp();
      },
      child: Scaffold(
        body: IndexedStack(index: index, children: tabs),
      // A strip above the navigation while trading in a tournament account.
      bottomNavigationBar: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const TournamentAccountStrip(),
          NavigationBar(
        selectedIndex: index,
        onDestinationSelected: (i) {
          HapticFeedback.selectionClick();
          ref.read(shellTabIndexProvider.notifier).state = i;
          Analytics.instance.logScreen(_tabScreenNames[i]);
        },
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.space_dashboard_outlined),
            selectedIcon: Icon(Icons.space_dashboard_rounded),
            label: 'Home',
          ),
          NavigationDestination(
            icon: Icon(Icons.donut_large_rounded),
            selectedIcon: Icon(Icons.donut_small_rounded),
            label: 'Portfolio',
          ),
          // The daily challenge and the quizzes: a gold coin that pulses
          // while something waits there.
          NavigationDestination(
            icon: QuizTabIcon(selected: false),
            selectedIcon: QuizTabIcon(selected: true),
            label: 'Quiz',
          ),
          NavigationDestination(
            icon: Icon(Icons.receipt_long_outlined),
            selectedIcon: Icon(Icons.receipt_long_rounded),
            label: 'Orders',
          ),
          NavigationDestination(
            icon: Icon(Icons.emoji_events_outlined),
            selectedIcon: Icon(Icons.emoji_events_rounded),
            label: 'Rooms',
          ),
        ],
          ),
        ],
        ),
      ),
    );
  }
}
