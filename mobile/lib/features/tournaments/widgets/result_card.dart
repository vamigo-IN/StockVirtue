import 'package:material_ui/material_ui.dart';

import '../../../data/models/tournament.dart';
import '../certificate_words.dart';
import 'certificate_paper.dart';

const _goldText = Color(0xFFF4CF6B);
const _upText = Color(0xFF4ADE93);
const _downText = Color(0xFFFFA598);
const _quiet = Color(0xFFB7D3C5);

/// The result as a picture for a chat or a status: the place, the return and
/// the tournament, on the website's deep green. Portrait, 4 to 5, the
/// tallest a social post shows whole. The certificate's QR code and code are
/// on it too, so it can be checked the same way.
class ResultCard extends StatelessWidget {
  const ResultCard({super.key, required this.t, required this.c, this.logo});

  static const size = Size(540, 675);

  final TournamentSummary t;
  final TournamentCertificate c;

  /// The organizer's logo, already loaded; null shows their name.
  final ImageProvider? logo;

  @override
  Widget build(BuildContext context) {
    final rank = c.rank;
    final name = c.name ?? kNamelessHolder;
    return PictureSheet(
      size: size,
      label:
          'Result card: $name, '
          '${rank == null ? 'took part' : 'finished ${ordinal(rank)} of ${grouped(c.ranked)}'}'
          ' in ${t.name}, return ${signedPct(c.returnPct)}',
      child: DecoratedBox(
        decoration: const BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color(0xFF02231A), Color(0xFF04402D), Color(0xFF066544)],
            stops: [0, 0.55, 1],
          ),
        ),
        child: CustomPaint(
          painter: const _Grid(),
          child: Padding(
            padding: const EdgeInsets.all(32),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 20,
                    vertical: 14,
                  ),
                  decoration: BoxDecoration(
                    color: Colors.white,
                    borderRadius: BorderRadius.circular(18),
                  ),
                  child: BrandRow(
                    organizer: t.organizer.name,
                    logo: logo,
                    height: 52,
                  ),
                ),
                Expanded(
                  child: FittedBox(
                    fit: BoxFit.scaleDown,
                    alignment: Alignment.centerLeft,
                    child: SizedBox(
                      width: size.width - 64,
                      child: _Result(t: t, c: c, name: name),
                    ),
                  ),
                ),
                Container(height: 1, color: const Color(0x33FFFFFF)),
                const SizedBox(height: 20),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    Expanded(
                      child: Text.rich(
                        TextSpan(
                          children: [
                            const TextSpan(
                              text: 'Check it at $kCertificateCheckSite\n',
                            ),
                            TextSpan(
                              text: '${c.code}\n',
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 17,
                                fontWeight: FontWeight.w600,
                                letterSpacing: 1,
                                fontFeatures: [FontFeature.tabularFigures()],
                              ),
                            ),
                            const TextSpan(
                              text: 'All trading used virtual money.',
                            ),
                          ],
                        ),
                        style: const TextStyle(
                          fontSize: 13.5,
                          height: 1.55,
                          color: _quiet,
                        ),
                      ),
                    ),
                    const SizedBox(width: 16),
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(12),
                      ),
                      child: QrPicture(data: c.url, size: 82.5),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Who, which place, in what, and the figures.
class _Result extends StatelessWidget {
  const _Result({required this.t, required this.c, required this.name});

  final TournamentSummary t;
  final TournamentCertificate c;
  final String name;

  @override
  Widget build(BuildContext context) {
    final rank = c.rank;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        const SizedBox(height: 18),
        Text(
          name,
          style: TextStyle(
            fontSize: name.length > 26 ? 22 : 28,
            height: 1.2,
            fontWeight: FontWeight.w700,
            letterSpacing: -0.4,
            color: Colors.white,
          ),
        ),
        const SizedBox(height: 10),
        if (rank == null)
          const Text(
            'Took part',
            style: TextStyle(
              fontSize: 72,
              height: 1.1,
              fontWeight: FontWeight.w800,
              letterSpacing: -2.6,
              color: Colors.white,
            ),
          )
        else
          // One line however big the numbers: "1,238th of 1,240".
          FittedBox(
            fit: BoxFit.scaleDown,
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.baseline,
              textBaseline: TextBaseline.alphabetic,
              children: [
                Text(
                  ordinal(rank),
                  style: TextStyle(
                    fontSize: rank > 999 ? 88 : 116,
                    height: 1,
                    fontWeight: FontWeight.w800,
                    letterSpacing: rank > 999 ? -3.4 : -5,
                    color: c.winner ? _goldText : Colors.white,
                  ),
                ),
                const SizedBox(width: 14),
                Text(
                  'of ${grouped(c.ranked)}',
                  style: const TextStyle(
                    fontSize: 26,
                    fontWeight: FontWeight.w600,
                    color: _quiet,
                  ),
                ),
              ],
            ),
          ),
        const SizedBox(height: 12),
        Text(
          t.name,
          style: TextStyle(
            fontSize: t.name.length > 40 ? 20 : 25,
            height: 1.25,
            fontWeight: FontWeight.w700,
            letterSpacing: -0.3,
            color: Colors.white,
          ),
        ),
        const SizedBox(height: 4),
        Text(
          dayRange(t.startsAt, t.endsAt),
          style: const TextStyle(fontSize: 15, height: 1.4, color: _quiet),
        ),
        if (c.trades > 0) ...[
          const SizedBox(height: 22),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _Figure(
                value: signedPct(c.returnPct),
                label: 'return',
                color: c.returnPct > 0
                    ? _upText
                    : c.returnPct < 0
                    ? _downText
                    : Colors.white,
              ),
              const SizedBox(width: 40),
              _Figure(
                value: grouped(c.trades),
                label: c.trades == 1 ? 'trade' : 'trades',
                color: Colors.white,
              ),
            ],
          ),
        ],
        const SizedBox(height: 18),
      ],
    );
  }
}

class _Figure extends StatelessWidget {
  const _Figure({
    required this.value,
    required this.label,
    required this.color,
  });

  final String value;
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(
        value,
        style: TextStyle(
          fontSize: 34,
          height: 1.15,
          fontWeight: FontWeight.w800,
          letterSpacing: -0.9,
          color: color,
          fontFeatures: const [FontFeature.tabularFigures()],
        ),
      ),
      Text(label, style: const TextStyle(fontSize: 15, color: _quiet)),
    ],
  );
}

/// The website's faint grid, stronger towards the top right.
class _Grid extends CustomPainter {
  const _Grid();

  static const _step = 54.0;

  @override
  void paint(Canvas canvas, Size size) {
    final line = Paint()
      ..strokeWidth = 1
      ..shader = const RadialGradient(
        center: Alignment(0.9, -0.5),
        radius: 1.1,
        colors: [Color(0x24FFFFFF), Color(0x00FFFFFF)],
      ).createShader(Offset.zero & size);
    for (var x = _step; x < size.width; x += _step) {
      canvas.drawLine(Offset(x, 0), Offset(x, size.height), line);
    }
    for (var y = _step; y < size.height; y += _step) {
      canvas.drawLine(Offset(0, y), Offset(size.width, y), line);
    }
  }

  @override
  bool shouldRepaint(_Grid old) => false;
}
