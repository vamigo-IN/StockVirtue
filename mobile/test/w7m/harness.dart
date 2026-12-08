// W7-M (M7.7): a provider container on the fake API, and a gate like
// app.dart's. Local only.
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/navigation.dart';
import 'package:stockvirtue/data/api_client.dart';
import 'package:stockvirtue/data/auth_storage.dart';
import 'package:stockvirtue/features/auth/auth_controller.dart';
import 'package:stockvirtue/features/privacy/privacy_lifecycle.dart';
import 'package:stockvirtue/features/privacy/screens/privacy_notice_screen.dart';

import 'fakes.dart';

/// A container whose real API client (with its interceptors) talks to [api].
/// Signed in unless [signedIn] is false.
ProviderContainer makeContainer(
  FakeApi api, {
  bool signedIn = true,
  List<Override> overrides = const [],
}) {
  final container = ProviderContainer(
    overrides: [
      authStorageProvider
          .overrideWithValue(MemoryStorage(signedIn ? fakeTokens() : null)),
      ...overrides,
    ],
  );
  container.read(apiClientProvider).dio.httpClientAdapter = api;
  return container;
}

/// app.dart's `_AuthGate`, cut down to the part under test: the notice
/// screen while the account needs it, otherwise a stand-in for the app.
class TestGate extends ConsumerWidget {
  const TestGate({super.key, this.lifecycle = false});

  /// Also run the privacy lifecycle, as StockVirtueApp does.
  final bool lifecycle;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (lifecycle) ref.watch(privacyLifecycleProvider);
    final user = ref.watch(authControllerProvider).value;
    if (user == null) return const Scaffold(body: Text('Signed out'));
    if (user.needsPrivacyNotice) return const PrivacyNoticeScreen();
    return const Scaffold(body: Text('The app'));
  }
}

/// Pumps [home] in a MaterialApp on the root navigator, for [container].
Future<void> pumpApp(
  WidgetTester tester,
  ProviderContainer container, {
  Widget home = const TestGate(),
  ThemeData? theme,
}) async {
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: MaterialApp(
        navigatorKey: rootNavigatorKey,
        theme: theme,
        home: home,
      ),
    ),
  );
  // /auth/me answers within a few turns (Dio moves on timers).
  for (var i = 0; i < 50; i++) {
    await tester.pump(const Duration(milliseconds: 20));
    if (!container.read(authControllerProvider).isLoading) break;
  }
  await tester.pump();
}

/// Lets the fake API's answers and the state changes after them run.
Future<void> settleCalls(WidgetTester tester) async {
  for (var i = 0; i < 6; i++) {
    await tester.pump(const Duration(milliseconds: 50));
  }
}

/// Sets a phone-sized surface for this test.
void phone(WidgetTester tester, {double width = 390, double height = 1200}) {
  tester.view.physicalSize = Size(width, height);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
}
