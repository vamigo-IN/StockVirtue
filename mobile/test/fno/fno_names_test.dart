// Readable F&O contract names (local test, not committed).
//
//   cd mobile && flutter test test/fno/fno_names_test.dart
//
// The F&O movers and OI buildup lists used to print Angel One's codes
// ("FORCEMOT29DEC26FUT"); they now read by company and contract ("Force
// Motors" over "29 Dec FUT"). Prices and OI below are local test data.
import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stockvirtue/core/company_names.dart';
import 'package:stockvirtue/features/market/market_repository.dart';
import 'package:stockvirtue/features/options/widgets/fno_insights.dart';
import 'package:stockvirtue/widgets/fno_badge.dart';

class _FakeMarket extends MarketRepository {
  _FakeMarket() : super(Dio());

  final moverAsks = <String>[];
  final oiAsks = <String>[];

  @override
  Future<List<FnoMover>> getFnoMovers({
    String type = 'PercPriceGainers',
    String expiry = 'NEAR',
  }) async {
    moverAsks.add('$type/$expiry');
    return const [
      FnoMover(
        tradingsymbol: 'FORCEMOT29DEC26FUT',
        symboltoken: '1001',
        percentChange: 4.25,
        opnInterest: 125000,
        netChangeOpnInterest: 0,
      ),
      FnoMover(
        tradingsymbol: 'HEROMOTOCO29DEC26FUT',
        symboltoken: '1002',
        percentChange: 2.1,
        opnInterest: 2500000,
        netChangeOpnInterest: 0,
      ),
      FnoMover(
        tradingsymbol: 'BANKNIFTY29DEC26FUT',
        symboltoken: '1003',
        percentChange: 1.2,
        opnInterest: 15000000,
        netChangeOpnInterest: 0,
      ),
      // Not a contract code: shown as it came.
      FnoMover(
        tradingsymbol: 'ODDSYMBOL',
        symboltoken: '1004',
        percentChange: -0.5,
        opnInterest: 0,
        netChangeOpnInterest: 0,
      ),
    ];
  }

  @override
  Future<List<OIBuildupRow>> getOIBuildup({
    String type = 'Long Built Up',
    String expiry = 'NEAR',
  }) async {
    oiAsks.add('$type/$expiry');
    return const [
      OIBuildupRow(
        tradingsymbol: 'FORCEMOT29DEC26FUT',
        symboltoken: '1001',
        ltp: 18250.5,
        netChange: 750,
        percentChange: 4.25,
        opnInterest: 125000,
        netChangeOpnInterest: 5000,
      ),
    ];
  }
}

void main() {
  setUpAll(() {
    CompanyDirectory.instance.merge({
      'FORCEMOT': 'Force Motors',
      'HEROMOTOCO': 'Hero MotoCorp',
      'M&M': 'Mahindra & Mahindra',
    });
  });

  group('splitContract', () {
    test('underlying and contract, as prettyContract joins them', () {
      final cases = {
        ('FORCEMOT29DEC26FUT', 'NFO'): ('FORCEMOT', '29 Dec FUT'),
        ('NIFTY30DEC2526000CE', 'NFO'): ('NIFTY', '30 Dec 26000 CE'),
        ('M&M30DEC263500PE', 'NFO'): ('M&M', '30 Dec 3500 PE'),
        ('NIFTYNXT5025JAN27FUT', 'NFO'): ('NIFTYNXT50', '25 Jan FUT'),
        ('GOLDM04DEC26FUT', 'MCX'): ('GOLDM', '04 Dec FUT'),
        ('USDINR29DEC2690.5CE', 'CDS'): ('USDINR', '29 Dec 90.5 CE'),
        ('SENSEX26D1084400CE', 'BFO'): ('SENSEX', '10 Dec 84400 CE'),
        ('SENSEX26DEC75200PE', 'BFO'): ('SENSEX', 'Dec 75200 PE'),
        ('HCLTECH26DECFUT', 'BFO'): ('HCLTECH', 'Dec FUT'),
      };
      cases.forEach((input, want) {
        final (symbol, exchange) = input;
        final parts = splitContract(symbol, exchange: exchange);
        expect(parts?.underlying, want.$1, reason: symbol);
        expect(parts?.contract, want.$2, reason: symbol);
        expect(
          prettyContract(symbol, exchange: exchange),
          '${want.$1} ${want.$2}',
          reason: symbol,
        );
      });
    });

    test('null for anything that is not a contract', () {
      expect(splitContract('RELIANCE-EQ', exchange: 'NSE'), isNull);
      expect(splitContract('TCS'), isNull);
      expect(splitContract('ODDSYMBOL', exchange: 'NFO'), isNull);
      // BSE's weekly form isn't read as NSE's.
      expect(splitContract('SENSEX26D1084400CE', exchange: 'NFO'), isNull);
    });
  });

  group('contractName', () {
    test('stock contracts read by company name', () {
      final f = contractName('FORCEMOT29DEC26FUT', exchange: 'NFO');
      expect(f?.name, 'Force Motors');
      expect(f?.contract, '29 Dec FUT');
      final m = contractName('M&M30DEC263500PE', exchange: 'NFO');
      expect(m?.name, 'Mahindra & Mahindra');
      expect(m?.contract, '30 Dec 3500 PE');
    });

    test('index contracts read by index name', () {
      expect(
        contractName('NIFTY30DEC2526000CE', exchange: 'NFO')?.name,
        'Nifty 50',
      );
      expect(
        contractName('BANKNIFTY29DEC26FUT', exchange: 'NFO')?.name,
        'Nifty Bank',
      );
      expect(
        contractName('SENSEX26D1084400CE', exchange: 'BFO')?.name,
        'BSE Sensex',
      );
    });

    test('commodity contracts read by commodity name, on MCX only', () {
      final g = contractName('GOLDM04DEC26FUT', exchange: 'MCX');
      expect(g?.name, 'Gold Mini');
      expect(g?.contract, '04 Dec FUT');
      // Unknown exchange: a commodity underlying still reads as one.
      expect(contractName('CRUDEOIL19JAN27FUT')?.name, 'Crude Oil');
      // On NFO a commodity word isn't taken for a commodity.
      expect(contractName('GOLD29DEC26FUT', exchange: 'NFO')?.name, 'GOLD');
      // On MCX a code with no label stays a code, even when a listed
      // company has that ticker.
      CompanyDirectory.instance.merge({'KAPAS': 'Kapas Test Company'});
      final k = contractName('KAPAS30APR27FUT', exchange: 'MCX');
      expect(k?.name, 'KAPAS');
      expect(k?.contract, '30 Apr FUT');
    });

    test('an underlying with no known name keeps its ticker', () {
      final x = contractName('ZZTESTCO29DEC26FUT', exchange: 'NFO');
      expect(x?.name, 'ZZTESTCO');
      expect(x?.contract, '29 Dec FUT');
    });

    test('null for anything that is not a contract', () {
      expect(contractName('RELIANCE-EQ', exchange: 'NSE'), isNull);
      expect(contractName('ODDSYMBOL', exchange: 'NFO'), isNull);
    });
  });

  group('F&O insights lists', () {
    Future<_FakeMarket> pump(WidgetTester t) async {
      final market = _FakeMarket();
      await t.pumpWidget(
        ProviderScope(
          overrides: [marketRepositoryProvider.overrideWithValue(market)],
          child: const MaterialApp(
            home: Scaffold(
              body: SingleChildScrollView(child: FnoInsights()),
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      return market;
    }

    testWidgets('movers and OI buildup show company and contract, no codes', (
      t,
    ) async {
      final market = await pump(t);
      expect(market.moverAsks, ['PercPriceGainers/NEAR']);
      expect(market.oiAsks, ['Long Built Up/NEAR']);

      // Movers (price tab: no OI line) and the OI buildup row.
      expect(find.text('Force Motors'), findsNWidgets(2));
      expect(find.text('Hero MotoCorp'), findsOneWidget);
      expect(find.text('Nifty Bank'), findsOneWidget);
      expect(find.text('29 Dec FUT'), findsNWidgets(3));
      expect(
        find.text('29 Dec FUT · LTP ₹18250.50 · OI 1.25L'),
        findsOneWidget,
      );
      // A symbol that isn't a contract code is left as it came.
      expect(find.text('ODDSYMBOL'), findsOneWidget);
      // No Angel One code anywhere.
      expect(find.textContaining('29DEC26'), findsNothing);
    });

    testWidgets('the OI tabs put open interest after the contract', (t) async {
      final market = await pump(t);
      await t.tap(find.text('OI ↑'));
      await t.pumpAndSettle();
      expect(market.moverAsks.last, 'PercOIGainers/NEAR');
      expect(find.text('29 Dec FUT · OI 1.25L'), findsOneWidget);
      expect(find.text('29 Dec FUT · OI 25.00L'), findsOneWidget);
      expect(find.text('29 Dec FUT · OI 1.50Cr'), findsOneWidget);
      expect(find.textContaining('29DEC26'), findsNothing);
    });
  });
}
