import '../../core/market_calendar.dart';
import '../../core/money_format.dart';
import '../../data/models/tournament.dart';
import '../market/market_calendar_text.dart';

/// What certificates and result cards say. The website's check page says the
/// same (web/src/tournaments/format.ts).

/// On a certificate until its holder gives a name.
const kNamelessHolder = 'StockVirtue trader';

/// The longest name the server takes.
const kHolderNameMax = 60;

/// Where anyone types a certificate's code to check it.
const kCertificateCheckSite = 'stockvirtue.com/certificate';

/// "1st", "2nd", "3rd", "11th", "22nd", "1,240th".
String ordinal(int n) {
  final tens = n % 100;
  final ending = tens >= 11 && tens <= 13
      ? 'th'
      : switch (n % 10) {
          1 => 'st',
          2 => 'nd',
          3 => 'rd',
          _ => 'th',
        };
  return '${grouped(n)}$ending';
}

/// "1,240".
String grouped(int n) => formatInrPlain(n.toDouble(), decimals: 0);

/// "+12.50%", "−3.10%" or "0.00%".
String signedPct(double v) {
  final text = '${v.abs().toStringAsFixed(2)}%';
  if (text == '0.00%') return text;
  return v > 0 ? '+$text' : '−$text';
}

/// "8 Nov 2026", in India's time.
String dayText(DateTime at) => dateText(IstMoment.at(at).date);

/// "21 Oct 2026 to 11 Nov 2026", or the one day.
String dayRange(DateTime from, DateTime to) {
  final a = dayText(from);
  final b = dayText(to);
  return a == b ? a : '$a to $b';
}

/// What the holder did: "finishing 1st of 120" or "taking part".
String achievement(TournamentCertificate c) => c.winner
    ? 'finishing ${ordinal(c.rank!)} of ${grouped(c.ranked)}'
    : 'taking part';

/// The message that goes out with the picture.
String certificateMessage(TournamentSummary t, TournamentCertificate c) {
  final did = c.rank == null
      ? 'I took part in ${t.name}'
      : 'I finished ${ordinal(c.rank!)} of ${grouped(c.ranked)} in ${t.name}';
  return '$did, a StockVirtue trading tournament with virtual money, hosted '
      'by ${t.organizer.name}.\n\nCheck my certificate: ${c.url}';
}

/// "stockvirtue-certificate-winter-bull-run.png"; [kind] is "certificate"
/// or "result".
String certificateFileName(String kind, TournamentSummary t) {
  final words = t.name
      .toLowerCase()
      .replaceAll(RegExp('[^a-z0-9]+'), '-')
      .replaceAll(RegExp(r'^-+|-+$'), '');
  final short = words.length > 40 ? words.substring(0, 40) : words;
  return 'stockvirtue-$kind-${short.isEmpty ? 'tournament' : short}.png';
}
