// W7-M (M7.7): the notice screen's two modes, the analytics box per
// analyticsReask, what accepting sends, and 409 notice_outdated. Real
// AuthController, repository and API client on a fake API. Local only.
import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/features/privacy/screens/privacy_notice_screen.dart';

import 'fakes.dart';
import 'harness.dart';

const _analyticsLabel =
    'Optional: help improve the app by sharing which screens I use (Google '
    'Analytics for Firebase). Never my trades or my identity.';
const _updatedAgree =
    'I am 18 or older, and I agree to the updated privacy notice and the terms of use.';
const _firstAgree =
    'I am 18 or older, and I agree to the privacy notice and the terms of use.';

CheckboxListTile _tile(WidgetTester tester, String title) =>
    tester.widget<CheckboxListTile>(
      find.ancestor(
        of: find.text(title),
        matching: find.byType(CheckboxListTile),
      ),
    );

Future<void> _tap(WidgetTester tester, Finder f) async {
  await tester.ensureVisible(f);
  await tester.pump();
  await tester.tap(f);
  await tester.pump();
}

/// The account behind the notice screen, and the fake API answering for it.
Future<FakeApi> _show(
  WidgetTester tester,
  Map<String, dynamic> privacy, {
  Map<String, dynamic>? acceptAnswer,
}) async {
  phone(tester);
  final api = FakeApi()
    ..reply('GET', '/auth/me', 200, userJson(privacy))
    ..reply(
      'POST',
      '/v1/privacy/me/consent',
      200,
      acceptAnswer ??
          privacyMe(privacyBlock(
            accepted: privacy['currentNoticeVersion'] as String,
            current: privacy['currentNoticeVersion'] as String,
            needsNotice: false,
            analytics: privacy['analytics'] as bool,
          )),
    );
  final container = makeContainer(api);
  addTearDown(container.dispose);
  await pumpApp(tester, container);
  expect(find.byType(PrivacyNoticeScreen), findsOneWidget);
  return api;
}

void main() {
  test('noticeDate is the day in India', () {
    expect(noticeDate(DateTime.utc(2027, 9, 14, 4, 30)), '14 September 2027');
    // The seed's materialAt: midnight in India on 3 November.
    expect(noticeDate(DateTime.utc(2026, 11, 2, 18, 30)), '3 November 2026');
    expect(noticeDate(DateTime.utc(2026, 11, 2, 18, 29)), '2 November 2026');
  });

  testWidgets('first time: the short notice, box unticked, no prefill sent',
      (tester) async {
    final api = await _show(
      tester,
      privacyBlock(
        accepted: null,
        current: '2026-11',
        analyticsReask: true,
        summary: null,
        updatedAt: '2026-11-02T18:30:00.000Z',
      ),
    );
    expect(find.text('Your privacy'), findsOneWidget);
    expect(find.text('We updated our privacy notice'), findsNothing);
    expect(find.text(_firstAgree), findsOneWidget);
    expect(_tile(tester, _analyticsLabel).value, isFalse);
    expect(find.text('You had allowed this before.'), findsNothing);
    // The five points make this mode longer: the last link is below the fold.
    await tester.scrollUntilVisible(
      find.text('Ask for a copy of your data'),
      200,
      scrollable: find.byType(Scrollable).first,
    );
    expect(find.text('Ask for a copy of your data'), findsOneWidget);

    await _tap(tester, find.text(_firstAgree));
    await _tap(tester, find.text('Agree and continue'));
    await settleCalls(tester);

    final sent = api.to('POST', '/v1/privacy/me/consent').single.body;
    expect(sent, {'noticeVersion': '2026-11', 'adult': true, 'analytics': false});
    expect(api.count('GET', '/v1/privacy'), 0,
        reason: 'the version comes from what the screen drew, not a fetch');
    expect(find.text('The app'), findsOneWidget);
  });

  testWidgets(
      'updated, analytics unchanged: date, summary, box set to the current choice, prefill sent',
      (tester) async {
    final api = await _show(
      tester,
      privacyBlock(analytics: true, analyticsReask: false),
    );
    expect(find.text('We updated our privacy notice'), findsOneWidget);
    expect(
      find.text('On 5 November 2026 we changed our privacy notice.'),
      findsOneWidget,
    );
    expect(find.text('What changed: $enSummary'), findsOneWidget);
    expect(find.text(hiSummary), findsNothing, reason: 'Hindi opens on a tap');
    expect(find.text(_updatedAgree), findsOneWidget);
    expect(_tile(tester, _analyticsLabel).value, isTrue);
    expect(find.text('You had allowed this before.'), findsNothing);
    expect(find.text('Your privacy'), findsNothing);
    expect(find.text('Full privacy notice'), findsOneWidget);
    expect(find.text('Ask for a copy of your data'), findsOneWidget);

    await _tap(tester, find.text(_updatedAgree));
    await _tap(tester, find.text('Agree and continue'));
    await settleCalls(tester);

    final sent = api.to('POST', '/v1/privacy/me/consent').single.body;
    expect(sent, {
      'noticeVersion': '2026-11-05',
      'adult': true,
      'analytics': true,
      'analyticsPrefilled': true,
    });
    expect(api.count('GET', '/v1/privacy'), 0);
    expect(find.text('The app'), findsOneWidget);
  });

  testWidgets('updated, box prefilled and unticked by the person: a withdrawal',
      (tester) async {
    final api = await _show(
      tester,
      privacyBlock(analytics: true, analyticsReask: false),
    );
    await _tap(tester, find.text(_analyticsLabel));
    expect(_tile(tester, _analyticsLabel).value, isFalse);
    await _tap(tester, find.text(_updatedAgree));
    await _tap(tester, find.text('Agree and continue'));
    await settleCalls(tester);
    expect(api.to('POST', '/v1/privacy/me/consent').single.body, {
      'noticeVersion': '2026-11-05',
      'adult': true,
      'analytics': false,
      'analyticsPrefilled': true,
    });
  });

  testWidgets('updated, analytics off and unchanged: prefilled false is sent',
      (tester) async {
    final api = await _show(
      tester,
      privacyBlock(analytics: false, analyticsReask: false),
    );
    expect(_tile(tester, _analyticsLabel).value, isFalse);
    expect(find.text('You had allowed this before.'), findsNothing);
    await _tap(tester, find.text(_updatedAgree));
    await _tap(tester, find.text('Agree and continue'));
    await settleCalls(tester);
    expect(api.to('POST', '/v1/privacy/me/consent').single.body, {
      'noticeVersion': '2026-11-05',
      'adult': true,
      'analytics': false,
      'analyticsPrefilled': false,
    });
  });

  testWidgets(
      'updated, the change concerns analytics: unticked, "You had allowed this before.", no prefill',
      (tester) async {
    final api = await _show(
      tester,
      privacyBlock(analytics: true, analyticsReask: true),
    );
    expect(_tile(tester, _analyticsLabel).value, isFalse);
    expect(find.text('You had allowed this before.'), findsOneWidget);
    await _tap(tester, find.text(_analyticsLabel));
    await _tap(tester, find.text(_updatedAgree));
    await _tap(tester, find.text('Agree and continue'));
    await settleCalls(tester);
    expect(api.to('POST', '/v1/privacy/me/consent').single.body, {
      'noticeVersion': '2026-11-05',
      'adult': true,
      'analytics': true,
    });
  });

  testWidgets('an older server (no analyticsReask): never prefilled', (tester) async {
    final block = privacyBlock(analytics: true)
      ..remove('analyticsReask')
      ..remove('noticeUpdatedAt')
      ..remove('noticeChangeSummary');
    final api = await _show(tester, block);
    expect(find.text('We updated our privacy notice'), findsOneWidget);
    expect(find.textContaining('we changed our privacy notice'), findsNothing,
        reason: 'no date to show');
    expect(find.textContaining('What changed'), findsNothing);
    expect(_tile(tester, _analyticsLabel).value, isFalse);
    await _tap(tester, find.text(_updatedAgree));
    await _tap(tester, find.text('Agree and continue'));
    await settleCalls(tester);
    final sent = api.to('POST', '/v1/privacy/me/consent').single.body;
    expect(sent.containsKey('analyticsPrefilled'), isFalse);
  });

  testWidgets('the Hindi summary opens under हिंदी में पढ़ें', (tester) async {
    await _show(tester, privacyBlock(analytics: true));
    // Two: the summary's own (first) and the link to the Hindi notice.
    expect(find.text('हिंदी में पढ़ें'), findsNWidgets(2));
    await _tap(tester, find.text('हिंदी में पढ़ें').first);
    expect(find.text(hiSummary), findsOneWidget);
    await _tap(tester, find.text('हिंदी में पढ़ें').first);
    expect(find.text(hiSummary), findsNothing);
  });

  testWidgets('the 18+ box is required', (tester) async {
    final api = await _show(tester, privacyBlock());
    await _tap(tester, find.text('Agree and continue'));
    expect(
      find.text('Tick the first box to confirm you are 18 or older.'),
      findsOneWidget,
    );
    expect(api.count('POST', '/v1/privacy/me/consent'), 0);
  });

  testWidgets(
      '409 notice_outdated: refresh, redraw with the new summary and box, then accept the new version',
      (tester) async {
    const newer = '2026-11-05.2';
    const newerEn = 'We now share app analytics with a second provider.';
    var posts = 0;
    final api = await _show(
      tester,
      privacyBlock(analytics: true, analyticsReask: false),
    );
    api
      ..on('POST', '/v1/privacy/me/consent', (_) {
        posts++;
        return posts == 1
            ? (409, outdated(newer))
            : (
                200,
                privacyMe(privacyBlock(
                  accepted: newer,
                  current: newer,
                  needsNotice: false,
                  analytics: true,
                )),
              );
      })
      ..reply(
        'GET',
        '/v1/privacy/me',
        200,
        privacyMe(privacyBlock(
          current: newer,
          analytics: true,
          analyticsReask: true,
          updatedAt: '2026-11-05T07:27:24.571Z',
          summary: {'en': newerEn, 'hi': 'अब हम ऐप एनालिटिक्स दूसरे प्रदाता के साथ भी साझा करते हैं।'},
        )),
      );

    await _tap(tester, find.text(_updatedAgree));
    await _tap(tester, find.text('Agree and continue'));
    await settleCalls(tester);

    expect(api.count('GET', '/v1/privacy/me'), 1, reason: 'refreshPrivacy()');
    expect(find.text(outdatedMessage), findsOneWidget);
    expect(find.text('What changed: $newerEn'), findsOneWidget);
    expect(find.text('What changed: $enSummary'), findsNothing);
    // The newer version asks about analytics afresh.
    expect(_tile(tester, _analyticsLabel).value, isFalse);
    expect(find.text('You had allowed this before.'), findsOneWidget);
    expect(_tile(tester, _updatedAgree).value, isFalse,
        reason: 'they agree again, to what they now read');
    expect(find.byType(PrivacyNoticeScreen), findsOneWidget);

    await _tap(tester, find.text(_updatedAgree));
    await _tap(tester, find.text('Agree and continue'));
    await settleCalls(tester);
    final second = api.to('POST', '/v1/privacy/me/consent')[1].body;
    expect(second, {'noticeVersion': newer, 'adult': true, 'analytics': false});
    expect(api.count('GET', '/v1/privacy'), 0);
    expect(find.text('The app'), findsOneWidget);
  });

  testWidgets(
      '409 on the same version (analytics now asked afresh): the box is redrawn unticked, no prefill on the retry',
      (tester) async {
    var posts = 0;
    final api = await _show(
      tester,
      privacyBlock(analytics: true, analyticsReask: false),
    );
    api
      ..on('POST', '/v1/privacy/me/consent', (_) {
        posts++;
        return posts == 1
            ? (409, outdated('2026-11-05'))
            : (
                200,
                privacyMe(privacyBlock(
                  accepted: '2026-11-05',
                  current: '2026-11-05',
                  needsNotice: false,
                  analytics: false,
                )),
              );
      })
      ..reply(
        'GET',
        '/v1/privacy/me',
        200,
        privacyMe(privacyBlock(analytics: true, analyticsReask: true)),
      );
    expect(_tile(tester, _analyticsLabel).value, isTrue);

    await _tap(tester, find.text(_updatedAgree));
    await _tap(tester, find.text('Agree and continue'));
    await settleCalls(tester);

    expect(api.to('POST', '/v1/privacy/me/consent').single.body['analyticsPrefilled'],
        isTrue);
    expect(find.text(outdatedMessage), findsOneWidget);
    expect(find.text('What changed: $enSummary'), findsOneWidget,
        reason: 'the same version, so the same summary');
    expect(_tile(tester, _analyticsLabel).value, isFalse);
    expect(find.text('You had allowed this before.'), findsOneWidget);
    expect(_tile(tester, _updatedAgree).value, isFalse);

    await _tap(tester, find.text(_updatedAgree));
    await _tap(tester, find.text('Agree and continue'));
    await settleCalls(tester);
    expect(api.to('POST', '/v1/privacy/me/consent')[1].body,
        {'noticeVersion': '2026-11-05', 'adult': true, 'analytics': false});
    expect(find.text('The app'), findsOneWidget);
  });

  testWidgets('no current version from the server: read it again, send nothing',
      (tester) async {
    final block = privacyBlock(analytics: true)..remove('currentNoticeVersion');
    phone(tester);
    final api = FakeApi()
      ..reply('GET', '/auth/me', 200, userJson(block))
      ..reply('GET', '/v1/privacy/me', 200, privacyMe(block));
    final container = makeContainer(api);
    addTearDown(container.dispose);
    await pumpApp(tester, container);
    await _tap(tester, find.text(_updatedAgree));
    await _tap(tester, find.text('Agree and continue'));
    await settleCalls(tester);
    expect(api.count('POST', '/v1/privacy/me/consent'), 0);
    expect(api.count('GET', '/v1/privacy/me'), 1);
    expect(find.text('Something went wrong. Please try again.'), findsOneWidget);
  });
}
