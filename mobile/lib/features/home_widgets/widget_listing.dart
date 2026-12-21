import '../../core/company_names.dart';
import '../../data/models/watchlist.dart';
import '../../widgets/fno_badge.dart';
import '../home/indices_universe.dart';

/// What a home-screen widget needs of a stock, index or contract: what the
/// app's pages open it by, and how the widget names it. The widget draws
/// [label] in bold and [detail] beside it, small.
Map<String, Object?> widgetListing({
  required String symbol,
  required String tradingsymbol,
  required String symboltoken,
  required String exchange,
}) {
  final cash = exchange == 'NSE' || exchange == 'BSE';
  final index = cash && isWidgetIndex(symbol, symboltoken);
  final contract = isFnoExchange(exchange)
      ? contractName(tradingsymbol, exchange: exchange)
      : null;
  final String label;
  if (contract != null) {
    // By its ticker, as a share is on the widgets ("NIFTY", "RELIANCE"): a
    // company's name took the room of the contract's strike and CE or PE.
    // A commodity by its name ("Gold Mini"), which is short.
    label = isCommodityExchange(exchange)
        ? contract.name
        : splitContract(tradingsymbol, exchange: exchange)!.underlying;
  } else if (isFnoExchange(exchange)) {
    label = prettyContract(tradingsymbol, exchange: exchange);
  } else {
    label = index ? companyNameFor(symbol) : symbol;
  }
  return {
    'symbol': symbol,
    'tradingsymbol': tradingsymbol,
    'symboltoken': symboltoken,
    'exchange': exchange,
    'label': label,
    // A share on BSE says so: NSE is what people expect.
    'detail':
        contract?.contract ??
        (cash && !index && exchange == 'BSE' ? 'BSE' : ''),
    'index': index,
    // How the server finds a share again after NSE gives it a new token. A
    // contract's never changes, and its name would find other contracts.
    'name': cash ? symbol : '',
  };
}

/// An index (points, not rupees): by its token where Angel One numbers
/// indices, else by the app's list of them.
bool isWidgetIndex(String symbol, String symboltoken) =>
    symboltoken.startsWith('99926') ||
    symboltoken.startsWith('99919') ||
    isIndexSymbol(symbol);

/// A price the app already has, in the server's shape (GET /home-widgets),
/// so a new widget shows it at once.
Map<String, Object?> widgetSeed({
  required String exchange,
  required String symboltoken,
  required double price,
  required double change,
  required double changePct,
  required bool open,
}) => {
  'exchange': exchange,
  'token': symboltoken,
  'price': price,
  'change': change,
  'changePct': changePct,
  'open': open,
};

/// A list widget's settings for [list].
Map<String, Object?> listWidgetConfig(Watchlist list) => {
  'kind': 'list',
  'listId': list.id,
  'title': list.name,
  'listings': [for (final item in list.items) _itemListing(item)],
};

/// Every watchlist, as list widgets follow them (by id).
Map<String, Map<String, Object?>> widgetLists(List<Watchlist> lists) => {
  for (final list in lists)
    list.id: {
      'title': list.name,
      'listings': [for (final item in list.items) _itemListing(item)],
    },
};

Map<String, Object?> _itemListing(WatchlistItem item) => widgetListing(
  symbol: item.symbol,
  tradingsymbol: item.tradingsymbol,
  symboltoken: item.symboltoken,
  exchange: item.exchange,
);
