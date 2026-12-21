import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/analytics.dart';
import '../../../core/company_names.dart';
import '../../../core/design/tokens.dart';
import '../../../core/error_mapper.dart';
import '../../../core/fees.dart';
import '../../../core/market_hours.dart';
import '../../../core/money_format.dart';
import '../../../core/pnl.dart';
import '../../../core/preferences.dart';
import '../../../core/trading_account.dart';
import '../../../data/models/order.dart';
import '../../../data/models/tick.dart';
import '../../../widgets/fno_badge.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../../widgets/ui/stock_logo.dart';
import '../../market/market_calendar_text.dart';
import '../../notifications/notifications_provider.dart';
import '../../portfolio/portfolio_providers.dart';
import '../../ticks/ticks_providers.dart';
import '../../watchlists/watchlists_providers.dart';
import '../orders_providers.dart';
import '../orders_repository.dart';

/// What the ticket needs to price an order like a real broker: whether the
/// contract trades on margin (equity futures) and at what rate, and — for
/// commodities, which trade by the unit — what one unit is ("10 g"). Built
/// from the quote / snapshot response or a portfolio position.
class TradeContract {
  const TradeContract({
    this.tradingsymbol,
    this.isFuture = false,
    this.marginRatePct,
    this.quoteUnit,
    this.positionAvgPrice,
    this.positionMargin,
    this.leveragedPosition = false,
  });

  final String? tradingsymbol;
  final bool isFuture;
  final double? marginRatePct;

  /// What one commodity unit is ("10 g", "1 bbl") — the quoted quantity.
  final String? quoteUnit;

  /// Existing position (for an exit): average price, blocked margin, and
  /// whether it's held on margin — drives the "est. P&L / margin released"
  /// preview instead of a full-value "you receive".
  final double? positionAvgPrice;
  final double? positionMargin;
  final bool leveragedPosition;

  bool get onMargin => isFuture && (marginRatePct ?? 0) > 0;

  factory TradeContract.fromQuote(Map<String, dynamic>? raw) {
    if (raw == null) return const TradeContract();
    return TradeContract(
      tradingsymbol: raw['tradingsymbol']?.toString(),
      isFuture: raw['isFuture'] == true,
      marginRatePct: (raw['marginRatePct'] as num?)?.toDouble(),
      quoteUnit: raw['quoteUnit']?.toString(),
    );
  }

  TradeContract withPosition({
    required double avgPrice,
    required double margin,
    required bool leveraged,
  }) =>
      TradeContract(
        tradingsymbol: tradingsymbol,
        isFuture: isFuture || leveraged,
        marginRatePct: marginRatePct,
        quoteUnit: quoteUnit,
        positionAvgPrice: avgPrice,
        positionMargin: margin,
        leveragedPosition: leveraged,
      );
}

Future<OrderRecord?> showTradeSheet(
  BuildContext context, {
  required OrderSide side,
  required String symbol,
  required String exchange,
  required String symboltoken,
  required double? referencePrice,
  required int ownedQuantity,
  required double walletBalance,
  int reservedQuantity = 0,
  int lotSize = 1,
  int? initialQuantity,
  TradeContract contract = const TradeContract(),
  String? displayName,
  OrderProduct? product,
  bool lockProduct = false,
  OrderType? initialType,
}) {
  HapticFeedback.selectionClick();
  return showModalBottomSheet<OrderRecord>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    // Cap the sheet height so it can't exceed the screen; the body scrolls.
    constraints: BoxConstraints(
      maxHeight: MediaQuery.of(context).size.height * 0.94,
    ),
    builder: (ctx) => Padding(
      // Clear of the keyboard, or else of the system navigation bar: the app
      // draws edge to edge, and a sheet's SafeArea leaves the bottom alone.
      padding: EdgeInsets.only(
        bottom:
            MediaQuery.viewInsetsOf(ctx).bottom +
            MediaQuery.paddingOf(ctx).bottom,
      ),
      child: _TradeSheet(
        side: side,
        symbol: symbol,
        exchange: exchange,
        symboltoken: symboltoken,
        referencePrice: referencePrice,
        ownedQuantity: ownedQuantity,
        reservedQuantity: reservedQuantity < 0 ? 0 : reservedQuantity,
        walletBalance: walletBalance,
        lotSize: lotSize < 1 ? 1 : lotSize,
        initialQuantity: initialQuantity,
        contract: contract,
        displayName: displayName,
        product: product,
        lockProduct: lockProduct,
        initialType: initialType,
      ),
    ),
  );
}

class _TradeSheet extends ConsumerStatefulWidget {
  const _TradeSheet({
    required this.side,
    required this.symbol,
    required this.exchange,
    required this.symboltoken,
    required this.referencePrice,
    required this.ownedQuantity,
    required this.reservedQuantity,
    required this.walletBalance,
    required this.lotSize,
    required this.contract,
    this.initialQuantity,
    this.displayName,
    this.product,
    this.lockProduct = false,
    this.initialType,
  });

  final OrderSide side;

  /// Symbol the order is placed against (the contract tradingsymbol for
  /// derivatives, the ticker for cash equity).
  final String symbol;
  final String exchange;
  final String symboltoken;
  final double? referencePrice;
  final int ownedQuantity;

  /// Units of [ownedQuantity] already locked by resting SELL orders. A limit
  /// or stop sell is capped at (owned − reserved), as reserved units can't be
  /// sold twice; a market sell may take them: the server cancels those
  /// orders, newest first, as many as the sale needs.
  final int reservedQuantity;

  /// Cash free to commit (wallet balance − holds − blocked margin).
  final double walletBalance;

  /// Contract lot size, in the quoted unit. 1 for cash equity; the F&O / MCX
  /// lot (e.g. 75, or 100 for GOLD) for derivatives.
  final int lotSize;

  /// Pre-selected quantity (e.g. the full position when squaring off).
  final int? initialQuantity;
  final TradeContract contract;
  final String? displayName;

  /// The product to open on: for an exit, the position's own (each product
  /// is a holding of its own). Else the user's default.
  final OrderProduct? product;

  /// An exit of one position: the other product isn't this holding, so it
  /// can't be picked.
  final bool lockProduct;

  /// The order type to open on (a holding's "Stop-loss": a stop). Else the
  /// user's default.
  final OrderType? initialType;

  @override
  ConsumerState<_TradeSheet> createState() => _TradeSheetState();
}

class _TradeSheetState extends ConsumerState<_TradeSheet> {
  late OrderType _type;
  late OrderProduct _product;
  late int _qty;
  bool _busy = false;
  String? _error;
  late final TextEditingController _limitController;
  late final TextEditingController _triggerController;
  late final TextEditingController _trailController;
  late final TextEditingController _qtyController;

  /// The person typed or picked a trigger / limit: switching the order
  /// type no longer moves it.
  bool _triggerEdited = false;
  bool _limitEdited = false;

  bool get _isBuy => widget.side == OrderSide.buy;
  bool get _productLocked => widget.lockProduct && widget.product != null;
  bool get _isLimit => _type == OrderType.limit;
  bool get _isStopLoss => _type == OrderType.stopLoss;
  bool get _isStopLossLimit => _type == OrderType.stopLossLimit;
  bool get _isTrailing => _type == OrderType.trailingStop;

  /// A stop-loss and a target in one sell: the trigger is the stop-loss,
  /// the limit the target.
  bool get _isOco => _type == OrderType.oco;
  bool get _needsLimit => _isLimit || _isStopLossLimit || _isOco;
  bool get _needsTrigger => _isStopLoss || _isStopLossLimit || _isOco;
  bool get _needsTrail => _isTrailing;
  bool get _isDerivative => isFnoExchange(widget.exchange);

  /// BUY of a futures contract (or exit of a margined long) — priced on
  /// margin rather than full value.
  bool get _onMargin =>
      _isBuy ? widget.contract.onMargin : widget.contract.leveragedPosition;

  String get _key => '${widget.exchange}:${widget.symboltoken}';

  String get _tradingsymbol => widget.contract.tradingsymbol ?? widget.symbol;

  FeeSegment get _segment => feeSegmentFor(widget.exchange, _tradingsymbol);

  @override
  void initState() {
    super.initState();
    // Seed type/product from the user's saved defaults so the sheet opens on
    // the order shape they actually use most.
    final prefs = ref.read(prefsProvider);
    _type = widget.initialType ?? prefs.defaultOrderType;
    if (_isBuy && _isOco) _type = OrderType.market; // it only sells
    _product = widget.product ?? prefs.defaultProduct;
    _qty = widget.initialQuantity ?? (widget.lotSize > 1 ? widget.lotSize : 1);
    // An exit opens on the whole holding; a sell that can't take the units
    // pending orders hold (anything but market) opens on the free ones.
    if (!_isBuy && widget.initialQuantity != null && _qty > _sellable) {
      _qty = _sellable;
    }
    final ref0 = widget.referencePrice;
    final defaultStr = ref0 != null ? ref0.toStringAsFixed(2) : '';
    // A stop starts a few percent away, on the side it must sit (the
    // price itself would be refused: it would trigger at once).
    final stopStr = ref0 != null && ref0 > 0
        ? _stopDefault(ref0).toStringAsFixed(2)
        : defaultStr;
    _limitController = TextEditingController(
      text: _isStopLossLimit
          ? stopStr
          : _isOco && ref0 != null && ref0 > 0
              ? _targetDefault(ref0).toStringAsFixed(2)
              : defaultStr,
    );
    _triggerController = TextEditingController(
      text: _needsTrigger ? stopStr : defaultStr,
    );
    _trailController = TextEditingController(text: '');
    _qtyController = TextEditingController(text: '$_qty');
  }

  /// [v] on the 5-paise tick: down for a sell stop (so it stays below the
  /// price), up for a buy stop.
  double _onTick(double v, {required bool up}) {
    final ticks = v * 20;
    return (up ? (ticks - 1e-6).ceil() : (ticks + 1e-6).floor()) / 20;
  }

  /// Where a new stop starts: 5% below [price] for a sell, above for a buy.
  double _stopDefault(double price) =>
      _onTick(price * (_isBuy ? 1.05 : 0.95), up: _isBuy);

  /// Where a new target starts: 10% above [price], twice the stop-loss's
  /// distance.
  double _targetDefault(double price) => _onTick(price * 1.1, up: true);

  /// Another order type. A trigger or limit the person hasn't touched
  /// moves to suit it: a stop's to its default distance, a stop-loss
  /// limit's limit to its trigger, a target's to its default distance, a
  /// plain limit's back to the price.
  void _setType(OrderType type, double live) {
    HapticFeedback.selectionClick();
    setState(() {
      _type = type;
      // Off market, a sell can only use the free units.
      if (!_isBuy && _qty > _sellable && _sellable >= _step) {
        _qty = _sellable;
        _qtyController.text = '$_qty';
      }
      if (live <= 0) return;
      if (_needsTrigger && !_triggerEdited) {
        _triggerController.text = _stopDefault(live).toStringAsFixed(2);
      }
      if (!_limitEdited) {
        final limit = switch (type) {
          OrderType.stopLossLimit => _triggerPrice,
          OrderType.oco => _targetDefault(live),
          _ => live,
        };
        _limitController.text = limit.toStringAsFixed(2);
      }
    });
  }

  /// A quick stop level ([_PricePicks]).
  void _pickTrigger(double price) {
    HapticFeedback.selectionClick();
    setState(() {
      _triggerEdited = true;
      _triggerController.text = _onTick(price, up: _isBuy).toStringAsFixed(2);
      if (_isStopLossLimit && !_limitEdited) {
        _limitController.text = _triggerController.text;
      }
    });
  }

  /// A quick target level ([_PricePicks]).
  void _pickTarget(double price) {
    HapticFeedback.selectionClick();
    setState(() {
      _limitEdited = true;
      _limitController.text = _onTick(price, up: true).toStringAsFixed(2);
    });
  }

  /// What's wrong with the stop as entered, or null. The server applies the
  /// same rules: a stop on the near side of the price would trigger at once.
  String? _stopProblem(double live) {
    if (!_needsTrigger) return null;
    final trigger = _triggerPrice;
    if (trigger <= 0) return null;
    if (_isOco) {
      final target = _limitPrice;
      if (live > 0 && trigger >= live) {
        return 'The stop-loss sells when the price falls to it, so it must '
            'be below the price now (${formatInr(live)}).';
      }
      if (live > 0 && target > 0 && target <= live) {
        return 'The target sells when the price rises to it, so it must be '
            'above the price now (${formatInr(live)}).';
      }
      if (target > 0 && trigger >= target) {
        return 'The stop-loss must be below the target.';
      }
      return null;
    }
    if (live > 0 && !_isBuy && trigger >= live) {
      return 'A sell stop-loss triggers when the price falls to it, so it '
          'must be below the price now (${formatInr(live)}). To sell '
          'higher, use a Limit order.';
    }
    if (live > 0 && _isBuy && trigger <= live) {
      return 'A buy stop triggers when the price rises to it, so it must '
          'be above the price now (${formatInr(live)}). To buy lower, use '
          'a Limit order.';
    }
    if (_isStopLossLimit && _limitPrice > 0) {
      if (!_isBuy && _limitPrice > trigger) {
        return 'For a sell stop-loss limit, the limit price must be at or '
            'below the trigger.';
      }
      if (_isBuy && _limitPrice < trigger) {
        return 'For a buy stop-loss limit, the limit price must be at or '
            'above the trigger.';
      }
    }
    return null;
  }

  /// What the stop will do, in words, once it's valid.
  String? _triggerHelp(double live) {
    final trigger = _triggerPrice;
    if (trigger <= 0 || live <= 0 || _stopProblem(live) != null) return null;
    final pct = ((trigger - live).abs() / live * 100).toStringAsFixed(1);
    final at = formatInr(trigger);
    final side = _isBuy ? 'buy' : 'sell';
    final does = _isStopLossLimit
        ? 'places a limit $side at ${formatInr(_limitPrice)}'
        : '${side}s at market';
    if (_isBuy) {
      return 'If the price rises to $at ($pct% above now), it $does. To '
          'protect shares you hold, place a sell stop-loss instead.';
    }
    return 'If the price falls to $at ($pct% below now), it $does.';
  }

  /// What the target will do, in words, once both prices are valid.
  String? _targetHelp(double live) {
    final target = _limitPrice;
    if (target <= 0 || live <= 0 || _stopProblem(live) != null) return null;
    final pct = ((target - live) / live * 100).toStringAsFixed(1);
    return 'If the price rises to ${formatInr(target)} ($pct% above now), it '
        'sells at that price or better.';
  }

  @override
  void dispose() {
    _limitController.dispose();
    _triggerController.dispose();
    _trailController.dispose();
    _qtyController.dispose();
    super.dispose();
  }

  double _livePrice(Tick? tick) => tick?.ltp ?? widget.referencePrice ?? 0;

  double get _limitPrice => double.tryParse(_limitController.text) ?? 0;
  double get _triggerPrice => double.tryParse(_triggerController.text) ?? 0;
  double get _trailAmount => double.tryParse(_trailController.text) ?? 0;

  /// Price the user effectively commits to for reservation / value preview.
  double _orderPrice(double live) {
    if (_isLimit || _isStopLossLimit || _isOco) return _limitPrice;
    if (_isStopLoss) return _triggerPrice;
    return live > 0 ? live : (widget.referencePrice ?? 0);
  }

  FeeBreakdown _fees(double notional) => estimateFees(
        side: _isBuy ? 'BUY' : 'SELL',
        exchange: widget.exchange,
        notional: notional,
        intraday: _product == OrderProduct.intraday,
        segment: _segment,
      );

  /// Cash one unit needs on a BUY at [price]: margin share or full price,
  /// plus a proportional fee estimate.
  double _cashPerUnit(double price) {
    if (price <= 0) return 0;
    final base = _onMargin
        ? price * (widget.contract.marginRatePct ?? 100) / 100
        : price;
    final lotNotional = price * widget.lotSize;
    final feePerUnit = _fees(lotNotional).total / widget.lotSize;
    return base + feePerUnit;
  }

  Future<void> _submit() async {
    HapticFeedback.mediumImpact();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final order = await ref.read(ordersRepositoryProvider).place(
            symbol: widget.symbol,
            exchange: widget.exchange,
            side: widget.side,
            quantity: _qty,
            type: _type,
            product: _product,
            limitPrice: _needsLimit ? _limitPrice : null,
            triggerPrice: _needsTrigger ? _triggerPrice : null,
            trailAmount: _needsTrail ? _trailAmount : null,
          );
      ref.invalidate(portfolioProvider);
      ref.invalidate(ordersListProvider);
      ref.invalidate(todayPnlProvider);
      ref.invalidate(watchlistsListProvider);
      Analytics.instance.logTrade(
        side: _isBuy ? 'buy' : 'sell',
        orderType: _typeLabelFor(_type),
        status: order.status.name,
      );
      // Push an in-app notification — MARKET fills immediately, the others
      // sit pending until the limit-watcher fires.
      final notifications = ref.read(notificationsProvider.notifier);
      final verb = _isBuy ? 'Bought' : 'Sold';
      final side = _isBuy ? 'BUY' : 'SELL';
      final name = _title;
      if (order.status == OrderStatus.filled) {
        final px = order.fillPrice?.toStringAsFixed(2) ?? '?';
        final fill = order.pnl;
        unawaited(
          notifications.push(
            kind: AppNotificationKind.orderFilled,
            title: '$verb ${order.quantity} $name @ ₹$px',
            // A close: realised before charges, the charges, then net.
            body: fill != null && fill.closed
                ? 'Realized ${pnlText(fill.realizedGross)} before '
                    '${formatInr(fill.charges)} charges · net '
                    '${pnlText(fill.realizedNet)}'
                : '${widget.exchange} • ${_typeLabelFor(_type)} • '
                    '${_productLabel(_product, short: true)}',
          ),
        );
      } else if (order.status == OrderStatus.rejected) {
        unawaited(
          notifications.push(
            kind: AppNotificationKind.orderRejected,
            title: '$side rejected — $name',
            body: order.rejectReason ?? 'Order rejected by the trade engine',
          ),
        );
      } else {
        // A MARKET order that didn't fill immediately was queued because the
        // market is closed — it executes at the open price when the market
        // next opens. Other pending types wait for their price trigger.
        final isAfterMarket = _type == OrderType.market;
        // When it reopens, from the live market calendar (a special session
        // such as Muhurat trading counts).
        final reopens = isAfterMarket
            ? reopensText(
                ref.read(marketCalendarProvider),
                IstMoment.at(ref.read(marketClockProvider)()),
                widget.exchange,
              )
            : null;
        unawaited(
          notifications.push(
            kind: AppNotificationKind.orderPlaced,
            title: '$side ${order.quantity} $name '
                '${isAfterMarket ? 'queued' : 'pending'}',
            body: isAfterMarket
                ? 'Market is closed — this order will execute at the '
                    'open price when the market reopens'
                    '${reopens == null ? '.' : ' ($reopens).'}'
                : _isOco
                    ? 'Stop-loss ${formatInr(_triggerPrice)} and target '
                        '${formatInr(_limitPrice)} are set. Whichever comes '
                        'first sells, and the other is cancelled.'
                    : '${_typeLabelFor(_type)} order on ${widget.exchange} — '
                        'waiting for trigger',
          ),
        );
      }
      // A market sell that needed units pending sell orders held cancelled
      // those orders (server side): say which.
      final cancelled = order.cancelledOrders;
      if (cancelled.isNotEmpty) {
        final which = cancelled
            .map((o) => '${_typeLabelFor(o.type)} ${o.quantity}')
            .join(', ');
        unawaited(
          notifications.push(
            kind: AppNotificationKind.orderCancelled,
            title: cancelled.length == 1
                ? 'Cancelled your pending order on $name'
                : 'Cancelled ${cancelled.length} pending orders on $name',
            body: 'Your market sell used the units they held ($which).',
          ),
        );
      }
      if (!mounted) return;
      HapticFeedback.heavyImpact();
      Navigator.of(context).pop(order);
    } catch (e) {
      HapticFeedback.vibrate();
      setState(() => _error = friendlyError(e, context: 'trade'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Lot-constrained instrument (equity F&O). Quantity steps in whole lots;
  /// commodities trade by the unit (lot 1), like shares.
  bool get _isLotted => widget.lotSize > 1;
  bool get _isCommodity => isCommodityExchange(widget.exchange);
  int get _step => _isLotted ? widget.lotSize : 1;
  int get _lots => widget.lotSize > 0 ? _qty ~/ widget.lotSize : _qty;

  /// "1 unit = 10 g · max 6" for commodities, "Max 120 shares" for cash.
  String _quantityCaption(int maxQty) {
    final max = maxQty > 0 ? maxQty : 0;
    final unit = widget.contract.quoteUnit;
    if (_isCommodity && unit != null && unit.isNotEmpty) {
      return '1 unit = $unit · max $max';
    }
    return 'Max $max ${_isCommodity ? 'units' : 'shares'}';
  }

  String get _title {
    if (widget.displayName != null) return widget.displayName!;
    return _isDerivative
        ? prettyContract(_tradingsymbol, exchange: widget.exchange)
        : companyNameFor(widget.symbol);
  }

  String _typeLabelFor(OrderType t) => switch (t) {
        OrderType.market => 'MARKET',
        OrderType.limit => 'LIMIT',
        OrderType.stopLoss => 'SL',
        OrderType.stopLossLimit => 'SL-L',
        OrderType.trailingStop => 'TRAIL',
        OrderType.oco => 'SL + TARGET',
      };

  String _productLabel(OrderProduct p, {bool short = false}) {
    if (_isDerivative) {
      return p == OrderProduct.intraday
          ? (short ? 'MIS' : 'Intraday · MIS')
          : (short ? 'NRML' : 'Carry forward · NRML');
    }
    return p == OrderProduct.intraday
        ? (short ? 'MIS' : 'Intraday · MIS')
        : (short ? 'CNC' : 'Delivery · CNC');
  }

  /// Sellable quantity = owned minus whatever resting orders have reserved.
  int get _availableToSell {
    final avail = widget.ownedQuantity.abs() - widget.reservedQuantity;
    return avail < 0 ? 0 : avail;
  }

  /// A market sell takes units resting sell orders hold: the server cancels
  /// those orders, newest first, as many as it needs.
  bool get _takesHeld => !_isBuy && _type == OrderType.market;

  /// What this sell can be for: the whole holding at market, else the units
  /// resting orders don't hold.
  int get _sellable =>
      _takesHeld ? widget.ownedQuantity.abs() : _availableToSell;

  int _maxQty(double price) {
    if (!_isBuy) {
      // Short-selling is disabled — you can only sell what you hold (minus
      // units reserved by resting orders, unless at market). A whole-position
      // exit may be an odd lot (legacy MCX positions), so it isn't rounded
      // down.
      return _sellable;
    }
    final perUnit = _cashPerUnit(price);
    if (perUnit <= 0) return 0;
    final raw = (widget.walletBalance / perUnit).floor();
    if (_step <= 1) return raw;
    return raw ~/ _step * _step; // largest whole-lot quantity ≤ raw
  }

  bool _qtyValid(int maxQty) {
    if (_qty <= 0 || _qty > maxQty) return false;
    if (!_isLotted) return true;
    // Whole lots — or exactly the whole remaining position on an exit.
    return _qty % _step == 0 || (!_isBuy && _qty == _sellable);
  }

  void _setQty(int q) {
    setState(() {
      _qty = q;
      _qtyController.text = '$q';
      _qtyController.selection =
          TextSelection.collapsed(offset: _qtyController.text.length);
    });
    HapticFeedback.selectionClick();
  }

  String _ctaLabel() {
    final ts = _triggerPrice.toStringAsFixed(2);
    final ls = _limitPrice.toStringAsFixed(2);
    final trail = _trailAmount.toStringAsFixed(2);
    final verb = _isBuy ? 'Buy' : 'Sell';
    if (_isTrailing) return '$verb with trailing stop ₹$trail';
    if (_isStopLossLimit) return '$verb · SL ₹$ts → limit ₹$ls';
    if (_isOco) return '$verb · SL ₹$ts or target ₹$ls';
    if (_isStopLoss) return '$verb · SL trigger ₹$ts';
    if (_isLimit) return 'Place $verb limit @ ₹$ls';
    final unit = _isLotted ? '$_lots ${_lots == 1 ? 'lot' : 'lots'}' : '$_qty';
    return '$verb $unit at market';
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    final m = context.market;
    final tick = ref.watch(latestTicksProvider.select<Tick?>((map) => map[_key]));
    final livePrice = _livePrice(tick);
    final price = _orderPrice(livePrice);
    final maxQty = _maxQty(price);
    final accent = _isBuy ? m.up : m.down;
    // Trading in a hosted tournament: the order goes to its account.
    final account = ref.watch(tradingAccountProvider);

    final notional = price * _qty;
    final fees = _fees(notional);
    final marginRate = widget.contract.marginRatePct ?? 0;

    final stopProblem = _stopProblem(livePrice);
    final canSubmit = !_busy &&
        _qtyValid(maxQty) &&
        price > 0 &&
        stopProblem == null &&
        (!_needsLimit || _limitController.text.trim().isNotEmpty) &&
        (!_needsTrigger || _triggerController.text.trim().isNotEmpty) &&
        (!_isOco || _triggerPrice > 0) &&
        (!_needsTrail ||
            (_trailController.text.trim().isNotEmpty && _trailAmount > 0));

    String? hint;
    if (!_isBuy && widget.reservedQuantity > 0) {
      if (_takesHeld && _qty > _availableToSell) {
        hint = 'Selling at market cancels the pending sell orders holding '
            'these units: newest first, only as many as this sale needs.';
      } else if (!_takesHeld && _availableToSell == 0) {
        hint = 'All ${widget.ownedQuantity.abs()} units are held by pending '
            'sell orders. A market sell cancels them; or cancel them from '
            'the Orders tab.';
      }
    }
    if (_isBuy && price > 0 && maxQty < _step) {
      hint = _onMargin
          ? 'Not enough free margin for even one lot '
              '(${formatInrCompact(_cashPerUnit(price) * _step)} needed).'
          : 'Not enough available balance for this order.';
    }

    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(20, 10, 20, 24),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Center(
            child: Container(
              width: 40,
              height: 4,
              decoration: BoxDecoration(
                color: scheme.outline,
                borderRadius: BorderRadius.circular(2),
              ),
            ),
          ),
          const SizedBox(height: 16),
          _Header(
            title: _title,
            symbol: _isDerivative ? _tradingsymbol : widget.symbol,
            exchange: widget.exchange,
            isBuy: _isBuy,
            livePrice: livePrice,
            changePct: tick != null && (tick.close ?? 0) > 0
                ? ((tick.ltp - tick.close!) / tick.close!) * 100
                : null,
            badge: widget.contract.isFuture ? 'FUT · MARGIN' : null,
          ),
          if (account != null) ...[
            const SizedBox(height: 12),
            _AccountLine(name: account.name),
          ],
          const SizedBox(height: 18),
          _FieldLabel(_isDerivative ? 'Product' : 'Product'),
          SegmentedButton<OrderProduct>(
            showSelectedIcon: false,
            segments: [
              for (final p in OrderProduct.values)
                ButtonSegment(
                  value: p,
                  label: Text(_productLabel(p)),
                  enabled: !_productLocked || p == widget.product,
                ),
            ],
            selected: {_product},
            onSelectionChanged: (s) => setState(() => _product = s.first),
          ),
          const SizedBox(height: 16),
          const _FieldLabel('Order type'),
          // Chips (not a SegmentedButton): this many options + large system
          // fonts would otherwise squash each label.
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final ot in OrderType.values
                  .where((ot) => !_isBuy || ot != OrderType.oco))
                ChoiceChip(
                  label: Text(switch (ot) {
                    OrderType.market => 'Market',
                    OrderType.limit => 'Limit',
                    OrderType.stopLoss => 'Stop-loss',
                    OrderType.stopLossLimit => 'SL-Limit',
                    OrderType.trailingStop => 'Trailing',
                    OrderType.oco => 'Stop-loss + target',
                  }),
                  selected: _type == ot,
                  onSelected: (_) => _setType(ot, livePrice),
                ),
            ],
          ),
          const SizedBox(height: 16),
          if (_needsTrigger) ...[
            _PriceField(
              controller: _triggerController,
              label: _isOco ? 'Stop-loss price' : 'Trigger price',
              helper: _triggerHelp(livePrice),
              onChanged: () => setState(() => _triggerEdited = true),
            ),
            _PricePicks(
              above: _isBuy,
              livePrice: livePrice,
              // An exit can stop out at what it cost: no loss.
              avgPrice: _isBuy ? null : widget.contract.positionAvgPrice,
              onPick: _pickTrigger,
            ),
          ],
          // A sell stop-loss can carry a target too, as one order.
          if (!_isBuy && (_isStopLoss || _isOco))
            _TargetSwitch(
              value: _isOco,
              onChanged: (on) => _setType(
                on ? OrderType.oco : OrderType.stopLoss,
                livePrice,
              ),
            ),
          if (_needsTrail)
            _PriceField(
              controller: _trailController,
              label: 'Trail by',
              helper: livePrice > 0
                  ? 'Initial trigger ≈ ₹${(_isBuy ? livePrice + _trailAmount : livePrice - _trailAmount).toStringAsFixed(2)} — it follows the price'
                  : 'The trigger follows the price as it moves your way',
              onChanged: () => setState(() {}),
            ),
          if (_needsLimit)
            _PriceField(
              controller: _limitController,
              label: _isOco ? 'Target price' : 'Limit price',
              helper: _isOco ? _targetHelp(livePrice) : null,
              onChanged: () => setState(() => _limitEdited = true),
            ),
          if (_isOco)
            _PricePicks(
              above: true,
              percents: const [5, 10, 20],
              livePrice: livePrice,
              onPick: _pickTarget,
            ),
          if (stopProblem != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: InfoBanner(
                tone: BannerTone.warning,
                icon: Icons.info_outline_rounded,
                message: stopProblem,
              ),
            ),
          if (hint != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: InfoBanner(
                tone: BannerTone.warning,
                icon: Icons.lightbulb_outline_rounded,
                message: hint,
              ),
            ),
          Row(
            children: [
              const Expanded(child: _FieldLabel('Quantity')),
              Text(
                _isBuy
                    ? 'Available ${formatInrCompact(widget.walletBalance)}'
                    : widget.reservedQuantity > 0
                        ? 'Hold ${widget.ownedQuantity.abs()} · ${widget.reservedQuantity} reserved'
                        : 'You hold ${widget.ownedQuantity.abs()}',
                style: t.bodySmall,
              ),
            ],
          ),
          _QuantityStepper(
            qty: _qty,
            lots: _lots,
            lotted: _isLotted,
            controller: _qtyController,
            canDecrement: _qty - _step >= _step,
            canIncrement: _qty + _step <= maxQty,
            onDecrement: () => _setQty(_qty - _step),
            onIncrement: () => _setQty(_qty + _step),
            onTyped: (n) => setState(() => _qty = n),
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: Text(
                  _isLotted
                      ? '1 lot = ${widget.lotSize} units'
                      : _quantityCaption(maxQty),
                  style: t.bodySmall,
                ),
              ),
              if (maxQty >= _step && _qty != maxQty)
                TextButton(
                  style: TextButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                  ),
                  onPressed: () => _setQty(maxQty),
                  child: Text(
                    _isBuy
                        ? 'Max ${_isLotted ? '${maxQty ~/ _step} lots' : maxQty}'
                        : 'Sell all',
                  ),
                ),
            ],
          ),
          const SizedBox(height: 14),
          _CostCard(
            rows: _summaryRows(
              notional: notional,
              fees: fees.total,
              price: price,
              marginRate: marginRate,
            ),
          ),
          if (_error != null) ...[
            const SizedBox(height: 12),
            InfoBanner(
              tone: BannerTone.danger,
              icon: Icons.error_outline_rounded,
              message: _error!,
            ).animate().shake(hz: 3, duration: 350.ms),
          ],
          const SizedBox(height: 18),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: accent,
              foregroundColor: Colors.white,
              disabledBackgroundColor: scheme.surfaceContainerHighest,
              minimumSize: const Size.fromHeight(56),
            ),
            onPressed: canSubmit ? _submit : null,
            child: _busy
                ? const SizedBox(
                    height: 22,
                    width: 22,
                    child: CircularProgressIndicator(
                      strokeWidth: 2.4,
                      color: Colors.white,
                    ),
                  )
                : Text(
                    _ctaLabel(),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
          ),
          const SizedBox(height: 10),
          Text(
            'Virtual money · simulated at live NSE/BSE/MCX prices',
            textAlign: TextAlign.center,
            style: t.bodySmall,
          ),
        ],
      ),
    );
  }

  /// Cost breakdown, shaped by what the order actually does to the wallet.
  List<_CostRow> _summaryRows({
    required double notional,
    required double fees,
    required double price,
    required double marginRate,
  }) {
    final reservedWord =
        (_needsLimit || _isStopLoss || _isTrailing) ? ' (reserved)' : '';
    if (_isBuy && _onMargin) {
      final margin = notional * marginRate / 100;
      return [
        _CostRow('Contract value', formatInr(notional)),
        _CostRow(
          'Margin (${marginRate.toStringAsFixed(0)}% of value)$reservedWord',
          formatInr(margin),
        ),
        _CostRow('Charges & taxes', formatInr(fees), muted: true),
        _CostRow('Blocked from wallet', formatInr(margin + fees), total: true),
      ];
    }
    if (_isOco) return _twoWayRows();
    // Selling out of a long: the estimated realised P&L at this price, by
    // the shared formula, before charges; then the charges; then net.
    final avg = widget.contract.positionAvgPrice;
    final closing = !_isBuy && avg != null && widget.ownedQuantity > 0;
    final estPnl =
        closing ? unrealizedPnl(avgPrice: avg, ltp: price, quantity: _qty) : 0.0;
    final estRows = closing
        ? [
            _CostRow(
              'Est. P&L before charges (vs avg ${formatInr(avg)})',
              formatInr(estPnl, sign: true),
              color: context.market.changeColor(estPnl),
            ),
            _CostRow('Charges & taxes', formatInr(fees), muted: true),
            _CostRow(
              'Est. net P&L',
              formatInr(estPnl - fees, sign: true),
              color: context.market.changeColor(estPnl - fees),
            ),
          ]
        : [_CostRow('Charges & taxes', formatInr(fees), muted: true)];
    if (!_isBuy && _onMargin) {
      final owned = widget.ownedQuantity.abs();
      final released = owned > 0
          ? (widget.contract.positionMargin ?? 0) * _qty / owned
          : 0.0;
      return [
        _CostRow('Contract value', formatInr(notional), muted: true),
        ...estRows,
        _CostRow('Margin released', formatInr(released), total: true),
      ];
    }
    if (_isBuy) {
      return [
        _CostRow('Order value$reservedWord', formatInr(notional)),
        _CostRow('Charges & taxes', formatInr(fees), muted: true),
        _CostRow('Total payable', formatInr(notional + fees), total: true),
      ];
    }
    return [
      _CostRow('Order value', formatInr(notional)),
      ...estRows,
      _CostRow('You receive', formatInr(notional - fees), total: true),
    ];
  }

  /// A stop-loss + target order ends one of two ways: what each would
  /// bring, after charges, so the two can be weighed against each other.
  List<_CostRow> _twoWayRows() {
    final avg = widget.contract.positionAvgPrice;
    final cost = avg != null && widget.ownedQuantity > 0 ? avg : null;
    _CostRow at(String side, double price) {
      final label = cost == null
          ? 'You receive at the $side'
          : 'Est. net P&L at the $side';
      if (price <= 0) return _CostRow(label, '—');
      final value = price * _qty;
      final charges = _fees(value).total;
      if (cost == null) return _CostRow(label, formatInr(value - charges));
      final net =
          unrealizedPnl(avgPrice: cost, ltp: price, quantity: _qty) - charges;
      return _CostRow(
        label,
        formatInr(net, sign: true),
        color: context.market.changeColor(net),
      );
    }

    return [
      if (cost != null)
        _CostRow('Your average price', formatInr(cost), muted: true),
      at('target', _limitPrice),
      at('stop-loss', _triggerPrice),
    ];
  }
}

class _Header extends StatelessWidget {
  const _Header({
    required this.title,
    required this.symbol,
    required this.exchange,
    required this.isBuy,
    required this.livePrice,
    required this.changePct,
    this.badge,
  });

  final String title;
  final String symbol;
  final String exchange;
  final bool isBuy;
  final double livePrice;
  final double? changePct;
  final String? badge;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final m = context.market;
    final accent = isBuy ? m.up : m.down;
    return Row(
      children: [
        StockLogo(symbol: symbol, exchange: exchange, size: 46),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Container(
                    padding:
                        const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                    decoration: BoxDecoration(
                      color: accent.withValues(alpha: 0.14),
                      borderRadius: BorderRadius.circular(6),
                    ),
                    child: Text(
                      isBuy ? 'BUY' : 'SELL',
                      style: TextStyle(
                        color: accent,
                        fontWeight: FontWeight.w800,
                        fontSize: 11,
                        letterSpacing: 0.6,
                      ),
                    ),
                  ),
                  const SizedBox(width: 6),
                  Text(exchange, style: t.labelSmall),
                  if (badge != null) ...[
                    const SizedBox(width: 6),
                    FnoBadge(label: badge!, color: m.violet),
                  ],
                ],
              ),
              const SizedBox(height: 4),
              Text(
                title,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: t.titleLarge,
              ),
            ],
          ),
        ),
        Column(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [
            Text(
              livePrice > 0 ? formatInr(livePrice) : '—',
              style: t.titleMedium?.copyWith(fontWeight: FontWeight.w800),
            ),
            if (changePct != null) ...[
              const SizedBox(height: 4),
              ChangePill(percent: changePct, compact: true),
            ],
          ],
        ),
      ],
    );
  }
}

class _FieldLabel extends StatelessWidget {
  const _FieldLabel(this.text);
  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Text(
        text.toUpperCase(),
        style: Theme.of(context).textTheme.labelSmall?.copyWith(
              color: Theme.of(context).colorScheme.onSurfaceVariant,
              letterSpacing: 0.8,
            ),
      ),
    );
  }
}

/// "Also set a target", under a sell stop-loss: turns it into one order with
/// both prices, and back.
class _TargetSwitch extends StatelessWidget {
  const _TargetSwitch({required this.value, required this.onChanged});

  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: MergeSemantics(
        child: InkWell(
          borderRadius: BorderRadius.circular(AppRadius.md),
          onTap: () => onChanged(!value),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Also set a target', style: t.titleSmall),
                    const SizedBox(height: 2),
                    Text(
                      'One order, two exits: whichever price comes first '
                      'sells, and the other is cancelled.',
                      style: t.bodySmall,
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Switch(value: value, onChanged: onChanged),
            ],
          ),
        ),
      ),
    );
  }
}

/// Quick price levels, a few percent from the price now: [above] it (a buy
/// stop, a target) or below (a sell stop). An exit's stop also gets its buy
/// price ([avgPrice]) while the price is above it, a stop that can't turn
/// the trade into a loss.
class _PricePicks extends StatelessWidget {
  const _PricePicks({
    required this.above,
    required this.livePrice,
    required this.onPick,
    this.percents = const [2, 5, 10],
    this.avgPrice,
  });

  final bool above;
  final List<int> percents;
  final double livePrice;
  final double? avgPrice;
  final ValueChanged<double> onPick;

  @override
  Widget build(BuildContext context) {
    if (livePrice <= 0) return const SizedBox.shrink();
    final avg = avgPrice;
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Wrap(
        spacing: 8,
        runSpacing: 6,
        children: [
          for (final pct in percents)
            ActionChip(
              visualDensity: VisualDensity.compact,
              label: Text('${above ? '+' : '−'}$pct%'),
              onPressed: () =>
                  onPick(livePrice * (1 + (above ? pct : -pct) / 100)),
            ),
          if (!above && avg != null && avg > 0 && avg < livePrice)
            ActionChip(
              visualDensity: VisualDensity.compact,
              label: Text('At buy price ${formatInr(avg)}'),
              onPressed: () => onPick(avg),
            ),
        ],
      ),
    );
  }
}

class _PriceField extends StatelessWidget {
  const _PriceField({
    required this.controller,
    required this.label,
    required this.onChanged,
    this.helper,
  });

  final TextEditingController controller;
  final String label;
  final String? helper;
  final VoidCallback onChanged;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: TextField(
        controller: controller,
        keyboardType: const TextInputType.numberWithOptions(decimal: true),
        inputFormatters: [
          FilteringTextInputFormatter.allow(RegExp(r'[0-9.]')),
        ],
        decoration: InputDecoration(
          labelText: label,
          prefixText: '₹ ',
          helperText: helper,
          helperMaxLines: 3,
        ),
        onChanged: (_) => onChanged(),
      ),
    );
  }
}

class _QuantityStepper extends StatelessWidget {
  const _QuantityStepper({
    required this.qty,
    required this.lots,
    required this.lotted,
    required this.controller,
    required this.canDecrement,
    required this.canIncrement,
    required this.onDecrement,
    required this.onIncrement,
    required this.onTyped,
  });

  final int qty;
  final int lots;
  final bool lotted;
  final TextEditingController controller;
  final bool canDecrement;
  final bool canIncrement;
  final VoidCallback onDecrement;
  final VoidCallback onIncrement;
  final ValueChanged<int> onTyped;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    return Container(
      padding: const EdgeInsets.all(6),
      decoration: BoxDecoration(
        color: scheme.surfaceContainer,
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: scheme.outlineVariant),
      ),
      child: Row(
        children: [
          IconButton.filledTonal(
            onPressed: canDecrement ? onDecrement : null,
            icon: const Icon(Icons.remove_rounded),
          ),
          Expanded(
            // Lotted contracts: a read-only lots display that steps by whole
            // lots, so quantity can't be set to an odd value. Equity: a free
            // entry field.
            child: lotted
                ? Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(
                        '$lots',
                        textAlign: TextAlign.center,
                        style: t.headlineSmall?.copyWith(
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      Text(
                        '${lots == 1 ? 'lot' : 'lots'} · $qty units',
                        style: t.bodySmall,
                      ),
                    ],
                  )
                : TextField(
                    controller: controller,
                    keyboardType: TextInputType.number,
                    textAlign: TextAlign.center,
                    style: t.headlineSmall?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                    inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                    decoration: const InputDecoration(
                      isDense: true,
                      filled: false,
                      border: InputBorder.none,
                      enabledBorder: InputBorder.none,
                      focusedBorder: InputBorder.none,
                    ),
                    onChanged: (v) => onTyped(int.tryParse(v) ?? 0),
                  ),
          ),
          IconButton.filledTonal(
            onPressed: canIncrement ? onIncrement : null,
            icon: const Icon(Icons.add_rounded),
          ),
        ],
      ),
    );
  }
}

class _CostRow {
  const _CostRow(
    this.label,
    this.value, {
    this.muted = false,
    this.total = false,
    this.color,
  });
  final String label;
  final String value;
  final bool muted;
  final bool total;
  final Color? color;
}

class _CostCard extends StatelessWidget {
  const _CostCard({required this.rows});
  final List<_CostRow> rows;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: scheme.surfaceContainer,
        borderRadius: BorderRadius.circular(AppRadius.md),
        border: Border.all(color: scheme.outlineVariant),
      ),
      child: Column(
        children: [
          for (final r in rows) ...[
            if (r.total) const Divider(height: 18),
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 3),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      r.label,
                      style: r.total
                          ? t.titleSmall
                          : t.bodyMedium?.copyWith(
                              color: r.muted ? scheme.onSurfaceVariant : null,
                            ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Text(
                    r.value,
                    style: (r.total ? t.titleMedium : t.bodyMedium)?.copyWith(
                      fontWeight: r.total ? FontWeight.w800 : FontWeight.w600,
                      color: r.color ??
                          (r.muted ? scheme.onSurfaceVariant : null),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Which account the order goes to, while trading in a hosted tournament.
class _AccountLine extends StatelessWidget {
  const _AccountLine({required this.name});

  final String name;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: scheme.primaryContainer.withValues(alpha: 0.6),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        children: [
          Icon(
            Icons.emoji_events_rounded,
            size: 16,
            color: scheme.onPrimaryContainer,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              'Account: $name',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                fontSize: 12.5,
                fontWeight: FontWeight.w700,
                color: scheme.onPrimaryContainer,
              ),
            ),
          ),
        ],
      ),
    );
  }
}
