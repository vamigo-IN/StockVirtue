import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/widgets/fno_badge.dart';

void main() {
  group('contract names', () {
    test('NSE options and futures: day, month, year', () {
      expect(
        prettyContract('NIFTY15DEC2627400PE', exchange: 'NFO'),
        'NIFTY 15 Dec 27400 PE',
      );
      expect(
        prettyContract('NIFTY23FEB27FUT', exchange: 'NFO'),
        'NIFTY 23 Feb FUT',
      );
      // Underlyings with digits.
      expect(
        prettyContract('NIFTYNXT5025JAN27FUT', exchange: 'NFO'),
        'NIFTYNXT50 25 Jan FUT',
      );
      expect(
        prettyContract('360ONE30DEC26700CE', exchange: 'NFO'),
        '360ONE 30 Dec 700 CE',
      );
      expect(
        prettyContract('M&M30DEC263500CE', exchange: 'NFO'),
        'M&M 30 Dec 3500 CE',
      );
    });

    test('MCX and currency contracts', () {
      expect(
        prettyContract('GOLDM04DEC26FUT', exchange: 'MCX'),
        'GOLDM 04 Dec FUT',
      );
      expect(
        prettyContract('USDINR29DEC2690.5CE', exchange: 'CDS'),
        'USDINR 29 Dec 90.5 CE',
      );
    });

    test('BSE weekly options: year, month code, day', () {
      expect(
        prettyContract('SENSEX26D1084400CE', exchange: 'BFO'),
        'SENSEX 10 Dec 84400 CE',
      );
      expect(
        prettyContract('SENSEX26D1071900PE', exchange: 'BFO'),
        'SENSEX 10 Dec 71900 PE',
      );
      // Numeric month codes (Jan–Sep), and O/N for Oct/Nov.
      expect(
        prettyContract('SENSEX2710784000CE', exchange: 'BFO'),
        'SENSEX 07 Jan 84000 CE',
      );
      expect(
        prettyContract('SENSEX26N1983000PE', exchange: 'BFO'),
        'SENSEX 19 Nov 83000 PE',
      );
    });

    test('BSE monthly options and futures: no day in the symbol', () {
      expect(
        prettyContract('SENSEX26DEC75200PE', exchange: 'BFO'),
        'SENSEX Dec 75200 PE',
      );
      expect(
        prettyContract('BANKEX26DEC56800PE', exchange: 'BFO'),
        'BANKEX Dec 56800 PE',
      );
      expect(
        prettyContract('SENSEX5026DEC24300PE', exchange: 'BFO'),
        'SENSEX50 Dec 24300 PE',
      );
      expect(
        prettyContract('HYUNDAI26DEC1980CE', exchange: 'BFO'),
        'HYUNDAI Dec 1980 CE',
      );
      expect(
        prettyContract('HCLTECH26DECFUT', exchange: 'BFO'),
        'HCLTECH Dec FUT',
      );
    });

    test('without the exchange, an impossible NSE year means BSE', () {
      // Read as NSE this would be the 26th, year 75, strike 200.
      expect(prettyContract('SENSEX26DEC75200PE'), 'SENSEX Dec 75200 PE');
      expect(prettyContract('BANKEX26DEC56800PE'), 'BANKEX Dec 56800 PE');
      expect(prettyContract('SENSEX26D1084400CE'), 'SENSEX 10 Dec 84400 CE');
      expect(prettyContract('NIFTY15DEC2627400PE'), 'NIFTY 15 Dec 27400 PE');
    });

    test('anything else comes back as it was', () {
      expect(prettyContract('RELIANCE-EQ', exchange: 'NSE'), 'RELIANCE-EQ');
      expect(prettyContract('TCS'), 'TCS');
      // BSE's weekly form isn't read as NSE's.
      expect(
        prettyContract('SENSEX26D1084400CE', exchange: 'NFO'),
        'SENSEX26D1084400CE',
      );
    });
  });
}
