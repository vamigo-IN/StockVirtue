// Market calendar (app): the Settings screen links to the calendar. Local
// only: never staged or committed.
//   flutter test --no-pub test/cal/settings_link_test.dart
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/market_hours.dart';
import 'package:stockvirtue/core/preferences.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/data/api_client.dart';
import 'package:stockvirtue/data/auth_storage.dart';
import 'package:stockvirtue/features/market/screens/market_calendar_screen.dart';
import 'package:stockvirtue/features/settings/screens/settings_screen.dart';

import '../w7m/fakes.dart';

void main() {
  tearDown(resetMarketCalendar);

  testWidgets('Settings › Trading › Market calendar opens the calendar', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(390, 1400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final container = ProviderContainer(
      overrides: [
        authStorageProvider.overrideWithValue(MemoryStorage()),
        prefsProvider.overrideWithValue(const AppPreferences()),
        marketClockProvider.overrideWithValue(
          () => DateTime.utc(2026, 12, 1, 5, 30),
        ),
      ],
    );
    container.read(apiClientProvider).dio.httpClientAdapter = FakeApi();
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp(
          theme: buildDarkTheme(),
          home: const SettingsScreen(),
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 200));
    expect(find.text('Market calendar'), findsOneWidget);
    await tester.tap(find.text('Market calendar'));
    await tester.pumpAndSettle();
    expect(find.byType(MarketCalendarScreen), findsOneWidget);
    expect(find.text('Christmas'), findsOneWidget);
    // Tear the tree (and the 15-second tick) down before the container.
    await tester.pumpWidget(const SizedBox());
    container.dispose();
  });
}
