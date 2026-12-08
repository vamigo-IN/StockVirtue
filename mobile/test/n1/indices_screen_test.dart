// The Indices screen against the backend's index names (N1, local test).
//
//   cd mobile && flutter test test/n1/indices_screen_test.dart
//
// The screen asks /market/quotes once per exchange with the app's own names
// and keys the answers by `${exchange}:${symbol}`. The fixed backend answers
// every name it can under the name the app sent (index-aliases.ts); the fake
// repository below does the same. Prices are local test data.
import 'package:dio/dio.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/features/home/indices_universe.dart';
import 'package:stockvirtue/features/market/market_repository.dart';
import 'package:stockvirtue/features/market/screens/indices_screen.dart';

/// Answers like the backend: each name it knows, echoed back.
class _EchoRepository extends MarketRepository {
  _EchoRepository({this.unknown = const {}}) : super(Dio());

  /// Names this backend can't resolve (left out of the answer).
  final Set<String> unknown;
  final calls = <String, List<String>>{};

  @override
  Future<List<FeedQuote>> getQuotes(
    List<String> symbols, {
    String exchange = 'NSE',
  }) async {
    calls[exchange] = symbols;
    var i = 0;
    return [
      for (final s in symbols)
        if (!unknown.contains(s))
          FeedQuote(
            symbol: s,
            tradingsymbol: s,
            symboltoken: '${exchange == 'NSE' ? 99926 : 99919}${(i++).toString().padLeft(3, '0')}',
            exchange: exchange,
            lotSize: 1,
            tickSize: 0.05,
            ltp: 1000.0 + i,
            open: 990,
            high: 1010,
            low: 985,
            close: 995,
          ),
    ];
  }
}

Future<void> _pump(WidgetTester t, MarketRepository repo) async {
  t.view.physicalSize = const Size(1080, 9000);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
  await t.pumpWidget(
    ProviderScope(
      overrides: [marketRepositoryProvider.overrideWithValue(repo)],
      child: const MaterialApp(home: IndicesScreen()),
    ),
  );
  await t.pumpAndSettle();
}

void main() {
  test('lists 35 indices, each once, without the three our provider lacks',
      () {
    final keys = allIndices.map((e) => '${e.exchange}:${e.symbol}').toList();
    expect(keys, hasLength(35));
    expect(keys.toSet(), hasLength(35));
    for (final gone in [
      'NIFTYHEALTHCARE',
      'NIFTYCONSUMERDURABLES',
      'NIFTYOILGAS',
    ]) {
      expect(allIndices.where((e) => e.symbol == gone), isEmpty);
    }
    // The home strip and the search screen's sector chips are unchanged.
    expect(homeStripIndexSymbols(), [
      'NIFTY',
      'BANKNIFTY',
      'SENSEX',
      'FINNIFTY',
      'NIFTYNXT50',
      'MIDCPNIFTY',
    ]);
    expect(sectoralIndices.take(10).map((e) => e.fullName), [
      'Nifty Auto',
      'Nifty IT',
      'Nifty Pharma',
      'Nifty FMCG',
      'Nifty Metal',
      'Nifty Realty',
      'Nifty Energy',
      'Nifty Media',
      'Nifty PSU Bank',
      'Nifty Private Bank',
    ]);
  });

  testWidgets('prices every index when the backend answers its names',
      (t) async {
    final repo = _EchoRepository();
    await _pump(t, repo);
    // One call per exchange, with the app's own names.
    expect(repo.calls['NSE'], hasLength(28));
    expect(repo.calls['BSE'], hasLength(7));
    for (final e in allIndices) {
      expect(find.text(e.fullName), findsOneWidget);
    }
    expect(find.text('Unlisted'), findsNothing);
    expect(find.text('—'), findsNothing);
  });

  testWidgets('an index the backend lacks shows a dash, the rest a price',
      (t) async {
    // An older backend: the names it couldn't alias come back empty.
    final repo = _EchoRepository(unknown: {'NIFTYIT', 'SENSEX50'});
    await _pump(t, repo);
    expect(find.text('Unlisted'), findsNWidgets(2));
    expect(find.text('—'), findsNWidgets(2));
  });
}
