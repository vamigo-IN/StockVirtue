import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/data/models/order.dart';
import 'package:stockvirtue/features/orders/orders_providers.dart';
import 'package:stockvirtue/features/orders/orders_repository.dart';

OrderRecord _order(int n, {String status = 'FILLED'}) => OrderRecord.fromJson({
  'id': 'o${n.toString().padLeft(4, '0')}',
  'symbol': 'TCS',
  'tradingsymbol': 'TCS-EQ',
  'symboltoken': '11536',
  'exchange': 'NSE',
  'side': 'BUY',
  'type': 'MARKET',
  'product': 'DELIVERY',
  'quantity': 1,
  'status': status,
  'createdAt': DateTime.utc(
    2026,
    12,
    1,
  ).add(Duration(minutes: n)).toIso8601String(),
});

/// The server's GET /orders: newest first, `before` = the page after that
/// order, at most 200 a request. [oldServer] ignores `before`, like a server
/// from before "Load more".
class _FakeOrders extends OrdersRepository {
  _FakeOrders(int count, {this.oldServer = false, this.statusOf})
    : orders = [
        for (var n = count; n >= 1; n--)
          _order(n, status: statusOf?.call(n) ?? 'FILLED'),
      ],
      super(Dio());

  final bool oldServer;
  final String Function(int n)? statusOf;
  List<OrderRecord> orders;
  final calls = <({int limit, OrderStatus? status, String? before})>[];
  Object? failNext;

  /// Holds the next request until completed.
  Completer<void>? gate;

  @override
  Future<List<OrderRecord>> list({
    int limit = 50,
    OrderStatus? status,
    String? before,
  }) async {
    calls.add((limit: limit, status: status, before: before));
    final wait = gate;
    if (wait != null) {
      gate = null;
      await wait.future;
    }
    final fail = failNext;
    if (fail != null) {
      failNext = null;
      throw fail;
    }
    var rows = [
      for (final o in orders)
        if (status == null || o.status == status) o,
    ];
    if (before != null && !oldServer) {
      final i = rows.indexWhere((o) => o.id == before);
      rows = i < 0 ? const [] : rows.sublist(i + 1);
    }
    return rows.take(limit.clamp(1, 200)).toList();
  }
}

({ProviderContainer container, _FakeOrders api}) _setUp(_FakeOrders api) {
  final container = ProviderContainer(
    overrides: [ordersRepositoryProvider.overrideWithValue(api)],
  );
  addTearDown(container.dispose);
  // Keep the (auto-dispose) list alive, as the Orders screen does.
  container.listen(ordersListProvider(null), (_, _) {});
  return (container: container, api: api);
}

void main() {
  test('first page: 20 orders, and it knows there are more', () async {
    final t = _setUp(_FakeOrders(45));
    final page = await t.container.read(ordersListProvider(null).future);
    expect(page.orders.length, 20);
    expect(page.orders.first.id, 'o0045');
    expect(page.hasMore, isTrue);
    expect(t.api.calls.single, (limit: 21, status: null, before: null));
  });

  test('Load more adds the next 20, then the rest', () async {
    final t = _setUp(_FakeOrders(45));
    final pager = t.container.read(ordersListProvider(null).notifier);
    await t.container.read(ordersListProvider(null).future);

    await pager.loadMore();
    var page = t.container.read(ordersListProvider(null)).value!;
    expect(page.orders.length, 40);
    expect(page.hasMore, isTrue);
    expect(t.api.calls.last, (limit: 21, status: null, before: 'o0026'));

    await pager.loadMore();
    page = t.container.read(ordersListProvider(null)).value!;
    expect(page.orders.length, 45);
    expect(page.orders.last.id, 'o0001');
    expect(page.hasMore, isFalse);
    // No duplicates, newest first throughout.
    expect(page.orders.map((o) => o.id).toSet().length, 45);

    // Nothing left: no request.
    final before = t.api.calls.length;
    await pager.loadMore();
    expect(t.api.calls.length, before);
  });

  test('exactly 20 orders: no Load more', () async {
    final t = _setUp(_FakeOrders(20));
    final page = await t.container.read(ordersListProvider(null).future);
    expect(page.orders.length, 20);
    expect(page.hasMore, isFalse);
  });

  test('a refresh after a trade reloads as many as were showing', () async {
    final t = _setUp(_FakeOrders(45));
    final pager = t.container.read(ordersListProvider(null).notifier);
    await t.container.read(ordersListProvider(null).future);
    await pager.loadMore();

    // A new order, then the trade sheet's ref.invalidate(ordersListProvider).
    t.api.orders = [_order(46), ...t.api.orders];
    t.container.invalidate(ordersListProvider);
    final page = await t.container.read(ordersListProvider(null).future);
    expect(page.orders.length, 40);
    expect(page.orders.first.id, 'o0046');
    expect(page.hasMore, isTrue);
    expect(t.api.calls.last, (limit: 41, status: null, before: null));
  });

  test('more than the server sends at once is fetched in pieces', () async {
    final t = _setUp(_FakeOrders(450));
    final pager = t.container.read(ordersListProvider(null).notifier);
    await t.container.read(ordersListProvider(null).future);
    for (var i = 0; i < 10; i++) {
      await pager.loadMore();
    }
    expect(
      t.container.read(ordersListProvider(null)).value!.orders.length,
      220,
    );

    t.api.calls.clear();
    t.container.invalidate(ordersListProvider(null));
    final page = await t.container.read(ordersListProvider(null).future);
    expect(page.orders.length, 220);
    expect(page.hasMore, isTrue);
    expect(page.orders.map((o) => o.id).toSet().length, 220);
    expect(t.api.calls.map((c) => c.limit), [200, 21]);
    expect(t.api.calls.last.before, 'o0251');
  });

  test(
    'a server that ignores the cursor ends paging, without duplicates',
    () async {
      final t = _setUp(_FakeOrders(45, oldServer: true));
      final pager = t.container.read(ordersListProvider(null).notifier);
      await t.container.read(ordersListProvider(null).future);
      await pager.loadMore();
      final page = t.container.read(ordersListProvider(null)).value!;
      // The newest 21 again: only o0025 is new, and it's the next older one.
      expect(page.orders.length, 21);
      expect(page.orders.last.id, 'o0025');
      expect(page.orders.map((o) => o.id).toSet().length, 21);
      expect(page.hasMore, isFalse);
    },
  );

  test(
    'an order placed since the list loaded is not added at the bottom',
    () async {
      final t = _setUp(_FakeOrders(45, oldServer: true));
      final pager = t.container.read(ordersListProvider(null).notifier);
      await t.container.read(ordersListProvider(null).future);
      // The old server sends the newest 21, which now starts with o0046.
      t.api.orders = [_order(46), ...t.api.orders];
      await pager.loadMore();
      final page = t.container.read(ordersListProvider(null)).value!;
      // o0046 waits for the next refresh, which puts it at the top.
      expect(page.orders.length, 20);
      expect(page.orders.map((o) => o.id), isNot(contains('o0046')));
      expect(page.hasMore, isFalse);
    },
  );

  test('each filter pages its own status on the server', () async {
    final t = _setUp(
      _FakeOrders(60, statusOf: (n) => n.isEven ? 'PENDING' : 'FILLED'),
    );
    t.container.listen(ordersListProvider(OrderStatus.pending), (_, _) {});
    final page = await t.container.read(
      ordersListProvider(OrderStatus.pending).future,
    );
    expect(page.orders.length, 20);
    expect(page.orders.every((o) => o.status == OrderStatus.pending), isTrue);
    expect(page.hasMore, isTrue);
    expect(t.api.calls.where((c) => c.status == OrderStatus.pending).first, (
      limit: 21,
      status: OrderStatus.pending,
      before: null,
    ));
  });

  test('a failed Load more keeps the list and can be tried again', () async {
    final t = _setUp(_FakeOrders(45));
    final pager = t.container.read(ordersListProvider(null).notifier);
    await t.container.read(ordersListProvider(null).future);
    t.api.failNext = DioException(requestOptions: RequestOptions());
    await expectLater(pager.loadMore(), throwsA(isA<DioException>()));
    var page = t.container.read(ordersListProvider(null)).value!;
    expect(page.orders.length, 20);
    expect(page.hasMore, isTrue);
    expect(page.loadingMore, isFalse);

    await pager.loadMore();
    page = t.container.read(ordersListProvider(null)).value!;
    expect(page.orders.length, 40);
  });

  test('a Load more under way when the list reloads is dropped', () async {
    final t = _setUp(_FakeOrders(45));
    final pager = t.container.read(ordersListProvider(null).notifier);
    await t.container.read(ordersListProvider(null).future);
    final gate = t.api.gate = Completer<void>();
    final more = pager.loadMore();
    // A trade reloads the list while the older page is on its way.
    t.container.invalidate(ordersListProvider(null));
    final reloaded = await t.container.read(ordersListProvider(null).future);
    expect(reloaded.orders.length, 20);
    gate.complete();
    await more;
    final page = t.container.read(ordersListProvider(null)).value!;
    expect(page.orders.length, 20);
    expect(page.loadingMore, isFalse);
  });
}
