import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/trading_account.dart';
import '../../data/api_client.dart';
import '../../data/models/order.dart';

class TradeExport {
  final Uint8List bytes;
  final String filename;
  final String mime;
  const TradeExport({
    required this.bytes,
    required this.filename,
    required this.mime,
  });
}

/// One leg of a basket order. Same shape as the single-place call, but
/// flat — the repository fans these into the `/orders/basket` body and
/// the backend places them in order.
class BasketLeg {
  final String symbol;
  final String exchange;
  final OrderSide side;
  final int quantity;
  final OrderType type;
  final OrderProduct product;
  final double? limitPrice;
  final double? triggerPrice;
  final double? trailAmount;

  const BasketLeg({
    required this.symbol,
    required this.exchange,
    required this.side,
    required this.quantity,
    this.type = OrderType.market,
    this.product = OrderProduct.delivery,
    this.limitPrice,
    this.triggerPrice,
    this.trailAmount,
  });
}

/// Per-leg outcome from the basket endpoint. Failures don't roll back
/// successful legs — the caller decides what to do with mixed results.
class BasketLegResult {
  final bool ok;
  final OrderRecord? order;
  final String? error;
  const BasketLegResult({required this.ok, this.order, this.error});

  factory BasketLegResult.fromJson(Map<String, dynamic> json) =>
      BasketLegResult(
        ok: json['ok'] as bool? ?? false,
        order: json['order'] is Map<String, dynamic>
            ? OrderRecord.fromJson(json['order'] as Map<String, dynamic>)
            : null,
        error: json['error'] as String?,
      );
}

class BasketResult {
  final int filled;
  final int failed;
  final List<BasketLegResult> legs;
  const BasketResult({
    required this.filled,
    required this.failed,
    required this.legs,
  });

  factory BasketResult.fromJson(Map<String, dynamic> json) => BasketResult(
        filled: (json['filled'] as num?)?.toInt() ?? 0,
        failed: (json['failed'] as num?)?.toInt() ?? 0,
        legs: ((json['legs'] as List?) ?? const [])
            .cast<Map<String, dynamic>>()
            .map(BasketLegResult.fromJson)
            .toList(),
      );
}

class OrdersRepository {
  OrdersRepository(this._dio);
  final Dio _dio;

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
    final res = await _dio.post<Map<String, dynamic>>(
      '/orders',
      data: {
        'symbol': symbol,
        'exchange': exchange,
        'side': side == OrderSide.buy ? 'BUY' : 'SELL',
        'quantity': quantity,
        'type': _typeToString(type),
        'product': orderProductToWire(product),
        if (_hasLimit(type) && limitPrice != null) 'limitPrice': limitPrice,
        if (_hasTrigger(type) && triggerPrice != null)
          'triggerPrice': triggerPrice,
        if (type == OrderType.trailingStop && trailAmount != null)
          'trailAmount': trailAmount,
      },
    );
    return OrderRecord.fromJson(res.data!);
  }

  /// Types that carry a limit price (an OCO's target).
  static bool _hasLimit(OrderType t) =>
      t == OrderType.limit ||
      t == OrderType.stopLossLimit ||
      t == OrderType.oco;

  /// Types that carry a trigger price (an OCO's stop-loss).
  static bool _hasTrigger(OrderType t) =>
      t == OrderType.stopLoss ||
      t == OrderType.stopLossLimit ||
      t == OrderType.oco;

  static String _typeToString(OrderType t) {
    switch (t) {
      case OrderType.market:
        return 'MARKET';
      case OrderType.limit:
        return 'LIMIT';
      case OrderType.stopLoss:
        return 'STOP_LOSS';
      case OrderType.stopLossLimit:
        return 'STOP_LOSS_LIMIT';
      case OrderType.trailingStop:
        return 'TRAILING_STOP';
      case OrderType.oco:
        return 'OCO';
    }
  }

  /// Leg of a basket order. The repository serialises it the same way
  /// `place()` does so the backend's PlaceOrderDto accepts each entry
  /// without special-casing.
  Future<BasketResult> placeBasket(List<BasketLeg> legs) async {
    final body = {
      'legs': [
        for (final leg in legs)
          {
            'symbol': leg.symbol,
            'exchange': leg.exchange,
            'side': leg.side == OrderSide.buy ? 'BUY' : 'SELL',
            'quantity': leg.quantity,
            'type': _typeToString(leg.type),
            'product': orderProductToWire(leg.product),
            if (_hasLimit(leg.type) && leg.limitPrice != null)
              'limitPrice': leg.limitPrice,
            if (_hasTrigger(leg.type) && leg.triggerPrice != null)
              'triggerPrice': leg.triggerPrice,
            if (leg.type == OrderType.trailingStop && leg.trailAmount != null)
              'trailAmount': leg.trailAmount,
          },
      ],
    };
    final res = await _dio.post<Map<String, dynamic>>(
      '/orders/basket',
      data: body,
    );
    return BasketResult.fromJson(res.data!);
  }

  Future<OrderRecord> cancel(String orderId) async {
    final res = await _dio.post<Map<String, dynamic>>(
      '/orders/$orderId/cancel',
    );
    return OrderRecord.fromJson(res.data!);
  }

  /// Edits a pending order's price / quantity in place. The backend
  /// keeps the order id stable so the orders list doesn't re-shuffle —
  /// callers can `invalidate(ordersListProvider)` after `await` to
  /// repaint with the new threshold.
  Future<OrderRecord> modify(
    String orderId, {
    int? quantity,
    double? limitPrice,
    double? triggerPrice,
  }) async {
    final res = await _dio.patch<Map<String, dynamic>>(
      '/orders/$orderId',
      data: {
        'quantity': ?quantity,
        'limitPrice': ?limitPrice,
        'triggerPrice': ?triggerPrice,
      },
    );
    return OrderRecord.fromJson(res.data!);
  }

  /// Newest first. [before] is the id of the last order already shown: the
  /// page after it (a server from before "Load more" ignores it and sends
  /// the first page again, which the pager notices).
  Future<List<OrderRecord>> list({
    int limit = 50,
    OrderStatus? status,
    String? before,
  }) async {
    final res = await _dio.get<List<dynamic>>(
      '/orders',
      queryParameters: {
        'limit': limit,
        if (status != null) 'status': _statusToString(status),
        'before': ?before,
      },
    );
    return res.data!
        .map((e) => OrderRecord.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  /// The fills in [start, end), oldest first, from the trade export
  /// (`GET /orders/export?format=json`), which every server version has. Its
  /// `to` is inclusive, so it asks up to a millisecond before [end] (fill
  /// times are kept to the millisecond). [ownAccount] reads the person's
  /// own account even while they trade in a tournament's.
  Future<List<OrderRecord>> filledBetween(
    DateTime start,
    DateTime end, {
    bool ownAccount = false,
  }) async {
    final res = await _dio.get<List<dynamic>>(
      '/orders/export',
      options: ownAccount
          ? Options(headers: {tradingAccountHeader: 'main'})
          : null,
      queryParameters: {
        'format': 'json',
        'from': start.toUtc().toIso8601String(),
        'to': end
            .toUtc()
            .subtract(const Duration(milliseconds: 1))
            .toIso8601String(),
      },
    );
    final fills = [
      for (final row in res.data ?? const <dynamic>[])
        if (row is Map) OrderRecord.fromJson(Map<String, dynamic>.from(row)),
    ].where((o) => o.filledAt != null).toList()
      ..sort((a, b) => a.filledAt!.compareTo(b.filledAt!));
    return fills;
  }

  Future<TradeExport> export({
    String format = 'csv',
    DateTime? from,
    DateTime? to,
  }) async {
    final res = await _dio.get<List<int>>(
      '/orders/export',
      queryParameters: {
        'format': format,
        if (from != null) 'from': from.toIso8601String(),
        if (to != null) 'to': to.toIso8601String(),
      },
      options: Options(responseType: ResponseType.bytes),
    );
    final today = DateTime.now().toIso8601String().substring(0, 10);
    return TradeExport(
      bytes: Uint8List.fromList(res.data!),
      filename: 'stockvirtue-trades-$today.$format',
      mime: format == 'json' ? 'application/json' : 'text/csv',
    );
  }

  static String _statusToString(OrderStatus s) {
    switch (s) {
      case OrderStatus.pending:
        return 'PENDING';
      case OrderStatus.filled:
        return 'FILLED';
      case OrderStatus.cancelled:
        return 'CANCELLED';
      case OrderStatus.rejected:
        return 'REJECTED';
    }
  }
}

/// Rebuilt when the trading account changes, so the orders reload.
final ordersRepositoryProvider = Provider<OrdersRepository>((ref) {
  ref.watch(tradingAccountIdProvider);
  return OrdersRepository(ref.watch(apiClientProvider).dio);
});
