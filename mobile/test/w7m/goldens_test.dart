// W7-M (M7.7): golden PNGs of the notice screen's modes, for a person to look
// at, written into the scratch folder (never the repo). Local only: never
// staged or committed. Runs only with --update-goldens:
//   flutter test --no-pub --update-goldens test/w7m/goldens_test.dart
// Real AuthController, repository and API client on the fake API; the app's
// own themes, with Inter, the Material icons and (for the Hindi summary) a
// Devanagari fallback, as a phone's system font would give.
import 'dart:io';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/features/privacy/screens/privacy_notice_screen.dart';

import 'fakes.dart';
import 'harness.dart';

const _out =
    'C:/Users/t20in/AppData/Local/Temp/claude/73a54db374b10e14/ad19e199-2259-45e9-a5ff-71dec2734645/scratchpad/redesign/checks/W7/m77/goldens/';

const _updatedAgree =
    'I am 18 or older, and I agree to the updated privacy notice and the terms of use.';

/// A summary at the API's 280-character limit, in both languages.
const _longEn =
    'We now use Google Analytics 4 on the website to count visits, and we '
    'added the grievance officer’s phone number. Your trades and your '
    'identity are never shared. The full notice explains each purpose, who '
    'receives the data and how long we keep it.';
const _longHi =
    'अब हम वेबसाइट पर विज़िट गिनने के लिए Google Analytics 4 का इस्तेमाल '
    'करते हैं, और हमने शिकायत अधिकारी का फ़ोन नंबर जोड़ा है। आपके ट्रेड और '
    'आपकी पहचान कभी साझा नहीं की जाती। पूरी सूचना हर उद्देश्य, डेटा पाने '
    'वालों और उसे कितने समय रखते हैं, यह बताती है।';

Future<ByteData> _font(String path) async =>
    ByteData.sublistView(File(path).readAsBytesSync());

Future<void> _loadFonts() async {
  final inter = FontLoader('Inter');
  for (final w in ['Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold']) {
    inter.addFont(_font('D:/Projects/StockVirtue/mobile/assets/fonts/Inter-$w.ttf'));
  }
  await inter.load();
  await (FontLoader('MaterialIcons')
        ..addFont(_font(
          'C:/flutter/bin/cache/artifacts/material_fonts/materialicons-regular.otf',
        )))
      .load();
  await (FontLoader('Mangal')
        ..addFont(_font('C:/Windows/Fonts/mangal.ttf'))
        ..addFont(_font('C:/Windows/Fonts/mangalb.ttf')))
      .load();
}

const _fallback = ['Mangal'];

/// [style] with the Devanagari fallback in its text style. The app's button
/// themes build their own text style, so the text theme's doesn't reach them.
ButtonStyle? _withFallback(ButtonStyle? style) {
  final text = style?.textStyle;
  if (style == null || text == null) return style;
  return style.copyWith(
    textStyle: WidgetStateProperty.resolveWith(
      (states) => text.resolve(states)?.copyWith(fontFamilyFallback: _fallback),
    ),
  );
}

/// The app's theme, with a Devanagari fallback everywhere (a phone's system
/// font gives every text one).
ThemeData _theme(ThemeData t) => t.copyWith(
      textTheme: t.textTheme.apply(fontFamilyFallback: _fallback),
      textButtonTheme:
          TextButtonThemeData(style: _withFallback(t.textButtonTheme.style)),
      filledButtonTheme:
          FilledButtonThemeData(style: _withFallback(t.filledButtonTheme.style)),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: _withFallback(t.outlinedButtonTheme.style),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: _withFallback(t.elevatedButtonTheme.style),
      ),
    );

/// The notice screen for an account with [privacy], on a 390-wide phone
/// [height] tall, at 2x.
Future<FakeApi> _show(
  WidgetTester tester,
  Map<String, dynamic> privacy, {
  double height = 1000,
  bool light = false,
}) async {
  tester.view.physicalSize = Size(390 * 2, height * 2);
  tester.view.devicePixelRatio = 2;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final api = FakeApi()..reply('GET', '/auth/me', 200, userJson(privacy));
  final container = makeContainer(api);
  addTearDown(container.dispose);
  await pumpApp(
    tester,
    container,
    theme: _theme(light ? buildLightTheme() : buildDarkTheme()),
  );
  expect(find.byType(PrivacyNoticeScreen), findsOneWidget);
  return api;
}

Future<void> _shot(String name) => expectLater(
      find.byType(PrivacyNoticeScreen),
      matchesGoldenFile('$name.png'),
    );

Future<void> _tap(WidgetTester tester, Finder f) async {
  await tester.ensureVisible(f);
  await tester.pump();
  await tester.tap(f);
  await tester.pump();
}

void main() {
  final skip = !autoUpdateGoldenFiles;

  setUpAll(() async {
    if (skip) return;
    await _loadFonts();
    goldenFileComparator = LocalFileComparator(Uri.file('${_out}goldens_test.dart'));
  });

  final firstTime = privacyBlock(
    accepted: null,
    current: '2026-11',
    analyticsReask: true,
    summary: null,
    updatedAt: '2026-11-02T18:30:00.000Z',
  );

  testWidgets('first time, dark', skip: skip, (tester) async {
    await _show(tester, firstTime, height: 1240);
    await _shot('01_first_time_dark');
  });

  testWidgets('updated, analytics kept (box set to the current choice), dark',
      skip: skip, (tester) async {
    await _show(tester, privacyBlock(analytics: true, analyticsReask: false));
    await _shot('02_updated_kept_dark');
  });

  testWidgets('updated, analytics asked afresh, dark', skip: skip,
      (tester) async {
    await _show(tester, privacyBlock(analytics: true, analyticsReask: true));
    await _shot('03_updated_reask_dark');
  });

  testWidgets('updated, 280-character summary with the Hindi opened, dark',
      skip: skip, (tester) async {
    await _show(
      tester,
      privacyBlock(
        analytics: true,
        analyticsReask: false,
        updatedAt: '2027-09-14T04:30:00.000Z',
        summary: {'en': _longEn, 'hi': _longHi},
      ),
      height: 1240,
    );
    await _tap(tester, find.text('हिंदी में पढ़ें').first);
    await _shot('04_updated_long_hindi_open_dark');
  });

  testWidgets('updated, analytics kept, light', skip: skip, (tester) async {
    await _show(
      tester,
      privacyBlock(analytics: true, analyticsReask: false),
      light: true,
    );
    await _shot('05_updated_kept_light');
  });

  testWidgets('first time, light', skip: skip, (tester) async {
    await _show(tester, firstTime, height: 1240, light: true);
    await _shot('06_first_time_light');
  });

  testWidgets('updated, what a 390x844 phone shows first, dark', skip: skip,
      (tester) async {
    await _show(
      tester,
      privacyBlock(
        analytics: true,
        analyticsReask: false,
        updatedAt: '2027-09-14T04:30:00.000Z',
        summary: {'en': _longEn, 'hi': _longHi},
      ),
      height: 844,
    );
    await _shot('07_updated_fold_390x844_dark');
  });

  testWidgets('after a 409 notice_outdated: the newer notice, redrawn, dark',
      skip: skip, (tester) async {
    const newer = '2026-11-05.2';
    final api = await _show(
      tester,
      privacyBlock(analytics: true, analyticsReask: false),
      height: 1100,
    );
    api
      ..reply('POST', '/v1/privacy/me/consent', 409, outdated(newer))
      ..reply(
        'GET',
        '/v1/privacy/me',
        200,
        privacyMe(privacyBlock(
          current: newer,
          analytics: true,
          analyticsReask: true,
          updatedAt: '2026-11-05T07:27:24.571Z',
          summary: {
            'en': 'We now share app analytics with a second provider.',
            'hi': 'अब हम ऐप एनालिटिक्स दूसरे प्रदाता के साथ भी साझा करते हैं।',
          },
        )),
      );
    await _tap(tester, find.text(_updatedAgree));
    await _tap(tester, find.text('Agree and continue'));
    await settleCalls(tester);
    await tester.ensureVisible(find.text('Agree and continue'));
    await tester.pump();
    await _shot('08_after_409_redrawn_dark');
  });

  testWidgets('updated, an older server (no date, summary or analyticsReask)',
      skip: skip, (tester) async {
    final block = privacyBlock(analytics: true)
      ..remove('analyticsReask')
      ..remove('noticeUpdatedAt')
      ..remove('noticeChangeSummary');
    await _show(tester, block);
    await _shot('09_updated_older_server_dark');
  });
}
