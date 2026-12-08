// The sign-in screens (second redesign, Dec 2026): Google first, then email
// (sign in, or "Don't have an account? Sign up"), the agreement asked only
// when an account is made (the email form, or the new-account sheet for a
// new Google account or phone number), and no market calls while signed
// out. Local only; never pushed. Uses the w7m harness (fake API under the
// real controller), or a fake controller where Firebase would be needed.
import 'dart:convert';

import 'package:dio/dio.dart' show DioException;
import 'package:firebase_auth/firebase_auth.dart' show User;
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/market_hours.dart';
import 'package:stockvirtue/core/navigation.dart';
import 'package:stockvirtue/core/response_cache.dart';
import 'package:stockvirtue/data/api_client.dart';
import 'package:stockvirtue/data/auth_storage.dart';
import 'package:stockvirtue/data/models/user.dart';
import 'package:stockvirtue/features/auth/auth_controller.dart';
import 'package:stockvirtue/features/auth/screens/email_verify_screen.dart';
import 'package:stockvirtue/features/auth/screens/login_screen.dart';
import 'package:stockvirtue/features/auth/screens/otp_screen.dart';
import 'package:stockvirtue/features/auth/screens/phone_screen.dart';
import 'package:stockvirtue/features/auth/widgets/auth_ui.dart';
import 'package:stockvirtue/features/market/company_directory_sync.dart';
import 'package:stockvirtue/features/market/market_calendar_loader.dart';

import '../w7m/fakes.dart';
import '../w7m/harness.dart';

const _tick =
    'Tick the box to confirm you are 18 or older and agree to the privacy notice.';
const _sheetLine = 'You’re new to StockVirtue. One step and you’re in.';

AppUser _user() => AppUser.fromJson(
  userJson(
    privacyBlock(
      accepted: '2026-11-05',
      current: '2026-11-05',
      needsNotice: false,
    ),
  ),
);

/// The controller without Firebase: Google and phone do what a test says.
class _FakeAuth extends AuthController {
  Future<void> Function(_FakeAuth self)? google;
  final calls = <String>[];
  bool? analyticsChosen;

  @override
  Future<AppUser?> build() async => null;

  /// As the real one does when the server answers 428 for a new account.
  Never holdNew(String method) {
    ref.read(pendingSignUpProvider.notifier).hold(method);
    throw SignUpConsentNeeded(method);
  }

  void signInNow() => state = AsyncData<AppUser?>(_user());

  @override
  Future<void> signInWithGoogle() async {
    calls.add('google');
    await google!(this);
  }

  @override
  Future<String> sendFirebaseOtp(String phone) async {
    calls.add('send $phone');
    return 'v1';
  }

  @override
  Future<void> verifyFirebaseOtp(String verificationId, String code) async {
    calls.add('code $code');
    holdNew('phone');
  }

  @override
  Future<void> finishSignUp({required bool analytics}) async {
    calls.add('finish');
    analyticsChosen = analytics;
    ref.read(pendingSignUpProvider.notifier).clear();
    signInNow();
  }

  @override
  Future<void> cancelSignUp() async {
    calls.add('cancel');
    ref.read(pendingSignUpProvider.notifier).clear();
  }
}

/// A Firebase user, as Google or phone sign-in hands one over.
class _FirebaseUser implements User {
  @override
  Future<String?> getIdToken([bool forceRefresh = false]) async => 'id-token';

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Last extends LastSignInNotifier {
  _Last(this.value);
  final String? value;

  @override
  Future<String?> build() async => value;
}

/// The response cache, in memory.
class _MemoryCache extends ResponseCache {
  _MemoryCache() : super(const FlutterSecureStorage());
  final values = <String, Object>{};

  @override
  Future<void> write(String key, Object value) async =>
      values[key] = jsonDecode(jsonEncode(value)) as Object;

  @override
  Future<T?> read<T>(String key) async => values[key] as T?;
}

Future<FakeApi> _open(
  WidgetTester tester, {
  bool phoneOn = false,
  _FakeAuth? auth,
  String? last,
  Widget home = const LoginScreen(),
}) async {
  phone(tester, width: 430, height: 1600);
  final api = FakeApi()
    ..reply('GET', '/auth/config', 200, {
      'emailPasswordEnabled': true,
      'googleEnabled': true,
      'mobileOtpEnabled': phoneOn,
    })
    ..reply('GET', '/v1/privacy', 200, publicPrivacy());
  final container = makeContainer(
    api,
    signedIn: false,
    overrides: <Override>[
      if (auth != null) authControllerProvider.overrideWith(() => auth),
      if (last != null) lastSignInProvider.overrideWith(() => _Last(last)),
    ],
  );
  addTearDown(container.dispose);
  await pumpApp(tester, container, home: home);
  await tester.pump(const Duration(seconds: 2)); // the entrance
  return api;
}

/// The email sign-in form, opened from the first view.
Future<FakeApi> _openEmail(WidgetTester tester) async {
  final api = await _open(tester);
  await tester.tap(find.text('Continue with email'));
  await _settle(tester);
  return api;
}

Finder get _signInButton => find.widgetWithText(FilledButton, 'Sign in');
Finder get _createButton => find.widgetWithText(FilledButton, 'Create account');

Future<void> _settle(WidgetTester tester) async {
  await settleCalls(tester);
  await tester.pump(const Duration(milliseconds: 300));
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('the first view', () {
    testWidgets('Google first, then email; no fields and nothing to tick', (
      tester,
    ) async {
      await _open(tester);
      final google = find.text('Continue with Google');
      final email = find.text('Continue with email');
      expect(google, findsOneWidget);
      expect(email, findsOneWidget);
      expect(tester.getCenter(google).dy, lessThan(tester.getCenter(email).dy));
      expect(find.text('Continue with phone number'), findsNothing);
      expect(find.byType(TextField), findsNothing);
      expect(find.byType(Checkbox), findsNothing);
      expect(find.text('Don’t have an account?'), findsOneWidget);
      expect(find.text('Sign up'), findsOneWidget);
      expect(find.text('Welcome'), findsOneWidget);
      expect(find.text('Last used'), findsNothing);
    });

    testWidgets('phone on: third, and it opens with nothing to tick', (
      tester,
    ) async {
      await _open(tester, phoneOn: true);
      final phoneButton = find.text('Continue with phone number');
      expect(phoneButton, findsOneWidget);
      expect(
        tester.getCenter(find.text('Continue with email')).dy,
        lessThan(tester.getCenter(phoneButton).dy),
      );
      await tester.tap(phoneButton);
      await _settle(tester);
      expect(find.byType(PhoneScreen), findsOneWidget);
    });

    testWidgets('"Last used" marks the way this phone signed in', (
      tester,
    ) async {
      await _open(tester, last: 'email');
      expect(find.text('Welcome back'), findsOneWidget);
      expect(find.text('Last used'), findsOneWidget);
      final tag = tester.getRect(find.text('Last used'));
      final button = tester.getRect(
        find.ancestor(
          of: find.text('Continue with email'),
          matching: find.byType(OutlinedButton),
        ),
      );
      expect(
        tag.center.dy,
        closeTo(button.top, 8),
        reason: 'on the email button\'s top edge',
      );
      expect(tag.left, greaterThan(button.center.dx), reason: 'at its end');
      expect(tag.right, lessThan(button.right));
      // The label keeps the button's whole width: one line.
      expect(
        tester.getSize(find.text('Continue with email')).height,
        lessThan(30),
      );
    });

    testWidgets('"Remove animations": a still screen that settles', (
      tester,
    ) async {
      tester.platformDispatcher.accessibilityFeaturesTestValue =
          const FakeAccessibilityFeatures(disableAnimations: true);
      addTearDown(
        tester.platformDispatcher.clearAccessibilityFeaturesTestValue,
      );
      await _open(tester);
      // Would time out if the backdrop still looped.
      await tester.pumpAndSettle();
      expect(find.text('Continue with Google'), findsOneWidget);
    });
  });

  group('email sign-in', () {
    testWidgets(
      'email and password, the email field focused, nothing to tick',
      (tester) async {
        await _openEmail(tester);
        expect(find.text('Sign in with email'), findsOneWidget);
        expect(find.byType(TextField), findsNWidgets(2));
        expect(find.byType(Checkbox), findsNothing);
        expect(find.text('Forgot password?'), findsOneWidget);
        expect(find.text('Don’t have an account?'), findsOneWidget);
        final email = tester.widget<TextField>(find.byType(TextField).at(0));
        expect(email.focusNode!.hasFocus, isTrue);
      },
    );

    testWidgets('empty fields: a message under each, nothing sent', (
      tester,
    ) async {
      final api = await _openEmail(tester);
      await tester.tap(_signInButton);
      await _settle(tester);
      expect(find.text('Enter your email address.'), findsOneWidget);
      expect(find.text('Enter your password.'), findsOneWidget);
      expect(api.count('POST', '/auth/email/login'), 0);

      // Typing clears that field's message only.
      await tester.enterText(find.byType(TextField).at(0), 'a');
      await tester.pump();
      expect(find.text('Enter your email address.'), findsNothing);
      expect(find.text('Enter your password.'), findsOneWidget);
    });

    testWidgets('a bad email and a short password are named', (tester) async {
      final api = await _openEmail(tester);
      await tester.enterText(find.byType(TextField).at(0), 'trader@sv');
      await tester.enterText(find.byType(TextField).at(1), '12345');
      await tester.tap(_signInButton);
      await _settle(tester);
      expect(find.text('Enter a valid email address.'), findsOneWidget);
      expect(
        find.text('Password must be at least 6 characters.'),
        findsOneWidget,
      );
      expect(api.count('POST', '/auth/email/login'), 0);
    });

    testWidgets('signing in sends the trimmed email, and asks nothing', (
      tester,
    ) async {
      final api = await _openEmail(tester);
      api.reply('POST', '/auth/email/login', 200, {
        'requiresVerification': true,
      });
      await tester.enterText(find.byType(TextField).at(0), ' me@sv.test ');
      await tester.enterText(find.byType(TextField).at(1), 'secret-123');
      await tester.tap(_signInButton);
      await _settle(tester);
      expect(find.text(_tick), findsNothing);
      expect(api.to('POST', '/auth/email/login').single.body, {
        'email': 'me@sv.test',
        'password': 'secret-123',
      });
      expect(api.count('GET', '/v1/privacy'), 0);
      expect(find.byType(EmailVerifyScreen), findsOneWidget);
    });

    testWidgets('the keyboard: Next to the password, Done signs in', (
      tester,
    ) async {
      final api = await _openEmail(tester);
      api.reply('POST', '/auth/email/login', 200, {
        'requiresVerification': true,
      });
      await tester.enterText(find.byType(TextField).at(0), 'me@sv.test');
      await tester.testTextInput.receiveAction(TextInputAction.next);
      await tester.pump();
      final password = tester.widget<TextField>(find.byType(TextField).at(1));
      expect(password.focusNode!.hasFocus, isTrue);
      await tester.enterText(find.byType(TextField).at(1), 'secret-123');
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await _settle(tester);
      expect(api.count('POST', '/auth/email/login'), 1);
    });

    testWidgets('back, by the arrow or the phone\'s Back: the ways in again', (
      tester,
    ) async {
      await _openEmail(tester);
      await tester.tap(find.byTooltip('Other ways to sign in'));
      await _settle(tester);
      expect(find.text('Continue with Google'), findsOneWidget);
      expect(find.byType(TextField), findsNothing);

      await tester.tap(find.text('Continue with email'));
      await _settle(tester);
      expect(find.byType(TextField), findsNWidgets(2));
      await tester.binding.handlePopRoute();
      await _settle(tester);
      expect(find.text('Continue with Google'), findsOneWidget);
      expect(find.byType(LoginScreen), findsOneWidget);
    });

    testWidgets('a mistyped domain: "Did you mean …?" fixes it in a tap', (
      tester,
    ) async {
      await _openEmail(tester);
      await tester.enterText(find.byType(TextField).at(0), 'me@gmial.com');
      await tester.pump();
      expect(
        find.text('Did you mean me@gmail.com?'),
        findsNothing,
        reason: 'not while typing',
      );
      // Leaving the field checks it.
      await tester.tap(find.byType(TextField).at(1));
      await tester.pump();
      expect(find.text('Did you mean me@gmail.com?'), findsOneWidget);
      await tester.tap(find.text('Did you mean me@gmail.com?'));
      await tester.pump();
      expect(find.text('Did you mean me@gmail.com?'), findsNothing);
      final email = tester.widget<TextField>(find.byType(TextField).at(0));
      expect(email.controller!.text, 'me@gmail.com');
    });
  });

  group('email sign-up', () {
    testWidgets('the boxes are on this form only; Done without the tick '
        'points at it', (tester) async {
      final api = await _open(tester);
      await tester.tap(find.text('Sign up'));
      await _settle(tester);
      expect(find.text('Create your account'), findsOneWidget);
      expect(find.byType(Checkbox), findsNWidgets(2));
      expect(find.text('Already have an account?'), findsOneWidget);
      await tester.enterText(find.byType(TextField).at(0), 'new@sv.test');
      await tester.enterText(find.byType(TextField).at(1), 'secret-123');
      await tester.testTextInput.receiveAction(TextInputAction.done);
      await _settle(tester);
      expect(find.text(_tick), findsOneWidget);
      expect(api.count('POST', '/auth/email/register'), 0);

      // Ticking clears it.
      await tester.tap(find.byType(Checkbox).first);
      await tester.pump();
      expect(find.text(_tick), findsNothing);
    });

    testWidgets('analytics ticked goes with the agreement, once', (
      tester,
    ) async {
      final api = await _open(tester);
      api.reply('POST', '/auth/email/register', 201, {'message': 'Code sent'});
      await tester.tap(find.text('Sign up'));
      await _settle(tester);
      await tester.enterText(find.byType(TextField).at(0), 'new@sv.test');
      await tester.enterText(find.byType(TextField).at(1), 'secret-123');
      await tester.tap(find.byType(Checkbox).first);
      await tester.tap(find.byType(Checkbox).at(1));
      await tester.pump();
      await tester.tap(_createButton);
      await _settle(tester);
      expect(api.to('POST', '/auth/email/register').single.body['consent'], {
        'noticeVersion': '2026-11',
        'adult': true,
        'analytics': true,
      });
      expect(find.byType(EmailVerifyScreen), findsOneWidget);
    });

    testWidgets('the referral code behind its link, kept, and sent', (
      tester,
    ) async {
      final api = await _open(tester);
      api.reply('POST', '/auth/email/register', 201, {'message': 'Code sent'});
      await tester.tap(find.text('Sign up'));
      await _settle(tester);
      expect(find.text('Referral code (optional)'), findsNothing);
      await tester.tap(find.text('Have a referral code?'));
      await _settle(tester);
      expect(find.text('Referral code (optional)'), findsOneWidget);
      final referral = find.byType(TextField).at(2);
      expect(tester.widget<TextField>(referral).focusNode!.hasFocus, isTrue);
      await tester.enterText(referral, 'sv-ab12cd');
      await tester.pump();
      expect(find.text('SV-AB12CD'), findsOneWidget);

      // Not on the sign-in form; back again on the sign-up one.
      await tester.tap(find.widgetWithText(TextButton, 'Sign in'));
      await _settle(tester);
      expect(find.text('Referral code (optional)'), findsNothing);
      expect(find.text('Forgot password?'), findsOneWidget);
      await tester.tap(find.text('Sign up'));
      await _settle(tester);
      expect(find.text('SV-AB12CD'), findsOneWidget);

      await tester.enterText(find.byType(TextField).at(0), 'new@sv.test');
      await tester.enterText(find.byType(TextField).at(1), 'secret-123');
      await tester.tap(find.byType(Checkbox).first);
      await tester.pump();
      await tester.tap(_createButton);
      await _settle(tester);
      expect(
        api.to('POST', '/auth/email/register').single.body['email'],
        'new@sv.test',
      );
      expect(find.byType(EmailVerifyScreen), findsOneWidget);
      final container = ProviderScope.containerOf(
        tester.element(find.byType(EmailVerifyScreen)),
      );
      expect(
        container.read(authControllerProvider.notifier).pendingReferralCode,
        'SV-AB12CD',
      );
    });

    testWidgets('the strength meter speaks plainly', (tester) async {
      await _open(tester);
      await tester.tap(find.text('Sign up'));
      await _settle(tester);
      expect(find.text('At least 6 characters'), findsOneWidget);
      for (final (typed, said) in [
        ('abc', 'At least 6 characters'),
        ('abcdef', 'Weak: add a number or symbol'),
        ('abcde1', 'Fair'),
        ('abcde1!', 'Good'),
        ('Abcdefgh1!', 'Strong'),
      ]) {
        await tester.enterText(find.byType(TextField).at(1), typed);
        await tester.pump();
        expect(find.text(said), findsOneWidget, reason: typed);
      }
    });
  });

  group('Google', () {
    testWidgets('a new account: the sheet asks once, then creates it', (
      tester,
    ) async {
      final auth = _FakeAuth()..google = (self) async => self.holdNew('google');
      await _open(tester, auth: auth);
      await tester.tap(find.text('Continue with Google'));
      await _settle(tester);
      expect(find.text(_sheetLine), findsOneWidget);
      expect(find.text('Create your account'), findsOneWidget);

      // Without the tick: told why, nothing made.
      await tester.tap(_createButton);
      await tester.pump();
      expect(find.text(_tick), findsOneWidget);
      expect(auth.calls, ['google']);

      await tester.tap(find.byType(Checkbox).first);
      await tester.tap(find.byType(Checkbox).at(1));
      await tester.pump();
      expect(find.text(_tick), findsNothing);
      await tester.tap(_createButton);
      await _settle(tester);
      expect(auth.calls, ['google', 'finish']);
      expect(auth.analyticsChosen, isTrue);
      expect(find.text(_sheetLine), findsNothing);
    });

    testWidgets('a new account, Cancel: the held sign-in is dropped', (
      tester,
    ) async {
      final auth = _FakeAuth()..google = (self) async => self.holdNew('google');
      await _open(tester, auth: auth);
      await tester.tap(find.text('Continue with Google'));
      await _settle(tester);
      await tester.tap(find.text('Cancel'));
      await _settle(tester);
      expect(auth.calls, ['google', 'cancel']);
      expect(find.text(_sheetLine), findsNothing);
      expect(find.byType(AuthErrorNote), findsNothing);
      // Ready to try again.
      await tester.tap(find.text('Continue with Google'));
      await _settle(tester);
      expect(find.text(_sheetLine), findsOneWidget);
      await tester.tap(find.text('Cancel'));
      await _settle(tester);
      expect(auth.calls, ['google', 'cancel', 'google', 'cancel']);
    });

    testWidgets('closing Google\'s picker says nothing', (tester) async {
      final auth = _FakeAuth()
        ..google = (_) async => throw const SignInCancelled();
      await _open(tester, auth: auth);
      await tester.tap(find.text('Continue with Google'));
      await _settle(tester);
      expect(find.text('Sign-in cancelled.'), findsNothing);
      expect(find.text(_sheetLine), findsNothing);
      expect(auth.calls, ['google']);
    });

    testWidgets('a failure shows the reason under the buttons', (tester) async {
      final auth = _FakeAuth()
        ..google = (_) async => throw StateError('Google is unavailable.');
      await _open(tester, auth: auth);
      await tester.tap(find.text('Continue with Google'));
      await _settle(tester);
      expect(find.textContaining('Google is unavailable.'), findsOneWidget);
    });
  });

  group('phone', () {
    Future<_FakeAuth> codeScreen(WidgetTester tester) async {
      final auth = _FakeAuth();
      await _open(
        tester,
        auth: auth,
        home: const Scaffold(body: Center(child: Text('Start'))),
      );
      rootNavigatorKey.currentState!.push(
        MaterialPageRoute<void>(builder: (_) => const PhoneScreen()),
      );
      await _settle(tester);
      await tester.enterText(find.byType(TextField), '98765 43210');
      await tester.tap(find.text('Send OTP'));
      await _settle(tester);
      expect(find.byType(OtpScreen), findsOneWidget);
      expect(auth.calls, ['send +919876543210']);
      return auth;
    }

    testWidgets('a new number: the sheet over the code screen, then the app', (
      tester,
    ) async {
      final auth = await codeScreen(tester);
      await tester.enterText(find.byType(TextField), '123456');
      await tester.tap(find.text('Verify & continue'));
      await _settle(tester);
      expect(find.text(_sheetLine), findsOneWidget);
      expect(find.text('Sign-in cancelled.'), findsNothing);
      await tester.tap(find.byType(Checkbox).first);
      await tester.pump();
      await tester.tap(_createButton);
      await _settle(tester);
      await tester.pump(const Duration(milliseconds: 400));
      expect(auth.calls, ['send +919876543210', 'code 123456', 'finish']);
      expect(auth.analyticsChosen, isFalse);
      expect(find.byType(OtpScreen), findsNothing);
      expect(find.byType(PhoneScreen), findsNothing);
      expect(find.text('Start'), findsOneWidget);
    });

    testWidgets('a new number, Cancel: back on the code screen', (
      tester,
    ) async {
      final auth = await codeScreen(tester);
      await tester.enterText(find.byType(TextField), '123456');
      await tester.tap(find.text('Verify & continue'));
      await _settle(tester);
      await tester.tap(find.text('Cancel'));
      await _settle(tester);
      expect(auth.calls.last, 'cancel');
      expect(find.byType(OtpScreen), findsOneWidget);
      expect(find.text(_sheetLine), findsNothing);
    });

    testWidgets('Android signs in by itself: both screens close', (
      tester,
    ) async {
      final auth = await codeScreen(tester);
      auth.signInNow();
      await _settle(tester);
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(OtpScreen), findsNothing);
      expect(find.byType(PhoneScreen), findsNothing);
      expect(find.text('Start'), findsOneWidget);
    });
  });

  group('held sign-ups (the controller)', () {
    Map<String, dynamic> loginAnswer() => {
      ...fakeTokens().toJson(),
      'user': userJson(
        privacyBlock(
          accepted: '2026-11',
          current: '2026-11',
          needsNotice: false,
        ),
      ),
    };

    Future<(FakeApi, ProviderContainer, AuthController)> signedOut() async {
      final api = FakeApi()..reply('GET', '/v1/privacy', 200, publicPrivacy());
      final container = makeContainer(api, signedIn: false);
      addTearDown(container.dispose);
      expect(await container.read(authControllerProvider.future), isNull);
      return (api, container, container.read(authControllerProvider.notifier));
    }

    /// The server makes no new account without an agreement (strict mode).
    void strict(FakeApi api) {
      api.on(
        'POST',
        '/auth/firebase/login',
        (s) => s.body.containsKey('consent')
            ? (200, loginAnswer())
            : (428, consentRequired()),
      );
    }

    List<Object?> logins(FakeApi api) =>
        api.to('POST', '/auth/firebase/login').map((s) => s.body).toList();

    Future<void> google(AuthController c) =>
        c.completeFirebaseSignIn(_FirebaseUser(), method: 'google');

    test('an existing account: signed in, nothing asked or sent', () async {
      final (api, container, controller) = await signedOut();
      api.reply('POST', '/auth/firebase/login', 200, loginAnswer());
      await google(controller);
      expect(container.read(authControllerProvider).value, isNotNull);
      expect(logins(api), [
        {'idToken': 'id-token'},
      ]);
      expect(api.count('GET', '/v1/privacy'), 0);
      expect(container.read(pendingSignUpProvider), isNull);
    });

    test('a new account: held, then made with the agreement and the '
        'analytics choice', () async {
      final (api, container, controller) = await signedOut();
      strict(api);
      await expectLater(
        google(controller),
        throwsA(
          isA<SignUpConsentNeeded>().having(
            (e) => e.method,
            'method',
            'google',
          ),
        ),
      );
      expect(container.read(pendingSignUpProvider), 'google');
      expect(container.read(authControllerProvider).value, isNull);
      expect(container.read(consentRefusalProvider), isNull);

      await controller.finishSignUp(analytics: true);
      expect(logins(api), [
        {'idToken': 'id-token'},
        {
          'idToken': 'id-token',
          'consent': {
            'noticeVersion': '2026-11',
            'adult': true,
            'analytics': true,
          },
        },
      ]);
      expect(container.read(pendingSignUpProvider), isNull);
      expect(container.read(authControllerProvider).value, isNotNull);
    });

    test('analytics left unticked is not sent', () async {
      final (api, _, controller) = await signedOut();
      strict(api);
      await expectLater(
        google(controller),
        throwsA(isA<SignUpConsentNeeded>()),
      );
      await controller.finishSignUp(analytics: false);
      expect(logins(api).last, {
        'idToken': 'id-token',
        'consent': {'noticeVersion': '2026-11', 'adult': true},
      });
    });

    test('backing out drops the held sign-in', () async {
      final (api, container, controller) = await signedOut();
      strict(api);
      await expectLater(
        google(controller),
        throwsA(isA<SignUpConsentNeeded>()),
      );
      await controller.cancelSignUp();
      expect(container.read(pendingSignUpProvider), isNull);
      await expectLater(
        controller.finishSignUp(analytics: false),
        throwsA(isA<StateError>()),
      );
      expect(logins(api), hasLength(1));
    });

    test('the notice can\'t be read: nothing sent, still held', () async {
      final (api, container, controller) = await signedOut();
      strict(api);
      await expectLater(
        google(controller),
        throwsA(isA<SignUpConsentNeeded>()),
      );
      api.on('GET', '/v1/privacy', (_) => throw StateError('offline'));
      await expectLater(
        controller.finishSignUp(analytics: false),
        throwsA(isA<StateError>()),
      );
      expect(logins(api), hasLength(1));
      expect(container.read(pendingSignUpProvider), 'google');
    });

    test('the notice changed meanwhile (409): still held, and the next try '
        'reads it afresh', () async {
      final (api, container, controller) = await signedOut();
      var posts = 0;
      api.on('POST', '/auth/firebase/login', (_) {
        posts++;
        return switch (posts) {
          1 => (428, consentRequired()),
          2 => (409, outdated('2026-11-05')),
          _ => (200, loginAnswer()),
        };
      });
      await expectLater(
        google(controller),
        throwsA(isA<SignUpConsentNeeded>()),
      );
      await expectLater(
        controller.finishSignUp(analytics: false),
        throwsA(isA<DioException>()),
      );
      expect(container.read(pendingSignUpProvider), 'google');
      api.reply(
        'GET',
        '/v1/privacy',
        200,
        publicPrivacy(version: '2026-11-05'),
      );
      await controller.finishSignUp(analytics: false);
      expect(logins(api).last, {
        'idToken': 'id-token',
        'consent': {'noticeVersion': '2026-11-05', 'adult': true},
      });
      expect(container.read(authControllerProvider).value, isNotNull);
    });

    test(
      'ticked on the email form first: Google sends that agreement',
      () async {
        final (api, container, controller) = await signedOut();
        strict(api);
        controller.consentGiven = true;
        await google(controller);
        expect(logins(api), hasLength(1));
        expect((logins(api).single as Map)['consent'], isNotNull);
        expect(container.read(pendingSignUpProvider), isNull);
      },
    );

    test('any other refusal is not held', () async {
      final (api, container, controller) = await signedOut();
      api.reply(
        'POST',
        '/auth/firebase/login',
        403,
        errorBody(403, 'This account is blocked.', 'blocked'),
      );
      await expectLater(google(controller), throwsA(isA<DioException>()));
      expect(container.read(pendingSignUpProvider), isNull);
    });
  });

  group('market calls', () {
    tearDown(resetMarketCalendar);

    Future<(FakeApi, ProviderContainer)> boot(Map<String, dynamic>? me) async {
      final api = FakeApi();
      if (me != null) api.reply('GET', '/auth/me', 200, me);
      final container = ProviderContainer(
        overrides: [
          authStorageProvider.overrideWithValue(
            MemoryStorage(me == null ? null : fakeTokens()),
          ),
          responseCacheProvider.overrideWithValue(_MemoryCache()),
        ],
      );
      addTearDown(container.dispose);
      container.read(apiClientProvider).dio.httpClientAdapter = api;
      await container.read(authControllerProvider.future);
      container.read(marketCalendarLifecycleProvider);
      await container.read(companyDirectorySyncProvider.future);
      final loader = container.read(marketCalendarLoaderProvider);
      if (loader.started) await loader.start();
      return (api, container);
    }

    int marketCalls(FakeApi api) =>
        api.seen.where((s) => s.path.contains('/market/')).length;

    // Plain tests: Dio's answers arrive without pumping.
    test('signed out: none, and nothing else either', () async {
      final (api, _) = await boot(null);
      expect(marketCalls(api), 0);
      expect(api.seen, isEmpty);
    });

    test('signed in, the privacy notice still to accept: none', () async {
      final (api, _) = await boot(userJson(privacyBlock()));
      expect(api.count('GET', '/auth/me'), 1);
      expect(marketCalls(api), 0);
    });

    test('signed in: the calendar, the status and the names', () async {
      final (api, _) = await boot(
        userJson(
          privacyBlock(
            accepted: '2026-11-05',
            current: '2026-11-05',
            needsNotice: false,
          ),
        ),
      );
      expect(api.count('GET', '/v1/market/calendar'), 1);
      expect(api.count('GET', '/v1/market/status'), 1);
      expect(api.count('GET', '/market/company-names'), 1);
    });
  });
}
