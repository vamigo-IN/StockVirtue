import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/pnl.dart';
import 'package:stockvirtue/data/models/analytics.dart';
import 'package:stockvirtue/data/models/order.dart';
import 'package:stockvirtue/data/models/portfolio.dart';
import 'package:stockvirtue/data/models/portfolio_history.dart';
import 'package:stockvirtue/data/models/tick.dart';
import 'package:stockvirtue/features/portfolio/portfolio_live.dart';

/// A `/portfolio` position as the server sends it; [pnl] null = an older
/// server (no split).
Map<String, dynamic> _positionJson({
  int quantity = 10,
  double avg = 100,
  double? ltp = 110,
  bool leveraged = false,
  double margin = 0,
  double realized = 0,
  Map<String, dynamic>? pnl,
}) {
  final invested = leveraged ? margin : avg * quantity.abs();
  return {
    'symbol': 'RELIANCE',
    'tradingsymbol': 'RELIANCE-EQ',
    'symboltoken': '2885',
    'exchange': 'NSE',
    'product': 'DELIVERY',
    'quantity': quantity,
    'reservedQty': 0,
    'availableQty': quantity,
    'avgPrice': avg,
    'invested': invested,
    'ltp': ltp,
    'currentValue': invested,
    'unrealizedPnL': ltp == null ? 0 : (ltp - avg) * quantity,
    'unrealizedPnLPct': 0,
    'realizedPnL': realized,
    'leveraged': leveraged,
    'margin': margin,
    'pnl': ?pnl,
  };
}

Map<String, dynamic> _snapshotJson({
  required List<Map<String, dynamic>> positions,
  Map<String, dynamic>? pnl,
  double totalRealized = 0,
  double fees = 0,
}) =>
    {
      'wallet': {'balance': 1000000, 'available': 1000000},
      'positions': positions,
      'summary': {
        'invested': 1000,
        'currentValue': 1100,
        'unrealizedPnL': 100,
        'totalRealizedPnL': totalRealized,
        'totalFeesPaid': fees,
        'totalEquity': 1000100,
        'positionsCount': positions.length,
        'pnl': ?pnl,
      },
    };

Tick _tick(double ltp) => Tick(
      symbol: 'RELIANCE',
      exchange: 'NSE',
      token: '2885',
      ltp: ltp,
      ts: DateTime(2026, 12, 1).millisecondsSinceEpoch,
    );

void main() {
  group('unrealised: one formula', () {
    test('is (last − average) × signed quantity', () {
      expect(unrealizedPnl(avgPrice: 100, ltp: 110, quantity: 10), 100);
      // A short gains when the price falls, loses when it rises.
      expect(unrealizedPnl(avgPrice: 200, ltp: 180, quantity: -5), 100);
      expect(unrealizedPnl(avgPrice: 200, ltp: 220, quantity: -5), -100);
      expect(unrealizedPnl(avgPrice: 160000, ltp: 161000, quantity: 10), 10000);
    });

    test('every live position figure comes from it', () {
      for (final (qty, lev) in [(10, false), (-5, false), (75, true)]) {
        final p = PortfolioPosition.fromJson(_positionJson(
          quantity: qty,
          avg: 200,
          leveraged: lev,
          margin: lev ? 1800 : 0,
        ));
        final live = LivePosition.of(p, 213.5);
        expect(
          live.unrealizedPnL,
          unrealizedPnl(avgPrice: 200, ltp: 213.5, quantity: qty),
        );
        expect(live.pnl.unrealized, live.unrealizedPnL);
      }
    });
  });

  group('the server’s split', () {
    test('reads realised, charges, net realised and unrealised', () {
      final p = PnlBreakdown.tryParse({
        'realizedGross': 1240,
        'charges': 60,
        'realizedNet': 1180,
        'unrealized': -200,
        'net': 980,
      })!;
      expect(p.exact, isTrue);
      expect(p.realizedNet, 1180);
      expect(p.net, 980);
      // Live ticks move only the unrealised part.
      expect(p.withUnrealized(20).net, 1200);
    });

    test('an older server: realised keeps its meaning, no net is derived', () {
      final p = PnlBreakdown.legacy(realized: 1000, charges: 200);
      expect(p.exact, isFalse);
      // 1000 already had the closing charges taken off: 1000 − 200 would
      // count them twice, so there is no net.
      expect(p.realizedNet, isNull);
      expect(p.net, isNull);
      expect(p.toJson(), isNull);
    });

    test('rows: gross first, then charges as a deduction, then net', () {
      final rows = pnlRows(const PnlBreakdown(
        realizedGross: 1240,
        charges: 60,
        realizedNet: 1180,
        unrealized: -200,
        exact: true,
      ));
      expect(rows.map((r) => r.kind), [
        PnlRowKind.realizedGross,
        PnlRowKind.charges,
        PnlRowKind.realizedNet,
        PnlRowKind.unrealized,
        PnlRowKind.net,
      ]);
      expect(rows.map((r) => r.text), [
        '+₹1,240.00',
        '-₹60.00',
        '+₹1,180.00',
        '-₹200.00',
        '+₹980.00',
      ]);
      expect(rows.first.label, contains('before charges'));
    });

    test('rows from an older server keep the old labels and add no net', () {
      final rows = pnlRows(PnlBreakdown.legacy(realized: 1000, charges: 200));
      expect(rows.map((r) => r.label), [
        'Realized P&L (lifetime)',
        'Brokerage & taxes paid',
        'Unrealized P&L (open)',
      ]);
    });
  });

  group('portfolio JSON', () {
    test('reads the new pnl blocks', () {
      final snap = PortfolioSnapshot.fromJson(_snapshotJson(
        positions: [
          _positionJson(
            realized: 50,
            pnl: {
              'realizedGross': 50,
              'charges': 12.5,
              'realizedNet': 37.5,
              'unrealized': 100,
              'net': 137.5,
            },
          ),
        ],
        totalRealized: 50,
        fees: 12.5,
        pnl: {
          'realizedGross': 50,
          'charges': 12.5,
          'realizedNet': 37.5,
          'unrealized': 100,
          'net': 137.5,
          'realizedPositions': 3,
          'winningPositions': 2,
        },
      ));
      expect(snap.summary.pnl.exact, isTrue);
      expect(snap.summary.pnl.net, 137.5);
      expect(snap.summary.realizedPositions, 3);
      expect(snap.summary.winningPositions, 2);
      expect(snap.positions.single.pnl.realizedNet, 37.5);
    });

    test('works against the current production API (no pnl fields)', () {
      final snap = PortfolioSnapshot.fromJson(_snapshotJson(
        positions: [_positionJson(realized: 40)],
        totalRealized: 40,
        fees: 30,
      ));
      expect(snap.summary.pnl.exact, isFalse);
      expect(snap.summary.pnl.realizedGross, 40);
      expect(snap.summary.pnl.charges, 30);
      expect(snap.summary.pnl.net, isNull);
      expect(snap.summary.realizedPositions, isNull);
      final p = snap.positions.single;
      expect(p.pnl.exact, isFalse);
      expect(p.pnl.realizedGross, 40);
      expect(p.pnl.unrealized, 100);
    });

    test('the live summary: net incl. open moves with ticks', () {
      final snap = PortfolioSnapshot.fromJson(_snapshotJson(
        positions: [
          _positionJson(pnl: {
            'realizedGross': 0,
            'charges': 20,
            'realizedNet': -20,
            'unrealized': 100,
            'net': 80,
          }),
        ],
        fees: 20,
        pnl: {
          'realizedGross': 0,
          'charges': 20,
          'realizedNet': -20,
          'unrealized': 100,
          'net': 80,
        },
      ));
      final live = liveSummaryOf(snap, {'NSE:2885': _tick(120)});
      expect(live.unrealizedPnL, 200);
      expect(live.pnl.unrealized, 200);
      expect(live.pnl.net, 180); // −20 net realised + 200 unrealised
      final tile = LivePosition.of(snap.positions.single, 120);
      expect(tile.pnl.net, 180);
    });
  });

  group('trade history', () {
    Map<String, dynamic> order(Map<String, dynamic>? pnl) => {
          'id': 'o1',
          'symbol': 'RELIANCE',
          'tradingsymbol': 'RELIANCE-EQ',
          'symboltoken': '2885',
          'exchange': 'NSE',
          'side': 'SELL',
          'type': 'MARKET',
          'product': 'DELIVERY',
          'quantity': 10,
          'fillPrice': 1424,
          'notional': 14240,
          'fees': 25,
          'status': 'FILLED',
          'createdAt': '2026-12-01T08:30:00.000Z',
          'filledAt': '2026-12-01T08:30:00.000Z',
          'pnl': ?pnl,
        };

    test('reads a fill’s own P&L', () {
      final o = OrderRecord.fromJson(order({
        'closedQuantity': 10,
        'entryPrice': 1300,
        'realizedGross': 1240,
        'charges': 25,
        'realizedNet': 1215,
      }));
      expect(o.pnl!.closed, isTrue);
      expect(o.pnl!.realizedNet, 1215);
      expect(o.pnl!.entryPrice, 1300);
    });

    test('an older server sends none', () {
      expect(OrderRecord.fromJson(order(null)).pnl, isNull);
    });

    test('a period total', () {
      final day = PeriodPnl.tryParse({
        'period': 'today',
        'realizedGross': 930,
        'charges': 60,
        'realizedNet': 870,
        'fills': 4,
      })!;
      expect(day.realizedNet, 870);
      expect(day.fills, 4);
      expect(PeriodPnl.tryParse({'message': 'Not Found'}), isNull);
    });
  });

  test('analytics rows: per position, with a legacy fallback', () {
    final row = SymbolPnL.fromJson({
      'symbol': 'NIFTY',
      'exchange': 'NFO',
      'tradingsymbol': 'NIFTY29DEC2626000CE',
      'product': 'DELIVERY',
      'invested': 9000,
      'realizedPnL': -1837.5,
      'openQty': 0,
      'avgPrice': 120,
      'currentValue': 0,
      'totalPnL': -1900,
      'trades': 2,
      'fees': 62.5,
      'pnl': {'realizedGross': -1837.5, 'charges': 62.5, 'realizedNet': -1900},
    });
    expect(row.pnl.exact, isTrue);
    expect(row.pnl.realizedNet, -1900);
    expect(row.tradingsymbol, 'NIFTY29DEC2626000CE');
    final old = SymbolPnL.fromJson({
      'symbol': 'NIFTY',
      'exchange': 'NFO',
      'invested': 9000,
      'realizedPnL': -1850,
      'openQty': 0,
      'avgPrice': 120,
      'currentValue': 0,
      'totalPnL': -1850,
      'trades': 2,
      'fees': 62.5,
    });
    expect(old.pnl.exact, isFalse);
    expect(old.pnl.realizedNet, isNull);
  });

  group('history: P&L is trading only', () {
    Map<String, dynamic> point(
      String date,
      double equity, {
      double? credits,
      double? tradingPnL,
    }) =>
        {
          'asOfDate': date,
          'totalEquity': equity,
          'invested': 0,
          'realizedPnL': 0,
          'unrealizedPnL': 0,
          'balance': equity,
          'marginReserved': 0,
          'credits': ?credits,
          'tradingPnL': ?tradingPnL,
        };

    test('a bonus moves the equity, never the curve or a day’s P&L', () {
      final h = PortfolioHistory.fromJson({
        'points': [
          point('2026-11-02', 1025000, credits: 25000, tradingPnL: 0),
          point('2026-11-03', 1035000, credits: 25000, tradingPnL: 10000),
          // −₹5,000 trading and a ₹50,000 referral bonus.
          point('2026-11-04', 1080000, credits: 75000, tradingPnL: 5000),
        ],
        'fetchedAt': '2026-11-04T00:00:00.000Z',
      });
      expect(h.tradingOnly, isTrue);
      expect(h.tradingCurve, [1025000, 1035000, 1030000]);
      expect(h.creditsExcluded, 50000);
      // Day by day the curve moves by the trading P&L alone.
      final curve = h.tradingCurve;
      for (var i = 1; i < curve.length; i++) {
        expect(
          curve[i] - curve[i - 1],
          h.points[i].tradingPnL! - h.points[i - 1].tradingPnL!,
        );
      }
      // The real equity is still there for the "latest equity" figure.
      expect(h.points.last.totalEquity, 1080000);
    });

    test('an older server: the equity as before, nothing excluded', () {
      final h = PortfolioHistory.fromJson({
        'points': [point('2026-11-02', 1000000), point('2026-11-03', 1025000)],
        'fetchedAt': '2026-11-03T00:00:00.000Z',
      });
      expect(h.tradingOnly, isFalse);
      expect(h.tradingCurve, [1000000, 1025000]);
      expect(h.creditsExcluded, 0);
    });
  });
}
