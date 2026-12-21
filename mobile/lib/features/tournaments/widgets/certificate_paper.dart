import 'package:material_ui/material_ui.dart';
import 'package:qr/qr.dart';

import '../../../data/models/tournament.dart';
import '../certificate_words.dart';

const _line = Color(0xFF03442D);
const _green = Color(0xFF0B7A4B);
const _gold = Color(0xFF8A6411);
const _goldLine = Color(0xFFC9A227);
const _ink = Color(0xFF0B1A13);
const _soft = Color(0xFF4A5A51);

/// One hundredth of the certificate's width, which every size is a multiple
/// of (the website's drawing has the same numbers).
const double _u = 11.23;

/// A drawing of one fixed size that becomes a picture to share: the phone's
/// text size, theme and direction don't change it.
class PictureSheet extends StatelessWidget {
  const PictureSheet({
    super.key,
    required this.size,
    required this.label,
    required this.child,
  });

  final Size size;

  /// What a screen reader says: the whole drawing is one picture.
  final String label;
  final Widget child;

  @override
  Widget build(BuildContext context) => Semantics(
    label: label,
    image: true,
    child: ExcludeSemantics(
      child: MediaQuery(
        data: const MediaQueryData(),
        child: Directionality(
          textDirection: TextDirection.ltr,
          child: DefaultTextStyle(
            style: const TextStyle(
              fontFamily: 'Inter',
              color: _ink,
              fontWeight: FontWeight.w400,
              decoration: TextDecoration.none,
              leadingDistribution: TextLeadingDistribution.even,
            ),
            child: SizedBox.fromSize(size: size, child: child),
          ),
        ),
      ),
    ),
  );
}

/// The organizer's logo (their name without one) × StockVirtue's logo, with
/// the "×" in the middle.
class BrandRow extends StatelessWidget {
  const BrandRow({
    super.key,
    required this.organizer,
    required this.logo,
    required this.height,
  });

  final String organizer;

  /// The organizer's logo, already loaded; null shows their name.
  final ImageProvider? logo;
  final double height;

  @override
  Widget build(BuildContext context) {
    final logo = this.logo;
    return SizedBox(
      height: height,
      child: Row(
        children: [
          Expanded(
            child: logo == null
                ? Text(
                    organizer,
                    textAlign: TextAlign.right,
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontSize: height * (organizer.length > 34 ? 0.257 : 0.34),
                      height: 1.15,
                      fontWeight: FontWeight.w700,
                    ),
                  )
                : Image(
                    image: logo,
                    height: height,
                    fit: BoxFit.contain,
                    alignment: Alignment.centerRight,
                    filterQuality: FilterQuality.medium,
                  ),
          ),
          Padding(
            padding: EdgeInsets.symmetric(horizontal: height * 0.324),
            child: Text(
              '×',
              style: TextStyle(
                fontSize: height * 0.35,
                height: 1,
                color: _soft,
              ),
            ),
          ),
          Expanded(
            child: Image.asset(
              'assets/brand/logo-on-light.png',
              height: height * 0.7,
              fit: BoxFit.contain,
              alignment: Alignment.centerLeft,
              filterQuality: FilterQuality.medium,
            ),
          ),
        ],
      ),
    );
  }
}

/// A QR code that opens [data]. Keep some white around it.
class QrPicture extends StatelessWidget {
  const QrPicture({super.key, required this.data, required this.size});

  final String data;
  final double size;

  @override
  Widget build(BuildContext context) =>
      CustomPaint(size: Size.square(size), painter: _QrPainter(data));
}

class _QrPainter extends CustomPainter {
  _QrPainter(this.data)
    : _image = QrImage(
        QrCode.fromData(data: data, errorCorrectLevel: QrErrorCorrectLevel.M),
      );

  final String data;
  final QrImage _image;

  @override
  void paint(Canvas canvas, Size size) {
    final n = _image.moduleCount;
    final side = size.width / n;
    // Whole runs, without anti-aliasing: no thin white lines between them.
    final ink = Paint()
      ..color = const Color(0xFF111714)
      ..isAntiAlias = false;
    for (var y = 0; y < n; y++) {
      var x = 0;
      while (x < n) {
        if (!_image.isDark(y, x)) {
          x++;
          continue;
        }
        var end = x + 1;
        while (end < n && _image.isDark(y, end)) {
          end++;
        }
        canvas.drawRect(
          Rect.fromLTRB(x * side, y * side, end * side, (y + 1) * side),
          ink,
        );
        x = end;
      }
    }
  }

  @override
  bool shouldRepaint(_QrPainter old) => old.data != data;
}

/// A tournament certificate: A4, landscape, green for everyone and gold for
/// the first three. The website draws the same one on the page its QR code
/// opens (web/src/components/site/tournaments/Certificate.tsx). Keep the two
/// alike: people compare what they were shown with that page.
class CertificatePaper extends StatelessWidget {
  const CertificatePaper({
    super.key,
    required this.t,
    required this.c,
    this.logo,
  });

  static const size = Size(1123, 794);

  final TournamentSummary t;
  final TournamentCertificate c;

  /// The organizer's logo, already loaded; null shows their name.
  final ImageProvider? logo;

  @override
  Widget build(BuildContext context) {
    const small = TextStyle(fontSize: 1.75 * _u, height: 1.5, color: _soft);
    const strong = TextStyle(color: _ink, fontWeight: FontWeight.w700);
    final name = c.name ?? kNamelessHolder;
    final rank = c.rank;
    final title = c.winner
        ? 'Certificate of Achievement'
        : 'Certificate of Participation';
    return PictureSheet(
      size: size,
      label:
          '$title: $name, for ${achievement(c)} in ${t.name}, hosted by '
          '${t.organizer.name}',
      child: ColoredBox(
        color: Colors.white,
        child: Stack(
          children: [
            // The frame: a thick line and a thin one inside it.
            const _Frame(inset: 1.8 * _u, width: 0.45 * _u, color: _line),
            _Frame(
              inset: 2.7 * _u,
              width: (c.winner ? 0.22 : 0.12) * _u,
              color: c.winner ? _goldLine : _line,
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(
                6.4 * _u,
                5.2 * _u,
                6.4 * _u,
                4.6 * _u,
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  BrandRow(
                    organizer: t.organizer.name,
                    logo: logo,
                    height: 7.4 * _u,
                  ),
                  Expanded(
                    // Two long names in a tall script still fit.
                    child: FittedBox(
                      fit: BoxFit.scaleDown,
                      child: SizedBox(
                        width: size.width - 12.8 * _u,
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              title,
                              style: TextStyle(
                                fontSize: 3.7 * _u,
                                height: 1.1,
                                fontWeight: FontWeight.w800,
                                letterSpacing: -0.074 * _u,
                                color: c.winner ? _gold : _green,
                              ),
                            ),
                            const SizedBox(height: 2.2 * _u),
                            const Text('This certifies that', style: small),
                            const SizedBox(height: 0.9 * _u),
                            Container(
                              padding: const EdgeInsets.fromLTRB(
                                3 * _u,
                                0,
                                3 * _u,
                                0.9 * _u,
                              ),
                              decoration: const BoxDecoration(
                                border: Border(
                                  bottom: BorderSide(
                                    width: 0.14 * _u,
                                    color: Color(0xFFC9D6CE),
                                  ),
                                ),
                              ),
                              child: Text(
                                name,
                                textAlign: TextAlign.center,
                                style: TextStyle(
                                  fontSize: (name.length > 26 ? 3.5 : 5.1) * _u,
                                  height: 1.15,
                                  fontWeight: FontWeight.w800,
                                  letterSpacing:
                                      (name.length > 26 ? -0.07 : -0.1) * _u,
                                ),
                              ),
                            ),
                            const SizedBox(height: 1.3 * _u),
                            if (c.winner)
                              Text.rich(
                                TextSpan(
                                  children: [
                                    const TextSpan(text: 'finished '),
                                    TextSpan(
                                      text: ordinal(rank!),
                                      style: strong,
                                    ),
                                    TextSpan(
                                      text: ' of ${grouped(c.ranked)} in',
                                    ),
                                  ],
                                ),
                                style: small,
                              )
                            else
                              const Text('took part in', style: small),
                            const SizedBox(height: 0.5 * _u),
                            Text(
                              t.name,
                              textAlign: TextAlign.center,
                              style: TextStyle(
                                fontSize: (t.name.length > 40 ? 2.1 : 2.9) * _u,
                                height: 1.2,
                                fontWeight: FontWeight.w700,
                                letterSpacing: -0.04 * _u,
                              ),
                            ),
                            const SizedBox(height: 0.6 * _u),
                            Text.rich(
                              TextSpan(
                                children: [
                                  if (c.winner && c.returnPct > 0) ...[
                                    const TextSpan(text: 'with a return of '),
                                    TextSpan(
                                      text: signedPct(c.returnPct),
                                      style: strong,
                                    ),
                                    const TextSpan(text: ', '),
                                  ],
                                  TextSpan(
                                    text: dayRange(t.startsAt, t.endsAt),
                                  ),
                                ],
                              ),
                              textAlign: TextAlign.center,
                              style: small,
                            ),
                            if (!c.winner && rank != null) ...[
                              const SizedBox(height: 0.8 * _u),
                              Text(
                                'Finished ${ordinal(rank)} of '
                                '${grouped(c.ranked)}',
                                style: const TextStyle(
                                  fontSize: 1.5 * _u,
                                  height: 1.4,
                                  color: _soft,
                                ),
                              ),
                            ],
                          ],
                        ),
                      ),
                    ),
                  ),
                  DefaultTextStyle.merge(
                    style: const TextStyle(
                      fontSize: 1.3 * _u,
                      height: 1.5,
                      color: _soft,
                    ),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.end,
                      children: [
                        Expanded(
                          child: Text.rich(
                            TextSpan(
                              children: [
                                const TextSpan(text: 'Hosted by '),
                                TextSpan(text: t.organizer.name, style: strong),
                                TextSpan(
                                  text:
                                      ' on StockVirtue\n'
                                      'Issued ${dayText(c.issuedAt)}. All '
                                      'trading used virtual money.',
                                ),
                              ],
                            ),
                          ),
                        ),
                        const SizedBox(width: 3 * _u),
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.end,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Text('Check it at $kCertificateCheckSite'),
                            Text(
                              c.code,
                              style: const TextStyle(
                                fontSize: 1.6 * _u,
                                color: _ink,
                                fontWeight: FontWeight.w600,
                                letterSpacing: 0.1 * _u,
                                fontFeatures: [FontFeature.tabularFigures()],
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(width: 1.4 * _u),
                        QrPicture(data: c.url, size: 8.4 * _u),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _Frame extends StatelessWidget {
  const _Frame({required this.inset, required this.width, required this.color});

  final double inset;
  final double width;
  final Color color;

  @override
  Widget build(BuildContext context) => Positioned.fill(
    left: inset,
    top: inset,
    right: inset,
    bottom: inset,
    child: DecoratedBox(
      decoration: BoxDecoration(
        border: Border.all(width: width, color: color),
      ),
    ),
  );
}
