// W7-M (M7.7): the socket and the push token start only once the current
// privacy notice is accepted (the app notice gate refuses both before), and
// stop while a new notice waits. Local only.
import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/data/auth_storage.dart';
import 'package:stockvirtue/features/auth/auth_controller.dart';
import 'package:stockvirtue/features/notifications/notifications_repository.dart';
import 'package:stockvirtue/features/notifications/push_service.dart';
import 'package:stockvirtue/features/ticks/ticks_providers.dart';

import 'fakes.dart';
import 'harness.dart';

class _Ticks extends FakeTicks {
  _Ticks({super.autoConnect});
  final states = StreamController<bool>.broadcast();

  @override
  Stream<bool> get connectionState => states.stream;

  @override
  void answer() {
    super.answer();
    states.add(true);
  }
}

Future<void> _settle() async {
  for (var i = 0; i < 10; i++) {
    await Future<void>.delayed(const Duration(milliseconds: 5));
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late FakeApi api;
  late _Ticks ticks;
  late FakePush push;
  late FakeNotificationsRepo devices;

  Future<ProviderContainer> boot(
    Map<String, dynamic> privacy, {
    bool autoConnect = true,
  }) async {
    api = FakeApi()..reply('GET', '/auth/me', 200, userJson(privacy));
    ticks = _Ticks(autoConnect: autoConnect);
    push = FakePush();
    devices = FakeNotificationsRepo();
    final container = makeContainer(
      api,
      overrides: [
        ticksServiceProvider.overrideWithValue(ticks),
        pushServiceProvider.overrideWithValue(push),
        notificationsRepositoryProvider.overrideWithValue(devices),
      ],
    );
    addTearDown(container.dispose);
    container
      ..listen(socketLifecycleProvider, (_, _) {})
      ..listen(pushLifecycleProvider, (_, _) {});
    await container.read(authControllerProvider.future);
    await _settle();
    return container;
  }

  final pending = privacyBlock(accepted: '2026-11', current: '2026-11-05');
  final accepted =
      privacyBlock(accepted: '2026-11-05', current: '2026-11-05', needsNotice: false);

  test('notice pending: no socket, no push token', () async {
    await boot(pending);
    expect(ticks.connects, 0);
    expect(push.tokenRequests, 0);
    expect(devices.registered, isEmpty);
  });

  test('accepting starts the socket and registers the push token', () async {
    final container = await boot(pending);
    api.reply('POST', '/v1/privacy/me/consent', 200, privacyMe(accepted));
    await container
        .read(authControllerProvider.notifier)
        .acceptPrivacyNotice(noticeVersion: '2026-11-05', analytics: false);
    await _settle();
    expect(ticks.connects, 1);
    expect(push.prepares, 1);
    expect(devices.registered, ['fcm-token-1']);
  });

  test('a notice accepted at start: both start at once (as before 1.4.1)', () async {
    await boot(accepted);
    expect(ticks.connects, 1);
    expect(devices.registered, ['fcm-token-1']);
  });

  test('a new notice mid-session stops both; accepting it starts them again',
      () async {
    final container = await boot(accepted);
    final next = privacyBlock(accepted: '2026-11-05', current: '2026-11-06');
    api.reply('GET', '/v1/privacy/me', 200, privacyMe(next));
    await container.read(authControllerProvider.notifier).refreshPrivacy();
    await _settle();
    expect(ticks.disconnects, 1);
    expect(ticks.isConnected, isFalse);

    api.reply(
      'POST',
      '/v1/privacy/me/consent',
      200,
      privacyMe(privacyBlock(
        accepted: '2026-11-06',
        current: '2026-11-06',
        needsNotice: false,
      )),
    );
    await container
        .read(authControllerProvider.notifier)
        .acceptPrivacyNotice(noticeVersion: '2026-11-06', analytics: false);
    await _settle();
    expect(ticks.connects, 2);
    expect(push.tokenRequests, 2, reason: 'push started again');
    expect(devices.registered, ['fcm-token-1'], reason: 'the same token, once');
  });

  test('no second socket while the first is still connecting', () async {
    final container = await boot(pending, autoConnect: false);
    api.reply('POST', '/v1/privacy/me/consent', 200, privacyMe(accepted));
    final controller = container.read(authControllerProvider.notifier);
    await controller.acceptPrivacyNotice(
      noticeVersion: '2026-11-05',
      analytics: false,
    );
    await _settle();
    expect(ticks.connects, 1);
    // Another state change before the handshake answers.
    api.reply('GET', '/v1/privacy/me', 200, privacyMe({...accepted, 'analytics': true}));
    await controller.refreshPrivacy();
    await _settle();
    expect(ticks.connects, 1);

    ticks.answer();
    await _settle();
    expect(ticks.isConnected, isTrue);
    expect(ticks.connects, 1);
  });

  test('signed out while connecting: the pending socket is closed', () async {
    final container = await boot(accepted, autoConnect: false);
    expect(ticks.connects, 1);
    expect(ticks.isConnected, isFalse);
    // The session ends (tokens gone) before the handshake answers.
    await container.read(authStorageProvider).clear();
    container.invalidate(authControllerProvider);
    expect(await container.read(authControllerProvider.future), isNull);
    await _settle();
    expect(ticks.disconnects, 1);
  });
}
