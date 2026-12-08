// W7-M (M7.7): the sign-up agreement. _consent() reads the current notice
// afresh, retries once, and otherwise sends no payload (never a constant);
// a 428 consent_required or 409 notice_outdated unticks the sign-in box,
// shows the server's words and lets the notice be read again. Local only.
import 'dart:async';

import 'package:dio/dio.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/features/auth/auth_controller.dart';
import 'package:stockvirtue/features/auth/screens/login_screen.dart';

import 'fakes.dart';
import 'harness.dart';

const _authConfig = {
  'emailPasswordEnabled': true,
  'googleEnabled': true,
  'mobileOtpEnabled': false,
};

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  Future<(FakeApi, ProviderContainer, AuthController)> signedOut({
    bool ticked = true,
  }) async {
    final api = FakeApi()
      ..reply('POST', '/auth/email/register', 201, {'message': 'Code sent'});
    final container = makeContainer(api, signedIn: false);
    addTearDown(container.dispose);
    expect(await container.read(authControllerProvider.future), isNull);
    final controller = container.read(authControllerProvider.notifier)
      ..consentGiven = ticked;
    return (api, container, controller);
  }

  Map<String, dynamic> registered(FakeApi api) =>
      api.to('POST', '/auth/email/register').single.body;

  test('ticked: the current version, read now', () async {
    final (api, _, controller) = await signedOut();
    api.reply('GET', '/v1/privacy', 200, publicPrivacy(version: '2026-11-05'));
    await controller.registerWithEmail('new@sv.test', 'secret-123');
    expect(registered(api)['consent'], {'noticeVersion': '2026-11-05', 'adult': true});
    expect(api.count('GET', '/v1/privacy'), 1);
  });

  test('a failed read is tried once more', () async {
    final (api, _, controller) = await signedOut();
    var reads = 0;
    api.on('GET', '/v1/privacy', (_) {
      reads++;
      if (reads == 1) throw StateError('offline');
      return (200, publicPrivacy(version: '2026-11-05'));
    });
    await controller.registerWithEmail('new@sv.test', 'secret-123');
    expect(api.count('GET', '/v1/privacy'), 2);
    expect(registered(api)['consent'], {'noticeVersion': '2026-11-05', 'adult': true});
  });

  test('two failed reads: no consent payload, and the sign-up still goes', () async {
    final (api, _, controller) = await signedOut();
    api.on('GET', '/v1/privacy', (_) => throw StateError('offline'));
    await controller.registerWithEmail('new@sv.test', 'secret-123');
    expect(api.count('GET', '/v1/privacy'), 2);
    expect(registered(api).containsKey('consent'), isFalse);
    expect(registered(api)['email'], 'new@sv.test');
  });

  test('a server that names no version: no payload (never a made-up one)', () async {
    final (api, _, controller) = await signedOut();
    api.reply('GET', '/v1/privacy', 200, {'legalName': 'Vamigo Media (OPC) Pvt. Ltd.'});
    await controller.registerWithEmail('new@sv.test', 'secret-123');
    expect(registered(api).containsKey('consent'), isFalse);
  });

  test('unticked: nothing read, nothing sent', () async {
    final (api, _, controller) = await signedOut(ticked: false);
    await controller.registerWithEmail('new@sv.test', 'secret-123');
    expect(api.count('GET', '/v1/privacy'), 0);
    expect(registered(api).containsKey('consent'), isFalse);
  });

  test('428 consent_required: the agreement is dropped and the screen told', () async {
    final (api, container, controller) = await signedOut();
    api
      ..reply('GET', '/v1/privacy', 200, publicPrivacy())
      ..reply('POST', '/auth/email/register', 428, consentRequired());
    await expectLater(
      controller.registerWithEmail('new@sv.test', 'secret-123'),
      throwsA(isA<DioException>()),
    );
    expect(controller.consentGiven, isFalse);
    expect(container.read(consentRefusalProvider)?.message, consentRequiredMessage);
  });

  test('409 notice_outdated at sign-up: the same', () async {
    final (api, container, controller) = await signedOut();
    api
      ..reply('GET', '/v1/privacy', 200, publicPrivacy())
      ..reply('POST', '/auth/email/register', 409, outdated('2026-11-05'));
    await expectLater(
      controller.registerWithEmail('new@sv.test', 'secret-123'),
      throwsA(isA<DioException>()),
    );
    expect(controller.consentGiven, isFalse);
    expect(container.read(consentRefusalProvider)?.message, outdatedMessage);
  });

  test('another 409 (the email is taken) is not a refusal of the agreement',
      () async {
    final (api, container, controller) = await signedOut();
    api
      ..reply('GET', '/v1/privacy', 200, publicPrivacy())
      ..reply('POST', '/auth/email/register', 409,
          errorBody(409, 'That email is already registered.', 'email_taken'));
    await expectLater(
      controller.registerWithEmail('new@sv.test', 'secret-123'),
      throwsA(isA<DioException>()),
    );
    expect(controller.consentGiven, isTrue);
    expect(container.read(consentRefusalProvider), isNull);
  });

  testWidgets('a notice read slower than 8 s, twice: no payload after 16 s',
      (tester) async {
    final api = FakeApi()
      ..reply('POST', '/auth/email/register', 201, {'message': 'Code sent'});
    final never = Completer<(int, Object?)>();
    api.on('GET', '/v1/privacy', (_) => never.future);
    final container = makeContainer(api, signedIn: false);
    addTearDown(container.dispose);
    final controller = container.read(authControllerProvider.notifier)
      ..consentGiven = true;
    await tester.pump();

    var done = false;
    final signUp = controller
        .registerWithEmail('new@sv.test', 'secret-123')
        .whenComplete(() => done = true);
    await tester.pump(const Duration(seconds: 7));
    expect(api.count('GET', '/v1/privacy'), 1);
    expect(api.count('POST', '/auth/email/register'), 0);
    await tester.pump(const Duration(seconds: 2)); // 9 s: the second try
    expect(api.count('GET', '/v1/privacy'), 2);
    await tester.pump(const Duration(seconds: 8)); // 17 s: given up
    for (var i = 0; i < 4; i++) {
      await tester.pump(const Duration(milliseconds: 50));
    }
    expect(done, isTrue);
    await signUp;
    expect(registered(api).containsKey('consent'), isFalse);
    never.complete((200, publicPrivacy()));
    await tester.pump(const Duration(seconds: 1));
  });

  testWidgets(
      'the sign-in screen: a 428 unticks the box and shows why; ticking again clears it',
      (tester) async {
    phone(tester, width: 430, height: 1400);
    final api = FakeApi()
      ..reply('GET', '/auth/config', 200, _authConfig)
      ..reply('GET', '/v1/privacy', 200, publicPrivacy())
      ..reply('POST', '/auth/email/register', 428, consentRequired());
    final container = makeContainer(api, signedIn: false);
    addTearDown(container.dispose);
    await pumpApp(tester, container, home: const LoginScreen());
    await tester.pump(const Duration(seconds: 2)); // the entrance

    await tester.tap(find.text('Sign up'));
    await tester.pump(const Duration(milliseconds: 300));
    await tester.enterText(find.byType(TextField).at(0), 'new@sv.test');
    await tester.enterText(find.byType(TextField).at(1), 'secret-123');
    await tester.tap(find.byType(Checkbox).first);
    await tester.pump();
    final controller = container.read(authControllerProvider.notifier);
    expect(controller.consentGiven, isTrue);

    await tester.tap(find.text('Create account'));
    await settleCalls(tester);
    await tester.pump(const Duration(milliseconds: 300));

    expect(tester.widget<Checkbox>(find.byType(Checkbox).first).value, isFalse);
    expect(find.text(consentRequiredMessage), findsOneWidget);
    expect(controller.consentGiven, isFalse);
    expect(api.to('POST', '/auth/email/register').single.body['consent'],
        {'noticeVersion': '2026-11', 'adult': true});

    // No silent retry: the person ticks again, informed.
    await tester.tap(find.byType(Checkbox).first);
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text(consentRequiredMessage), findsNothing);
    expect(controller.consentGiven, isTrue);
    expect(api.count('POST', '/auth/email/register'), 1);

    // Sending again reads the notice afresh (a newer one now).
    api.reply('GET', '/v1/privacy', 200, publicPrivacy(version: '2026-11-05'));
    await tester.tap(find.text('Create account'));
    await settleCalls(tester);
    await tester.pump(const Duration(milliseconds: 300));
    expect(api.count('GET', '/v1/privacy'), 2);
    expect(api.to('POST', '/auth/email/register')[1].body['consent'],
        {'noticeVersion': '2026-11-05', 'adult': true});
  });
}
