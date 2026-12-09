import 'package:material_ui/material_ui.dart';

import '../core/company_names.dart';

const _callColor = Color(0xFF22C55E);
const _putColor = Color(0xFFEF4444);
const _futColor = Color(0xFF8B5CF6);

/// True for the derivatives exchanges — equity F&O (NFO/BFO), commodities
/// (MCX/NCO) and currency (CDS). Positions/orders there are CONTRACTS, so
/// they're named by their tradingsymbol rather than a company name.
bool isFnoExchange(String exchange) =>
    exchange == 'NFO' ||
    exchange == 'BFO' ||
    exchange == 'MCX' ||
    exchange == 'NCO' ||
    exchange == 'CDS';

bool isCommodityExchange(String exchange) =>
    exchange == 'MCX' || exchange == 'NCO';

const _commodityLabels = {
  'GOLD': 'Gold', 'GOLDM': 'Gold Mini', 'GOLDTEN': 'Gold Ten',
  'GOLDGUINEA': 'Gold Guinea', 'GOLDPETAL': 'Gold Petal',
  'SILVER': 'Silver', 'SILVERM': 'Silver Mini', 'SILVERMIC': 'Silver Micro',
  'CRUDEOIL': 'Crude Oil', 'CRUDEOILM': 'Crude Oil Mini',
  'NATURALGAS': 'Natural Gas', 'NATGASMINI': 'Natural Gas Mini',
  'COPPER': 'Copper', 'ZINC': 'Zinc', 'ZINCMINI': 'Zinc Mini',
  'ALUMINIUM': 'Aluminium', 'ALUMINI': 'Aluminium Mini', 'LEAD': 'Lead',
  'LEADMINI': 'Lead Mini', 'NICKEL': 'Nickel', 'MENTHAOIL': 'Mentha Oil',
  'COTTON': 'Cotton', 'CARDAMOM': 'Cardamom',
};

/// "GOLDM" → "Gold Mini" for MCX underlyings; null when unknown.
String? commodityLabelFor(String underlying) =>
    _commodityLabels[underlying.toUpperCase()];

const _monthNames = {
  'JAN': 'Jan', 'FEB': 'Feb', 'MAR': 'Mar', 'APR': 'Apr', 'MAY': 'May',
  'JUN': 'Jun', 'JUL': 'Jul', 'AUG': 'Aug', 'SEP': 'Sep', 'OCT': 'Oct',
  'NOV': 'Nov', 'DEC': 'Dec',
};

/// BSE's one-character month in a weekly contract: 1–9, then O, N, D.
const _bseMonthCodes = {
  '1': 'Jan', '2': 'Feb', '3': 'Mar', '4': 'Apr', '5': 'May', '6': 'Jun',
  '7': 'Jul', '8': 'Aug', '9': 'Sep', 'O': 'Oct', 'N': 'Nov', 'D': 'Dec',
};

// An underlying may hold digits (NIFTYNXT50, SENSEX50, 360ONE), so the month
// is spelt out in each pattern for the name to end at the right place.
const _name = r'([A-Z0-9&\-]+?)';
const _day = r'(0[1-9]|[12]\d|3[01])';
const _month = r'(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)';
const _strike = r'(\d+(?:\.\d+)?)';

/// NSE, MCX and CDS: day, month, year. NIFTY15DEC2627400PE, GOLDM04DEC26FUT.
final _dayFirstOption = RegExp('^$_name$_day$_month(\\d{2})$_strike(CE|PE)\$');
final _dayFirstFuture = RegExp('^$_name$_day$_month(\\d{2})FUT\$');

/// BSE weekly: year, month code, day. SENSEX26D1084400CE (10 Dec 2026).
final _bseWeekly = RegExp('^$_name(\\d{2})([1-9OND])$_day$_strike(CE|PE)\$');

/// BSE monthly: year and month only. SENSEX26DEC75200PE, HCLTECH26DECFUT.
final _bseMonthlyOption = RegExp('^$_name(\\d{2})$_month$_strike(CE|PE)\$');
final _bseMonthlyFuture = RegExp('^$_name(\\d{2})${_month}FUT\$');

/// Human contract name from a broker tradingsymbol:
///
///   * NSE (NFO), MCX, CDS: "NIFTY30DEC2526000CE" → "NIFTY 30 Dec 26000 CE",
///     "GOLDM04DEC26FUT" → "GOLDM 04 Dec FUT".
///   * BSE (BFO) weekly: "SENSEX26D1084400CE" → "SENSEX 10 Dec 84400 CE".
///   * BSE monthly, whose symbol has no day: "SENSEX26DEC75200PE" →
///     "SENSEX Dec 75200 PE", "HCLTECH26DECFUT" → "HCLTECH Dec FUT".
///
/// [exchange] tells the two apart: a BSE monthly symbol also reads as an NSE
/// one ("BANKEX26DEC56800PE" as the 26th, strike 800). Without it, an NSE
/// reading whose year can't be a live contract's is passed over. Anything it
/// can't read (cash scrips) comes back unchanged.
String prettyContract(String tradingsymbol, {String? exchange}) {
  final parts = splitContract(tradingsymbol, exchange: exchange);
  return parts == null
      ? tradingsymbol
      : '${parts.underlying} ${parts.contract}';
}

/// A contract's tradingsymbol read into what it's on and the contract itself,
/// by the rules of [prettyContract]: "FORCEMOT29DEC26FUT" → (underlying:
/// "FORCEMOT", contract: "29 Dec FUT"). Null for anything it can't read.
({String underlying, String contract})? splitContract(
  String tradingsymbol, {
  String? exchange,
}) {
  final s = tradingsymbol.toUpperCase();
  final ex = exchange?.toUpperCase();
  if (ex != 'BFO') {
    final parts = _dayFirst(s, checkYear: ex == null);
    if (parts != null) return parts;
  }
  if (ex == null || ex == 'BFO') {
    final parts = _bse(s);
    if (parts != null) return parts;
  }
  return null;
}

/// A contract by the name people know it by: its company, index or
/// commodity, and the contract. "FORCEMOT29DEC26FUT" → (name: "Force
/// Motors", contract: "29 Dec FUT"); "NIFTY30DEC2526000CE" → (name: "Nifty
/// 50", contract: "30 Dec 26000 CE"); "GOLDM04DEC26FUT" on MCX → (name:
/// "Gold Mini", contract: "04 Dec FUT"). An underlying with no known name
/// keeps its ticker; on a commodity exchange, company names aren't looked
/// up, so a commodity code can't take a listed company's name. Null when
/// [tradingsymbol] isn't a contract.
({String name, String contract})? contractName(
  String tradingsymbol, {
  String? exchange,
}) {
  final parts = splitContract(tradingsymbol, exchange: exchange);
  if (parts == null) return null;
  final ex = exchange?.toUpperCase();
  final onCommodity = ex != null && isCommodityExchange(ex);
  final commodity = ex == null || onCommodity
      ? commodityLabelFor(parts.underlying)
      : null;
  return (
    name: commodity ??
        (onCommodity ? parts.underlying : companyNameFor(parts.underlying)),
    contract: parts.contract,
  );
}

typedef _Parts = ({String underlying, String contract});

_Parts? _dayFirst(String s, {required bool checkYear}) {
  // Guessing the exchange: a live contract expires within a few years.
  bool plausible(String yy) {
    if (!checkYear) return true;
    final now = DateTime.now().year % 100;
    final y = int.parse(yy);
    return y >= now - 1 && y <= now + 6;
  }

  final opt = _dayFirstOption.firstMatch(s);
  if (opt != null && plausible(opt.group(4)!)) {
    return (
      underlying: opt.group(1)!,
      contract: '${opt.group(2)} ${_monthNames[opt.group(3)]} '
          '${opt.group(5)} ${opt.group(6)}',
    );
  }
  final fut = _dayFirstFuture.firstMatch(s);
  if (fut != null && plausible(fut.group(4)!)) {
    return (
      underlying: fut.group(1)!,
      contract: '${fut.group(2)} ${_monthNames[fut.group(3)]} FUT',
    );
  }
  return null;
}

_Parts? _bse(String s) {
  final weekly = _bseWeekly.firstMatch(s);
  if (weekly != null) {
    return (
      underlying: weekly.group(1)!,
      contract: '${weekly.group(4)} ${_bseMonthCodes[weekly.group(3)]} '
          '${weekly.group(5)} ${weekly.group(6)}',
    );
  }
  final monthly = _bseMonthlyOption.firstMatch(s);
  if (monthly != null) {
    return (
      underlying: monthly.group(1)!,
      contract: '${_monthNames[monthly.group(3)]} '
          '${monthly.group(4)} ${monthly.group(5)}',
    );
  }
  final fut = _bseMonthlyFuture.firstMatch(s);
  if (fut != null) {
    return (
      underlying: fut.group(1)!,
      contract: '${_monthNames[fut.group(3)]} FUT',
    );
  }
  return null;
}

/// Option/future kind parsed from an F&O tradingsymbol suffix, with the
/// colour to render its badge in. Null for anything that isn't an option or
/// future (e.g. cash equity or a malformed symbol).
({String label, Color color})? fnoKind(String tradingsymbol) {
  final s = tradingsymbol.toUpperCase();
  if (s.endsWith('CE')) return (label: 'CALL', color: _callColor);
  if (s.endsWith('PE')) return (label: 'PUT', color: _putColor);
  if (s.endsWith('FUT')) return (label: 'FUT', color: _futColor);
  return null;
}

/// Small colour-coded CALL / PUT / FUT pill shown beside an F&O contract so a
/// holding or order reads clearly at a glance.
class FnoBadge extends StatelessWidget {
  const FnoBadge({super.key, required this.label, required this.color});
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.18),
        borderRadius: BorderRadius.circular(4),
      ),
      child: Text(
        label,
        style: TextStyle(
          color: color,
          fontSize: 9.5,
          fontWeight: FontWeight.w800,
          letterSpacing: 0.4,
        ),
      ),
    );
  }
}
