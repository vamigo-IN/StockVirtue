import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/models/order.dart';
import 'orders_repository.dart';

/// The Orders screen shows this many at first, and "Load more" adds as many.
const kOrdersPageSize = 20;

/// The server sends at most this many orders per request.
const _maxPerRequest = 200;

/// The orders shown so far, newest first.
@immutable
class OrdersPage {
  const OrdersPage({
    required this.orders,
    required this.hasMore,
    this.loadingMore = false,
  });

  final List<OrderRecord> orders;

  /// Older orders are left to load.
  final bool hasMore;
  final bool loadingMore;
}

/// The Orders screen's list for one status filter (null: every order),
/// [kOrdersPageSize] at a time. "Load more" fetches the page after the last
/// order shown. A refresh — pull-to-refresh, or `ref.invalidate` after a
/// trade — reloads as many as were showing, so the list never jumps back to
/// the first page under someone's thumb.
class OrdersPager extends AsyncNotifier<OrdersPage> {
  OrdersPager(this.status);

  final OrderStatus? status;

  /// How many to show; survives a refresh (the notifier outlives its
  /// rebuilds).
  int _want = kOrdersPageSize;

  /// Bumped by every rebuild, so a "Load more" that was under way when the
  /// list reloaded doesn't put stale orders back.
  int _generation = 0;

  @override
  Future<OrdersPage> build() async {
    _generation++;
    final repo = ref.watch(ordersRepositoryProvider);
    final want = _want;
    final orders = <OrderRecord>[];
    final seen = <String>{};
    while (true) {
      final ask = math.min(want - orders.length + 1, _maxPerRequest);
      final batch = await repo.list(
        limit: ask,
        status: status,
        before: orders.isEmpty ? null : orders.last.id,
      );
      var fresh = 0;
      for (final o in batch) {
        if (seen.add(o.id)) {
          orders.add(o);
          fresh++;
        }
      }
      if (orders.length > want) {
        return OrdersPage(orders: orders.sublist(0, want), hasMore: true);
      }
      // Fewer than asked for, or nothing new (a server that ignores
      // `before`): that's every order.
      if (batch.length < ask || fresh == 0) {
        return OrdersPage(orders: orders, hasMore: false);
      }
    }
  }

  /// Adds the next [kOrdersPageSize] older orders. Throws when the request
  /// fails (the list stays as it was).
  Future<void> loadMore() async {
    final page = state.value;
    if (page == null ||
        !page.hasMore ||
        page.loadingMore ||
        page.orders.isEmpty ||
        state.isLoading) {
      return;
    }
    final generation = _generation;
    final last = page.orders.last;
    state = AsyncData(
      OrdersPage(orders: page.orders, hasMore: true, loadingMore: true),
    );
    try {
      final batch = await ref
          .read(ordersRepositoryProvider)
          .list(limit: kOrdersPageSize + 1, status: status, before: last.id);
      if (!ref.mounted || generation != _generation) return;
      final ids = {for (final o in page.orders) o.id};
      // Only older orders: a server that ignores `before` sends the newest
      // again, and one placed since the list loaded belongs at the top (the
      // next refresh puts it there), not at the bottom.
      final fresh = [
        for (final o in batch)
          if (!o.createdAt.isAfter(last.createdAt) && ids.add(o.id)) o,
      ];
      final orders = [...page.orders, ...fresh.take(kOrdersPageSize)];
      _want = orders.length;
      state = AsyncData(
        OrdersPage(orders: orders, hasMore: fresh.length > kOrdersPageSize),
      );
    } catch (_) {
      if (ref.mounted && generation == _generation) {
        state = AsyncData(OrdersPage(orders: page.orders, hasMore: true));
      }
      rethrow;
    }
  }
}

/// The orders list, per status filter (null: all). `ref.invalidate` on it
/// (as the trade sheet, basket and order actions do) reloads every filter
/// that's open.
final ordersListProvider = AsyncNotifierProvider.autoDispose
    .family<OrdersPager, OrdersPage, OrderStatus?>(OrdersPager.new);
