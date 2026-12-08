// W7-M (M7.7): privacyLifecycleProvider. Resume re-reads the privacy status
// at most every 10 minutes; a 403 notice_required from any call reads it
// within 5 s (once per burst), closes the screens above the first route and
// shows the gate; the listeners go with the provider. Local only.
import 'package:dio/dio.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/navigation.dart';
import 'package:stockvirtue/core/notice_events.dart';
import 'package:stockvirtue/data/api_client.dart';
import 'package:stockvirtue/features/privacy/privacy_lifecycle.dart';
import 'package:stockvirtue/features/privacy/screens/privacy_notice_screen.dart';

import 'fakes.dart';
import 'harness.dart';

class _Clock {
  DateTime now = DateTime(2026, 11, 5, 10);
  DateTime call() => now;
  void advance(Duration d) => now = now.add(d);
}

final _accepted =
    privacyBlock(accepted: '2026-11-05', current: '2026-11-05', needsNotice: false);
final _newNotice = privacyBlock(accepted: '2026-11-05', current: '2026-11-06');

/// The app goes to the background and comes back, as the engine reports it
/// (the binding fills in the states between).
Future<void> _resume(WidgetTester tester) async {
  Future<void> send(AppLifecycleState state) =>
      tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        SystemChannels.lifecycle.name,
        SystemChannels.lifecycle.codec.encodeMessage(state.toString()),
        (_) {},
      );
  await send(AppLifecycleState.paused);
  await send(AppLifecycleState.resumed);
}

/// Starts every call at once and lets them finish (Dio moves on timers,
/// which only run while the test pumps).
Future<void> _run(WidgetTester tester, List<Future<void> Function()> calls) async {
  final all = Future.wait([for (final c in calls) c()]);
  await settleCalls(tester);
  await all;
}

Future<void> _push(WidgetTester tester, String label) async {
  rootNavigatorKey.currentState!.push(
    MaterialPageRoute<void>(builder: (_) => Scaffold(body: Text(label))),
  );
  await tester.pumpAndSettle();
}

void main() {
  late _Clock clock;

  Future<(FakeApi, ProviderContainer)> boot(WidgetTester tester) async {
    phone(tester);
    clock = _Clock();
    final api = FakeApi()
      ..reply('GET', '/auth/me', 200, userJson(_accepted))
      ..reply('GET', '/v1/privacy/me', 200, privacyMe(_accepted))
      ..reply('GET', '/portfolio', 200, {'holdings': <Object>[]});
    final container = makeContainer(
      api,
      overrides: [privacyClockProvider.overrideWithValue(clock.call)],
    );
    addTearDown(container.dispose);
    await pumpApp(tester, container, home: const TestGate(lifecycle: true));
    expect(find.text('The app'), findsOneWidget);
    return (api, container);
  }

  testWidgets('resume reads the status at most every 10 minutes', (tester) async {
    final (api, _) = await boot(tester);
    clock.advance(const Duration(minutes: 1));
    await _resume(tester);
    await settleCalls(tester);
    expect(api.count('GET', '/v1/privacy/me'), 0,
        reason: 'the cold start just read it');

    clock.advance(const Duration(minutes: 10)); // 10:11
    await _resume(tester);
    await settleCalls(tester);
    expect(api.count('GET', '/v1/privacy/me'), 1);

    clock.advance(const Duration(minutes: 4)); // 10:15
    await _resume(tester);
    await settleCalls(tester);
    expect(api.count('GET', '/v1/privacy/me'), 1);

    clock.advance(const Duration(minutes: 7)); // 10:22
    await _resume(tester);
    await settleCalls(tester);
    expect(api.count('GET', '/v1/privacy/me'), 2);
  });

  testWidgets('a resume that finds a new notice shows the gate in front',
      (tester) async {
    final (api, _) = await boot(tester);
    await _push(tester, 'A stock');
    api.reply('GET', '/v1/privacy/me', 200, privacyMe(_newNotice));
    clock.advance(const Duration(minutes: 11));
    await _resume(tester);
    await settleCalls(tester);
    await tester.pumpAndSettle();
    expect(find.text('A stock'), findsNothing);
    expect(find.text('We updated our privacy notice'), findsOneWidget);
  });

  testWidgets(
      '403 notice_required from any call: one read per burst, a pop to the first route, the gate',
      (tester) async {
    final (api, container) = await boot(tester);
    await _push(tester, 'A stock');
    await _push(tester, 'Its chart');
    // A material publish, with the gate switched on.
    api
      ..reply('GET', '/v1/privacy/me', 200, privacyMe(_newNotice))
      ..reply('GET', '/portfolio', 403, noticeRequired('2026-11-06'));

    final dio = container.read(apiClientProvider).dio;
    final errors = <Object>[];
    Future<void> call() =>
        dio.get<Object>('/portfolio').then((_) {}, onError: errors.add);
    await _run(tester, [call, call, call]);
    await tester.pumpAndSettle();

    // The error still reaches each caller.
    expect(errors, hasLength(3));
    expect(
      errors.every(
        (e) => e is DioException && e.response?.statusCode == 403,
      ),
      isTrue,
    );
    expect(api.count('GET', '/v1/privacy/me'), 1, reason: 'one read for the burst');
    expect(find.text('A stock'), findsNothing);
    expect(find.text('Its chart'), findsNothing);
    expect(find.byType(PrivacyNoticeScreen), findsOneWidget);
    expect(find.text('We updated our privacy notice'), findsOneWidget);

    // A screen opened from the gate stays open on a later refusal.
    await _push(tester, 'Deleting the account');
    clock.advance(const Duration(seconds: 6));
    await _run(tester, [call]);
    await tester.pumpAndSettle();
    expect(api.count('GET', '/v1/privacy/me'), 2, reason: '5 s later: read again');
    expect(find.text('Deleting the account'), findsOneWidget);

    // Within 5 s of that: not again.
    clock.advance(const Duration(seconds: 2));
    await _run(tester, [call]);
    expect(api.count('GET', '/v1/privacy/me'), 2);
    expect(errors, hasLength(5));
  });

  testWidgets('signed out: neither resume nor a refusal reads anything',
      (tester) async {
    phone(tester);
    clock = _Clock();
    final api = FakeApi();
    final container = makeContainer(
      api,
      signedIn: false,
      overrides: [privacyClockProvider.overrideWithValue(clock.call)],
    );
    addTearDown(container.dispose);
    await pumpApp(tester, container, home: const TestGate(lifecycle: true));
    clock.advance(const Duration(hours: 1));
    await _resume(tester);
    reportNoticeRequired(const NoticeRequired());
    await settleCalls(tester);
    expect(api.count('GET', '/v1/privacy/me'), 0);
  });

  testWidgets('disposing the provider releases both listeners', (tester) async {
    final (api, container) = await boot(tester);
    await tester.pumpWidget(const SizedBox());
    container.dispose();
    await tester.pump();
    clock.advance(const Duration(minutes: 30));
    await _resume(tester);
    reportNoticeRequired(const NoticeRequired(currentNoticeVersion: '2026-11-06'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(api.count('GET', '/v1/privacy/me'), 0);
  });
}
