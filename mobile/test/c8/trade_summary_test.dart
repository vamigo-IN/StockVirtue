// Daily trade summary channels (round 8, stream C): Settings › Daily trade
// summary (Email / In app), the inbox item and the Daily summary screen.
// Local only: never staged or committed.
//   flutter test --no-pub test/c8/trade_summary_test.dart
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/preferences.dart';
import 'package:stockvirtue/data/api_client.dart';
import 'package:stockvirtue/data/auth_storage.dart';
import 'package:stockvirtue/features/auth/auth_controller.dart';
import 'package:stockvirtue/features/notifications/notifications_provider.dart';
import 'package:stockvirtue/features/notifications/screens/notifications_screen.dart';
import 'package:stockvirtue/features/notifications/screens/trade_summary_screen.dart';
import 'package:stockvirtue/features/notifications/trade_summary.dart';
import 'package:stockvirtue/features/settings/screens/settings_screen.dart';

import '../w7m/fakes.dart';
import '../w7m/harness.dart';

/// The fake API, also keeping each path's last query parameters.
class _Api extends FakeApi {
  final queries = <String, Map<String, dynamic>>{};

  @override
  Future<ResponseBody> fetch(
    RequestOptions o,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) {
    queries[o.path] = Map.of(o.queryParameters);
    return super.fetch(o, requestStream, cancelFuture);
  }
}

/// /auth/me: [inApp] null = the production API (no such field yet).
Map<String, dynamic> me({
  bool email = false,
  bool? inApp,
  String? address = 'w7m@sv.test',
}) =>
    {
      ...userJson(privacyBlock(accepted: '2026-11-05')),
      'email': address,
      'tradeEmailsOptIn': email,
      'tradeSummaryInApp': ?inApp,
    };

/// The server's in-app summary data (numbers), as the inbox returns it.
Map<String, dynamic> summaryData({double? unrealized}) => {
      'date': '2026-12-01',
      'start': '2026-11-30T10:30:00.000Z',
      'end': '2026-12-01T10:30:00.000Z',
      'realizedGross': 100,
      'charges': 15,
      'realizedNet': 85,
      'fills': 2,
      'positions': 2,
      'realizedPositions': 1,
      'winningPositions': 1,
      'unrealized': ?unrealized,
    };

Map<String, dynamic> orderJson({
  required String id,
  required String side,
  required int qty,
  required double price,
  required String filledAt,
  double fees = 0,
  String symbol = 'RELIANCE',
  String? tradingsymbol,
  String exchange = 'NSE',
  Map<String, dynamic>? pnl,
}) =>
    {
      'id': id,
      'symbol': symbol,
      'tradingsymbol': tradingsymbol ?? '$symbol-EQ',
      'symboltoken': '2885',
      'exchange': exchange,
      'side': side,
      'type': 'MARKET',
      'product': 'DELIVERY',
      'origin': 'USER',
      'quantity': qty,
      'limitPrice': null,
      'triggerPrice': null,
      'trailAmount': null,
      'fillPrice': price,
      'notional': price * qty,
      'fees': fees,
      'status': 'FILLED',
      'rejectReason': null,
      'createdAt': filledAt,
      'filledAt': filledAt,
      'pnl': ?pnl,
    };

/// GET /orders/export?format=json for the window: newest first, as the
/// server sends it.
List<Map<String, dynamic>> exportRows() => [
      orderJson(
        id: 'o3',
        side: 'BUY',
        qty: 5,
        price: 3000,
        fees: 3,
        symbol: 'TCS',
        filledAt: '2026-12-01T06:30:00.000Z', // 12:00 IST
      ),
      orderJson(
        id: 'o2',
        side: 'SELL',
        qty: 10,
        price: 1310,
        fees: 12,
        filledAt: '2026-12-01T06:00:00.000Z', // 11:30 IST
        pnl: {
          'closedQuantity': 10,
          'entryPrice': 1300,
          'realizedGross': 100,
          'charges': 12,
          'realizedNet': 88,
        },
      ),
      orderJson(
        id: 'o1',
        side: 'BUY',
        qty: 1,
        price: 160000,
        symbol: 'GOLDM',
        tradingsymbol: 'GOLDM04DEC26FUT',
        exchange: 'MCX',
        filledAt: '2026-11-30T15:30:00.000Z', // Mon 21:00 IST
      ),
    ];

Future<ProviderContainer> boot(
  WidgetTester tester,
  FakeApi api, {
  required Widget home,
  double height = 1400,
}) async {
  phone(tester, height: height);
  // Signed in, on [api]. Failures stay failures (no automatic retry), so a
  // screen's own "Try again" is what is tested.
  final container = ProviderContainer(
    overrides: [
      authStorageProvider.overrideWithValue(MemoryStorage(fakeTokens())),
      prefsProvider.overrideWithValue(const AppPreferences()),
    ],
    retry: (_, _) => null,
  );
  container.read(apiClientProvider).dio.httpClientAdapter = api;
  await pumpApp(tester, container, home: home);
  await settleCalls(tester);
  return container;
}

/// Scrolls [key]'s widget into view, then taps it and lets the calls run.
Future<void> tapKey(WidgetTester tester, String key) async {
  final target = find.byKey(Key(key));
  await tester.ensureVisible(target);
  await tester.pump();
  await tester.tap(target);
  await settleCalls(tester);
}

Future<void> tearDownApp(WidgetTester tester, ProviderContainer c) async {
  await tester.pumpWidget(const SizedBox());
  c.dispose();
}

SwitchListTile switchOf(WidgetTester tester, String key) =>
    tester.widget<SwitchListTile>(find.byKey(Key(key)));

/// A server that keeps the two channels and answers with both, as stream C's
/// API does.
void preferencesServer(FakeApi api, Map<String, bool> state) =>
    api.on('PATCH', '/notifications/preferences', (r) {
      for (final e in r.body.entries) {
        state[e.key] = e.value as bool;
      }
      return (200, state);
    });

void main() {
  group('Settings › Daily trade summary', () {
    testWidgets('both switches, off by default; each saves its own channel', (
      tester,
    ) async {
      final api = _Api()..reply('GET', '/auth/me', 200, me(inApp: false));
      final state = {'tradeEmails': false, 'tradeSummaryInApp': false};
      preferencesServer(api, state);
      final c = await boot(tester, api, home: const SettingsScreen());

      expect(find.text('Daily trade summary'), findsOneWidget);
      expect(
        find.text(
          'One summary after the market closes on days you trade: every '
          'trade, realized P&L, charges and net.',
        ),
        findsOneWidget,
      );
      expect(switchOf(tester, 'summary-email').value, isFalse);
      expect(switchOf(tester, 'summary-in-app').value, isFalse);
      expect(find.text('In app'), findsOneWidget);
      expect(
        find.text('To w7m@sv.test. Referral and security emails are always sent.'),
        findsOneWidget,
      );

      await tapKey(tester, 'summary-in-app');
      expect(
        api.to('PATCH', '/notifications/preferences').last.body,
        {'tradeSummaryInApp': true},
      );
      expect(switchOf(tester, 'summary-in-app').value, isTrue);
      expect(switchOf(tester, 'summary-email').value, isFalse);
      expect(c.read(authControllerProvider).value!.tradeSummaryInApp, isTrue);

      await tapKey(tester, 'summary-email');
      expect(
        api.to('PATCH', '/notifications/preferences').last.body,
        {'tradeEmails': true},
      );
      expect(switchOf(tester, 'summary-email').value, isTrue);
      expect(c.read(authControllerProvider).value!.tradeEmailsOptIn, isTrue);

      // One place to change it: the old "Email" section's toggle is gone.
      expect(find.text('Daily trade summary email'), findsNothing);
      await tearDownApp(tester, c);
    });

    testWidgets(
        'on the production API (no in-app field) only Email shows, and it '
        'sends what 1.4.x sent', (tester) async {
      final api = _Api()..reply('GET', '/auth/me', 200, me());
      // The old server's answer: the email value only.
      api.on('PATCH', '/notifications/preferences', (r) {
        return (200, {'tradeEmails': r.body['tradeEmails']});
      });
      final c = await boot(tester, api, home: const SettingsScreen());

      expect(c.read(authControllerProvider).value!.tradeSummaryInApp, isNull);
      expect(find.byKey(const Key('summary-email')), findsOneWidget);
      expect(find.byKey(const Key('summary-in-app')), findsNothing);
      expect(find.text('In app'), findsNothing);

      await tapKey(tester, 'summary-email');
      expect(
        api.to('PATCH', '/notifications/preferences').single.body,
        {'tradeEmails': true},
      );
      expect(switchOf(tester, 'summary-email').value, isTrue);
      expect(c.read(authControllerProvider).value!.tradeSummaryInApp, isNull);
      await tearDownApp(tester, c);
    });

    testWidgets('without an email address the Email switch waits for one', (
      tester,
    ) async {
      final api = _Api()
        ..reply('GET', '/auth/me', 200, me(inApp: false, address: null));
      final c = await boot(tester, api, home: const SettingsScreen());
      expect(switchOf(tester, 'summary-email').onChanged, isNull);
      expect(
        find.text('Add an email address to your profile to get it by email.'),
        findsOneWidget,
      );
      // In app needs no address.
      expect(switchOf(tester, 'summary-in-app').onChanged, isNotNull);
      await tearDownApp(tester, c);
    });

    testWidgets('a failed save says so and leaves the switch off', (
      tester,
    ) async {
      final api = _Api()
        ..reply('GET', '/auth/me', 200, me(inApp: false))
        ..reply(
          'PATCH',
          '/notifications/preferences',
          500,
          {'statusCode': 500, 'message': 'Internal server error'},
        );
      final c = await boot(tester, api, home: const SettingsScreen());
      await tapKey(tester, 'summary-in-app');
      expect(
        find.text('Could not update the daily trade summary'),
        findsOneWidget,
      );
      expect(switchOf(tester, 'summary-in-app').value, isFalse);
      await tearDownApp(tester, c);
    });

    testWidgets('opened from a summary, Settings scrolls to the section', (
      tester,
    ) async {
      final api = _Api()..reply('GET', '/auth/me', 200, me(inApp: false));
      final c = await boot(
        tester,
        api,
        home: const SettingsScreen(focus: SettingsSection.dailyTradeSummary),
        height: 640,
      );
      await tester.pump(const Duration(milliseconds: 400));
      final top = tester.getTopLeft(find.byKey(const Key('summary-email'))).dy;
      expect(top, inInclusiveRange(0, 640));
      await tearDownApp(tester, c);
    });

    testWidgets('without a focus it opens at the top, as before', (
      tester,
    ) async {
      final api = _Api()..reply('GET', '/auth/me', 200, me(inApp: false));
      final c = await boot(
        tester,
        api,
        home: const SettingsScreen(),
        height: 640,
      );
      expect(find.text('Default order type'), findsOneWidget);
      expect(
        tester.getTopLeft(find.text('Default order type')).dy,
        lessThan(200),
      );
      await tearDownApp(tester, c);
    });
  });

  group('the inbox', () {
    Map<String, dynamic> row(String id, String kind, String title, String body,
            [Map<String, dynamic>? data]) =>
        {
          'id': id,
          'kind': kind,
          'title': title,
          'body': body,
          'data': data,
          'read': false,
          'createdAt': '2026-12-01T10:30:05.000Z',
        };

    testWidgets('a daily summary is labelled and opens its screen', (
      tester,
    ) async {
      final api = _Api()
        ..reply('GET', '/auth/me', 200, me(inApp: true))
        ..reply('GET', '/notifications', 200, [
          row('n2', 'trade-summary', 'Your trades on Tue 1 Dec',
              '+₹85.00 net · 2 trades · ₹15.00 charges', summaryData()),
          row('n1', 'order', 'BUY filled — INFY', '10 @ ₹1500.00 (MARKET)',
              {'orderId': 'o9'}),
        ])
        ..reply('POST', '/notifications/read-all', 200, {'ok': true})
        ..reply('GET', '/orders/export', 200, exportRows());
      final c = await boot(tester, api, home: const NotificationsScreen());

      expect(find.text('DAILY SUMMARY'), findsOneWidget);
      expect(find.text('Your trades on Tue 1 Dec'), findsOneWidget);
      expect(
        find.text('+₹85.00 net · 2 trades · ₹15.00 charges'),
        findsOneWidget,
      );
      expect(find.byIcon(Icons.summarize_outlined), findsOneWidget);
      // Other notifications look and behave as before.
      expect(find.text('BUY filled — INFY'), findsOneWidget);
      await tester.tap(find.text('BUY filled — INFY'));
      await settleCalls(tester);
      expect(find.byType(TradeSummaryScreen), findsNothing);

      await tester.tap(find.text('Your trades on Tue 1 Dec'));
      await settleCalls(tester);
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(TradeSummaryScreen), findsOneWidget);
      expect(find.text('Net realized P&L'), findsOneWidget);
      expect(find.text('RELIANCE'), findsOneWidget);
      await tearDownApp(tester, c);
    });

    test('kinds: the server’s trade-summary, and old kinds as before', () {
      expect(kindFromServer('trade-summary'), AppNotificationKind.tradeSummary);
      expect(kindFromServer('order'), AppNotificationKind.orderFilled);
      expect(kindFromServer('reminder'), AppNotificationKind.info);
      final n = AppNotification.fromServer({
        'id': 'n2',
        'kind': 'trade-summary',
        'title': 'T',
        'body': 'B',
        'data': summaryData(),
        'read': true,
        'createdAt': '2026-12-01T10:30:05.000Z',
      });
      expect(n.kind, AppNotificationKind.tradeSummary);
      expect(TradeSummaryNote.tryParse(n.data)!.realizedNet, 85);
      expect(n.copyWith(read: false).data, n.data);
    });
  });

  group('the Daily summary screen', () {
    TradeSummaryNote note({double? unrealized}) =>
        TradeSummaryNote.tryParse(summaryData(unrealized: unrealized))!;

    testWidgets('the server’s split, then the window’s trades', (
      tester,
    ) async {
      final api = _Api()
        ..reply('GET', '/auth/me', 200, me(inApp: true))
        ..reply('GET', '/orders/export', 200, exportRows());
      final c = await boot(
        tester,
        api,
        home: TradeSummaryScreen(note: note()),
      );

      expect(find.text('Your trades on Tue 1 Dec'), findsOneWidget);
      expect(
        find.text(
          'Trades from Mon 30 Nov, 4:00 pm to Tue 1 Dec, 4:00 pm IST',
        ),
        findsOneWidget,
      );
      // core/pnl.dart's rows: gross first, then charges, then net.
      expect(find.text('Realized P&L (before charges)'), findsOneWidget);
      expect(find.text('+₹100.00'), findsOneWidget);
      expect(find.text('Charges & taxes'), findsOneWidget);
      expect(find.text('-₹15.00'), findsOneWidget);
      expect(find.text('Net realized P&L'), findsOneWidget);
      expect(find.text('+₹85.00'), findsOneWidget);
      expect(find.text('Unrealized P&L at the cut-off (open)'), findsNothing);
      expect(find.text('2 trades · 1 position closed'), findsOneWidget);

      // Trades, oldest first, from the export for exactly this window.
      expect(api.queries['/orders/export'], {
        'format': 'json',
        'from': '2026-11-30T10:30:00.000Z',
        'to': '2026-12-01T10:29:59.999Z',
      });
      // Contracts show their readable name (fno_badge.dart prettyContract).
      final gold = tester.getTopLeft(find.text('GOLDM 04 Dec FUT')).dy;
      final reliance = tester.getTopLeft(find.text('RELIANCE')).dy;
      final tcs = tester.getTopLeft(find.text('TCS')).dy;
      expect(gold < reliance && reliance < tcs, isTrue);
      expect(find.text('Mon 30 Nov 21:00 · MCX · Carry forward'), findsOneWidget);
      expect(find.text('11:30 · NSE · Delivery'), findsOneWidget);
      expect(find.text('10 @ ₹1,310.00'), findsOneWidget);
      expect(find.text('charges -₹12.00'), findsOneWidget);
      expect(find.text('Realized +₹100.00 before charges'), findsOneWidget);
      await tearDownApp(tester, c);
    });

    testWidgets('unrealised at the cut-off shows only when the server sent it',
        (tester) async {
      final api = _Api()
        ..reply('GET', '/auth/me', 200, me(inApp: true))
        ..reply('GET', '/orders/export', 200, <Object>[]);
      final c = await boot(
        tester,
        api,
        home: TradeSummaryScreen(note: note(unrealized: -40)),
      );
      expect(find.text('Unrealized P&L at the cut-off (open)'), findsOneWidget);
      expect(find.text('-₹40.00'), findsOneWidget);
      expect(find.text('Net P&L (realized net + unrealized)'), findsOneWidget);
      expect(find.text('+₹45.00'), findsOneWidget);
      expect(find.text('No trades found for this window.'), findsOneWidget);
      await tearDownApp(tester, c);
    });

    testWidgets('the trades can be fetched again after a failure', (
      tester,
    ) async {
      var fail = true;
      final api = _Api()..reply('GET', '/auth/me', 200, me(inApp: true));
      api.on(
        'GET',
        '/orders/export',
        (_) => fail
            ? (500, {'statusCode': 500, 'message': 'Internal server error'})
            : (200, exportRows()),
      );
      final c = await boot(
        tester,
        api,
        home: TradeSummaryScreen(note: note()),
      );
      expect(find.text('RELIANCE'), findsNothing);
      // The totals don't depend on it.
      expect(find.text('+₹85.00'), findsOneWidget);
      fail = false;
      await tester.tap(find.text('Try again'));
      await settleCalls(tester);
      expect(find.text('RELIANCE'), findsOneWidget);
      await tearDownApp(tester, c);
    });

    testWidgets('"Summary settings" opens Settings at the summary’s switches',
        (tester) async {
      final api = _Api()
        ..reply('GET', '/auth/me', 200, me(inApp: true))
        ..reply('GET', '/orders/export', 200, exportRows());
      final c = await boot(
        tester,
        api,
        home: TradeSummaryScreen(note: note()),
        height: 900,
      );
      await tester.scrollUntilVisible(
        find.byKey(const Key('summary-settings')),
        300,
      );
      await tester.pump();
      await tester.tap(find.byKey(const Key('summary-settings')));
      await settleCalls(tester);
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(SettingsScreen), findsOneWidget);
      final top = tester.getTopLeft(find.byKey(const Key('summary-in-app'))).dy;
      expect(top, inInclusiveRange(0, 900));
      await tearDownApp(tester, c);
    });

    test('a push’s data (all strings) reads the same', () {
      final fromPush = TradeSummaryNote.tryParse({
        'kind': 'trade-summary',
        'notificationId': 'n2',
        'date': '2026-12-01',
        'start': '2026-11-30T10:30:00.000Z',
        'end': '2026-12-01T10:30:00.000Z',
        'realizedGross': '100',
        'charges': '15',
        'realizedNet': '85',
        'fills': '2',
        'realizedPositions': '1',
      })!;
      expect(fromPush.realizedGross, 100);
      expect(fromPush.charges, 15);
      expect(fromPush.realizedNet, 85);
      expect(fromPush.fills, 2);
      expect(fromPush.hasUnrealized, isFalse);
      expect(fromPush.dayLabel, 'Tue 1 Dec');
    });

    test('anything that isn’t a summary is refused', () {
      expect(TradeSummaryNote.tryParse(null), isNull);
      expect(TradeSummaryNote.tryParse({'orderId': 'o1'}), isNull);
      expect(
        TradeSummaryNote.tryParse({...summaryData(), 'date': '2026-13-40'}),
        isNull,
      );
      expect(
        TradeSummaryNote.tryParse({...summaryData(), 'charges': 'lots'}),
        isNull,
      );
      expect(
        TradeSummaryNote.tryParse({
          ...summaryData(),
          'end': '2026-11-30T10:30:00.000Z', // not after start
        }),
        isNull,
      );
      // No net from an older payload: gross − charges.
      final noNet = Map.of(summaryData())..remove('realizedNet');
      expect(TradeSummaryNote.tryParse(noNet)!.realizedNet, 85);
    });
  });
}
