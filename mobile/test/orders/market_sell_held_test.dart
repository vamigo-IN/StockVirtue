import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stockvirtue/core/error_mapper.dart';
import 'package:stockvirtue/core/preferences.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/data/models/order.dart';
import 'package:stockvirtue/data/models/tick.dart';
import 'package:stockvirtue/features/notifications/notifications_provider.dart';
import 'package:stockvirtue/features/orders/orders_repository.dart';
import 'package:stockvirtue/features/orders/widgets/trade_sheet.dart';
import 'package:stockvirtue/features/ticks/ticks_providers.dart';

/// A market sell may take the units pending sell orders hold (the server
/// cancels those orders); a limit or stop sell can't.

Map<String, Object?> _orderJson(
  String id,
  String type,
  int quantity,
  String status,
) =>
    {
      'id': id,
      'symbol': 'RELIANCE',
      'tradingsymbol': 'RELIANCE-EQ',
      'symboltoken': '2885',
      'exchange': 'NSE',
      'side': 'SELL',
      'type': type,
      'product': 'DELIVERY',
      'quantity': quantity,
      'status': status,
      'createdAt': DateTime.utc(2026, 12, 10, 5).toIso8601String(),
    };

/// Fills a market sell, reporting the stop-loss it cancelled.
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
    placed.add({'type': type, 'quantity': quantity});
    return OrderRecord.fromJson({
      ..._orderJson('o2', 'MARKET', quantity, 'FILLED'),
      'fillPrice': 1_300,
      'cancelledOrders': [_orderJson('o1', 'STOP_LOSS', 10, 'CANCELLED')],
    });
  }
}

class _NoTicks extends LatestTicks {
  @override
  Map<String, Tick> build() => {};
}

final _pushed = <(AppNotificationKind, String, String)>[];

class _Inbox extends NotificationsNotifier {
  @override
  Future<List<AppNotification>> build() async => [];

  @override
  Future<void> push({
    required AppNotificationKind kind,
    required String title,
    required String body,
  }) async {
    _pushed.add((kind, title, body));
  }
}

/// The exit ticket for 10 RELIANCE at ₹1,300 with [reserved] of them held
/// by pending sell orders, opened on the whole holding.
Future<void> _open(
  WidgetTester tester, {
  required int reserved,
  OrderType type = OrderType.market,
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
                  side: OrderSide.sell,
                  symbol: 'RELIANCE',
                  exchange: 'NSE',
                  symboltoken: '2885',
                  referencePrice: 1_300,
                  ownedQuantity: 10,
                  reservedQuantity: reserved,
                  walletBalance: 1_000_000,
                  initialQuantity: 10,
                  product: OrderProduct.delivery,
                  lockProduct: true,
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

FilledButton _cta(WidgetTester tester, String text) =>
    tester.widget<FilledButton>(
      find.ancestor(
        of: find.textContaining(text),
        matching: find.byType(FilledButton),
      ),
    );

String _qty(WidgetTester tester) => tester
    .widget<TextField>(
      find.byWidgetPredicate(
        (w) => w is TextField && w.controller?.text != null &&
            RegExp(r'^\d+$').hasMatch(w.controller!.text),
      ),
    )
    .controller!
    .text;

void main() {
  setUp(_pushed.clear);

  testWidgets('a market exit sells units a stop-loss holds, and says so',
      (tester) async {
    final orders = _Orders();
    await _open(tester, reserved: 10, orders: orders);
    expect(_qty(tester), '10');
    expect(find.textContaining('Selling at market cancels the pending sell'),
        findsOneWidget);
    expect(_cta(tester, 'Sell 10 at market').onPressed, isNotNull);

    await tester.tap(find.textContaining('Sell 10 at market'));
    await tester.pumpAndSettle();
    expect(orders.placed, [
      {'type': OrderType.market, 'quantity': 10},
    ]);
    final cancelled = _pushed
        .where((p) => p.$1 == AppNotificationKind.orderCancelled)
        .toList();
    expect(cancelled, hasLength(1));
    expect(cancelled.single.$2, startsWith('Cancelled your pending order on'));
    expect(cancelled.single.$3, contains('(SL 10)'));
  });

  testWidgets('a limit sell opens on the free units only', (tester) async {
    await _open(tester, reserved: 4, type: OrderType.limit);
    expect(_qty(tester), '6');
    expect(find.textContaining('Selling at market cancels'), findsNothing);
  });

  testWidgets('with every unit held, a limit sell points to a market sell',
      (tester) async {
    await _open(tester, reserved: 10, type: OrderType.limit);
    expect(find.textContaining('A market sell cancels them'), findsOneWidget);
    expect(_cta(tester, 'Place Sell limit').onPressed, isNull);
  });

  testWidgets('switching from market to limit trims to the free units',
      (tester) async {
    await _open(tester, reserved: 4);
    expect(_qty(tester), '10');
    await tester.tap(find.text('Limit'));
    await tester.pumpAndSettle();
    expect(_qty(tester), '6');
    expect(find.textContaining('Selling at market cancels'), findsNothing);
  });

  test('the model reads the cancelled orders, and none from an old server',
      () {
    final sale = OrderRecord.fromJson({
      ..._orderJson('o2', 'MARKET', 10, 'FILLED'),
      'cancelledOrders': [_orderJson('o1', 'STOP_LOSS', 10, 'CANCELLED')],
    });
    expect(sale.cancelledOrders.single.type, OrderType.stopLoss);
    expect(sale.cancelledOrders.single.status, OrderStatus.cancelled);
    final old = OrderRecord.fromJson(_orderJson('o3', 'MARKET', 1, 'FILLED'));
    expect(old.cancelledOrders, isEmpty);
    final refused = DioException(
      requestOptions: RequestOptions(path: '/orders'),
      type: DioExceptionType.badResponse,
      response: Response(
        requestOptions: RequestOptions(path: '/orders'),
        statusCode: 400,
        data: {'statusCode': 400, 'message': 'INSUFFICIENT_QUANTITY'},
      ),
    );
    expect(friendlyError(refused, context: 'trade'),
        contains('only be sold at market'));
  });
}
