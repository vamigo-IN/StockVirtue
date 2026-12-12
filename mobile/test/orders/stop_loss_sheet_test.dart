import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stockvirtue/core/preferences.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/data/models/order.dart';
import 'package:stockvirtue/data/models/tick.dart';
import 'package:stockvirtue/features/notifications/notifications_provider.dart';
import 'package:stockvirtue/features/orders/orders_repository.dart';
import 'package:stockvirtue/features/orders/widgets/trade_sheet.dart';
import 'package:stockvirtue/features/ticks/ticks_providers.dart';

/// Records what the ticket sends; the order comes back pending.
class _Orders extends OrdersRepository {
  _Orders() : super(Dio());
  final placed = <Map<String, Object?>>[];

  @override
  Future<OrderRecord> place({
    required String symbol,
    required String exchange,
    required OrderSide side,
    required int quantity,
    OrderType type = OrderType.market,
    OrderProduct product = OrderProduct.delivery,
    double? limitPrice,
    double? triggerPrice,
    double? trailAmount,
  }) async {
    placed.add({
      'side': side,
      'type': type,
      'product': product,
      'quantity': quantity,
      'triggerPrice': triggerPrice,
      'limitPrice': limitPrice,
    });
    return OrderRecord.fromJson({
      'id': 'o1',
      'symbol': symbol,
      'tradingsymbol': '$symbol-EQ',
      'symboltoken': '2885',
      'exchange': exchange,
      'side': side == OrderSide.buy ? 'BUY' : 'SELL',
      'type': 'STOP_LOSS',
      'product':
          product == OrderProduct.intraday ? 'INTRADAY' : 'DELIVERY',
      'quantity': quantity,
      'triggerPrice': triggerPrice,
      'status': 'PENDING',
      'createdAt': DateTime.utc(2026, 12, 8, 5).toIso8601String(),
    });
  }
}

class _NoTicks extends LatestTicks {
  @override
  Map<String, Tick> build() => {};
}

class _Inbox extends NotificationsNotifier {
  @override
  Future<List<AppNotification>> build() async => [];

  @override
  Future<void> push({
    required AppNotificationKind kind,
    required String title,
    required String body,
  }) async {}
}

/// The ticket for RELIANCE at ₹1,300, holding [owned] bought at [avg].
Future<void> _open(
  WidgetTester tester, {
  OrderSide side = OrderSide.sell,
  OrderProduct? product,
  bool lock = false,
  OrderType? type,
  double? avg = 1_200,
  int owned = 10,
  _Orders? orders,
}) async {
  tester.view.physicalSize = const Size(390, 1600);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        prefsProvider.overrideWithValue(const AppPreferences()),
        latestTicksProvider.overrideWith(_NoTicks.new),
        ordersRepositoryProvider.overrideWithValue(orders ?? _Orders()),
        notificationsProvider.overrideWith(_Inbox.new),
      ],
      child: MaterialApp(
        theme: buildDarkTheme(),
        home: Scaffold(
          body: Builder(
            builder: (context) => Center(
              child: FilledButton(
                onPressed: () => showTradeSheet(
                  context,
                  side: side,
                  symbol: 'RELIANCE',
                  exchange: 'NSE',
                  symboltoken: '2885',
                  referencePrice: 1_300,
                  ownedQuantity: owned,
                  walletBalance: 1_000_000,
                  initialQuantity: owned > 0 ? owned : null,
                  contract: avg == null
                      ? const TradeContract()
                      : const TradeContract().withPosition(
                          avgPrice: avg,
                          margin: 0,
                          leveraged: false,
                        ),
                  product: product,
                  lockProduct: lock,
                  initialType: type,
                ),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

Finder _field(String label) => find.byWidgetPredicate(
      (w) => w is TextField && w.decoration?.labelText == label,
    );

String _text(WidgetTester tester, String label) =>
    tester.widget<TextField>(_field(label)).controller!.text;

FilledButton _cta(WidgetTester tester) => tester.widget<FilledButton>(
      find.ancestor(
        of: find.textContaining('SL trigger'),
        matching: find.byType(FilledButton),
      ),
    );

ButtonSegment<OrderProduct> _segment(WidgetTester tester, OrderProduct p) =>
    tester
        .widget<SegmentedButton<OrderProduct>>(
          find.byType(SegmentedButton<OrderProduct>),
        )
        .segments
        .firstWhere((s) => s.value == p);

void main() {
  testWidgets('a holding’s stop-loss opens 5% below the price, ready to place',
      (tester) async {
    await _open(tester, type: OrderType.stopLoss);
    expect(_text(tester, 'Trigger price'), '1235.00');
    expect(
      find.text('If the price falls to ₹1,235.00 (5.0% below now), it sells '
          'at market.'),
      findsOneWidget,
    );
    expect(_cta(tester).onPressed, isNotNull);
  });

  testWidgets('quick picks set the level, on the tick', (tester) async {
    await _open(tester, type: OrderType.stopLoss);
    await tester.tap(find.text('−2%'));
    await tester.pump();
    expect(_text(tester, 'Trigger price'), '1274.00');
    await tester.tap(find.text('−10%'));
    await tester.pump();
    expect(_text(tester, 'Trigger price'), '1170.00');
    // In profit: a stop at the buy price can't turn it into a loss.
    await tester.tap(find.textContaining('At buy price'));
    await tester.pump();
    expect(_text(tester, 'Trigger price'), '1200.00');
  });

  testWidgets('no buy-price pick while the holding is at a loss',
      (tester) async {
    await _open(tester, type: OrderType.stopLoss, avg: 1_400);
    expect(find.textContaining('At buy price'), findsNothing);
  });

  testWidgets('a trigger at or above the price is held back, with why',
      (tester) async {
    await _open(tester, type: OrderType.stopLoss);
    await tester.enterText(_field('Trigger price'), '1310');
    await tester.pump();
    expect(
      find.textContaining('must be below the price now (₹1,300.00)'),
      findsOneWidget,
    );
    expect(_cta(tester).onPressed, isNull);
    await tester.enterText(_field('Trigger price'), '1290');
    await tester.pump();
    expect(find.textContaining('must be below the price now'), findsNothing);
    expect(_cta(tester).onPressed, isNotNull);
  });

  testWidgets('switching to Stop-loss moves an untouched trigger off the price',
      (tester) async {
    await _open(tester);
    await tester.tap(find.text('Stop-loss'));
    await tester.pumpAndSettle();
    expect(_text(tester, 'Trigger price'), '1235.00');
    // One the person typed stays put.
    await tester.enterText(_field('Trigger price'), '1250');
    await tester.tap(find.text('Market'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Stop-loss'));
    await tester.pumpAndSettle();
    expect(_text(tester, 'Trigger price'), '1250');
  });

  testWidgets('a stop-loss limit starts with its limit at the trigger',
      (tester) async {
    await _open(tester);
    await tester.tap(find.text('SL-Limit'));
    await tester.pumpAndSettle();
    expect(_text(tester, 'Trigger price'), '1235.00');
    expect(_text(tester, 'Limit price'), '1235.00');
    await tester.enterText(_field('Limit price'), '1240');
    await tester.pump();
    expect(
      find.textContaining('limit price must be at or below the trigger'),
      findsOneWidget,
    );
  });

  testWidgets('a buy stop sits above the price and says what it is for',
      (tester) async {
    await _open(
      tester,
      side: OrderSide.buy,
      type: OrderType.stopLoss,
      owned: 0,
      avg: null,
    );
    expect(_text(tester, 'Trigger price'), '1365.00');
    expect(find.text('+5%'), findsOneWidget);
    expect(
      find.textContaining('To protect shares you hold, place a sell '
          'stop-loss instead.'),
      findsOneWidget,
    );
  });

  testWidgets('an Intraday holding sells as Intraday, and only as Intraday',
      (tester) async {
    final orders = _Orders();
    await _open(
      tester,
      type: OrderType.stopLoss,
      product: OrderProduct.intraday,
      lock: true,
      orders: orders,
    );
    expect(_segment(tester, OrderProduct.intraday).enabled, isTrue);
    expect(_segment(tester, OrderProduct.delivery).enabled, isFalse);

    await tester.tap(find.textContaining('SL trigger'));
    await tester.pumpAndSettle();
    expect(orders.placed, [
      {
        'side': OrderSide.sell,
        'type': OrderType.stopLoss,
        'product': OrderProduct.intraday,
        'quantity': 10,
        'triggerPrice': 1235.0,
        'limitPrice': null,
      },
    ]);
  });

  testWidgets('a fresh order keeps the default product, either one',
      (tester) async {
    await _open(tester, side: OrderSide.buy, owned: 0, avg: null);
    expect(_segment(tester, OrderProduct.delivery).enabled, isTrue);
    expect(_segment(tester, OrderProduct.intraday).enabled, isTrue);
  });
}
