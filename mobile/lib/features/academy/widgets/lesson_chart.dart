import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../lesson_chart_scene.dart';

/// A lesson chart (a chart card's [ChartScene]), painted the way the
/// website's SVG drawer draws it (backend learn/academy-chart-svg.ts): the
/// same panels, layers and rules for where the words go, measured here with
/// the app's own text. Colours come from the theme, so a chart suits the
/// light and the dark look; it reads as one image to a screen reader, which
/// says the scene's description.
class LessonChartView extends StatelessWidget {
  const LessonChartView({super.key, required this.scene});
  final ChartScene scene;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final market = context.market;
    final palette = ChartPalette(
      up: market.up,
      down: market.down,
      accent: scheme.primary,
      blue: market.info,
      amber: market.warning,
      purple: market.violet,
      muted: scheme.onSurfaceVariant,
      grid: scheme.onSurface.withValues(alpha: 0.09),
      text: scheme.onSurface,
      text2: scheme.onSurfaceVariant,
      halo: scheme.surface,
    );
    // Larger text grows the chart's words, up to a point: past it they
    // would crowd the drawing out.
    final scaler = MediaQuery.textScalerOf(context).clamp(maxScaleFactor: 1.3);
    return LayoutBuilder(
      builder: (context, box) {
        final width = box.maxWidth.isFinite ? box.maxWidth : 360.0;
        final wide = width >= 560;
        final painter = _ChartPainter(
          scene: scene,
          palette: palette,
          width: width,
          wide: wide,
          font: scaler.scale(wide ? 12 : 11),
        );
        return Semantics(
          image: true,
          label: scene.alt,
          child: ExcludeSemantics(
            child: CustomPaint(
              size: Size(width, painter.height),
              painter: painter,
            ),
          ),
        );
      },
    );
  }
}

/// The theme's colours for a chart's tones and its words.
@immutable
class ChartPalette {
  const ChartPalette({
    required this.up,
    required this.down,
    required this.accent,
    required this.blue,
    required this.amber,
    required this.purple,
    required this.muted,
    required this.grid,
    required this.text,
    required this.text2,
    required this.halo,
  });

  final Color up;
  final Color down;
  final Color accent;
  final Color blue;
  final Color amber;
  final Color purple;
  final Color muted;
  final Color grid;
  final Color text;
  final Color text2;

  /// Behind the words drawn over the chart, so they stay readable.
  final Color halo;

  Color tone(ChartTone t) => switch (t) {
    ChartTone.up => up,
    ChartTone.down => down,
    ChartTone.accent => accent,
    ChartTone.blue => blue,
    ChartTone.amber => amber,
    ChartTone.purple => purple,
    ChartTone.muted => muted,
  };

  @override
  bool operator ==(Object other) =>
      other is ChartPalette &&
      other.up == up &&
      other.down == down &&
      other.accent == accent &&
      other.blue == blue &&
      other.amber == amber &&
      other.purple == purple &&
      other.muted == muted &&
      other.grid == grid &&
      other.text == text &&
      other.text2 == text2 &&
      other.halo == halo;

  @override
  int get hashCode => Object.hash(
    up,
    down,
    accent,
    blue,
    amber,
    purple,
    muted,
    grid,
    text,
    text2,
    halo,
  );
}

enum _Anchor { start, middle, end }

/// A legend entry above the main panel; [plain] is the y axis's title
/// (words only, no swatch).
class _Cell {
  const _Cell(
    this.label,
    this.width, {
    this.tone = ChartTone.muted,
    this.dash = false,
    this.plain = false,
  });
  final String label;
  final double width;
  final ChartTone tone;
  final bool dash;
  final bool plain;
}

typedef _Scale = double Function(double v);

class _ChartPainter extends CustomPainter {
  _ChartPainter({
    required this.scene,
    required this.palette,
    required this.width,
    required this.wide,
    required this.font,
  }) {
    var widest = 0.0;
    for (final p in scene.panels) {
      for (final t in p.yTicks) {
        widest = math.max(widest, _measure(t.label));
      }
    }
    // The y axis's numbers sit right of the plot.
    _axis = math.max(28.0, widest + 10);
    height = _run(null);
  }

  final ChartScene scene;
  final ChartPalette palette;
  final double width;
  final bool wide;
  final double font;

  /// The whole chart's height at [width].
  late final double height;
  late final double _axis;

  double get _left => wide ? 6 : 2;
  double get _row => font * 1.8;
  double get _gap => wide ? 14 : 12;
  double get _main => wide ? 280 : (width * 0.6).clamp(190, 240).toDouble();
  double get _panelHeight => wide ? 90 : 74;

  @override
  void paint(Canvas canvas, Size size) => _run(canvas);

  @override
  bool shouldRepaint(_ChartPainter old) =>
      old.scene != scene ||
      old.palette != palette ||
      old.width != width ||
      old.font != font;

  /// Lays the chart out top to bottom, drawing it when there's a canvas;
  /// the height it took either way.
  double _run(Canvas? canvas) {
    final left = _left;
    final right = width - _axis;
    final plotW = right - left;
    // Room above the top: the highest number on the y axis is centred on
    // its line.
    var y = (font * 0.75).ceilToDouble();

    // x: candle, line and bar charts by number, x–y charts by value (with
    // a margin).
    final slots = scene.slots;
    final span = scene.xMax - scene.xMin == 0 ? 1.0 : scene.xMax - scene.xMin;
    final xPad = slots == null ? span * 0.04 : 0.0;
    double xOf(double v) =>
        left + ((v - scene.xMin + xPad) / (span + 2 * xPad)) * plotW;
    final slotW = slots == null ? 0.0 : plotW / slots;

    for (var i = 0; i < scene.panels.length; i++) {
      final panel = scene.panels[i];
      final first = i == 0;
      if (first) {
        // The main panel's legend (and the y title) sits above it.
        final rows = _legendRows(panel, plotW);
        for (final row in rows) {
          y += _row;
          var cx = left;
          for (final cell in row) {
            if (canvas != null) _legendCell(canvas, cell, cx, y - 6);
            cx += cell.width + 16;
          }
        }
        if (rows.isNotEmpty) y += 6;
      } else {
        y += _gap;
      }
      final h = first ? _main : (_panelHeight * panel.weight).roundToDouble();
      if (canvas != null) {
        _panel(
          canvas,
          panel,
          Rect.fromLTRB(left, y, right, y + h),
          xOf,
          slotW,
          first,
        );
      }
      y += h;
    }

    // The x axis: words under it, and its title.
    final ticks = _fitTicks(xOf);
    if (ticks.isNotEmpty) {
      y += font + 8;
      if (canvas != null) {
        for (final (tick, w) in ticks) {
          final tx = xOf(tick.at);
          final anchor = tx - w / 2 < 0
              ? _Anchor.start
              : tx + w / 2 > width
              ? _Anchor.end
              : _Anchor.middle;
          _label(
            canvas,
            tick.label,
            tx,
            y,
            anchor: anchor,
            color: palette.text2,
          );
        }
      }
    }
    final xTitle = scene.xTitle;
    if (xTitle != null) {
      y += font + 8;
      if (canvas != null) {
        _label(
          canvas,
          '$xTitle →',
          left + plotW / 2,
          y,
          anchor: _Anchor.middle,
          color: palette.text2,
        );
      }
    }
    return y + 6;
  }

  List<List<_Cell>> _legendRows(ScenePanel panel, double maxWidth) {
    final yTitle = scene.yTitle;
    final cells = [
      if (yTitle != null) _Cell(yTitle, _measure(yTitle), plain: true),
      for (final l in panel.legend)
        _Cell(l.label, _measure(l.label) + 22, tone: l.tone, dash: l.dash),
    ];
    final rows = <List<_Cell>>[];
    var used = 0.0;
    for (final cell in cells) {
      if (rows.isEmpty || (used > 0 && used + cell.width > maxWidth)) {
        rows.add([]);
        used = 0;
      }
      rows.last.add(cell);
      used += cell.width + 16;
    }
    return rows;
  }

  void _legendCell(Canvas canvas, _Cell cell, double x0, double yMid) {
    final baseline = yMid + font * 0.35;
    if (cell.plain) {
      _label(canvas, cell.label, x0, baseline, color: palette.text2);
      return;
    }
    _line(
      canvas,
      Offset(x0, yMid),
      Offset(x0 + 16, yMid),
      palette.tone(cell.tone),
      2.5,
      dash: cell.dash,
    );
    _label(canvas, cell.label, x0 + 22, baseline, color: palette.text);
  }

  /// The x labels that fit, each with its width: one that would overlap
  /// the one before is left out.
  List<(ChartTick, double)> _fitTicks(_Scale xOf) {
    final out = <(ChartTick, double)>[];
    var lastEnd = double.negativeInfinity;
    for (final t in scene.xTicks) {
      final w = _measure(t.label);
      final start = xOf(t.at) - w / 2;
      if (start < lastEnd + 6) continue;
      out.add((t, w));
      lastEnd = start + w;
    }
    return out;
  }

  void _panel(
    Canvas canvas,
    ScenePanel panel,
    Rect r,
    _Scale xOf,
    double slotW,
    bool first,
  ) {
    final span = panel.yMax - panel.yMin == 0 ? 1.0 : panel.yMax - panel.yMin;
    double yOf(double v) => r.bottom - ((v - panel.yMin) / span) * r.height;

    // Grid and the y axis's numbers.
    final grid = _stroke(palette.grid, 1);
    for (final t in panel.yTicks) {
      final ty = yOf(t.at);
      if (ty < r.top - 0.5 || ty > r.bottom + 0.5) continue;
      canvas.drawLine(Offset(r.left, ty), Offset(r.right, ty), grid);
      _label(
        canvas,
        t.label,
        r.right + 6,
        ty + font * 0.35,
        color: palette.text2,
      );
    }
    canvas.drawLine(r.bottomLeft, r.bottomRight, grid);

    // Words go on top of every shape, in the order they were placed.
    final labels = <void Function()>[];
    for (final layer in panel.layers) {
      _layer(canvas, layer, r, xOf, yOf, slotW, labels);
    }

    // An indicator panel's name and legend, top left.
    if (!first && (panel.title != null || panel.legend.isNotEmpty)) {
      var cx = r.left + 4;
      final ty = r.top + font + 2;
      final title = panel.title;
      if (title != null) {
        final at = cx;
        labels.add(
          () => _label(
            canvas,
            title,
            at,
            ty,
            color: palette.text,
            bold: true,
            halo: true,
          ),
        );
        cx += _measure(title, bold: true) + 14;
      }
      for (final l in panel.legend) {
        final at = cx;
        labels.add(() {
          final mid = ty - font * 0.35;
          _line(
            canvas,
            Offset(at, mid),
            Offset(at + 14, mid),
            palette.tone(l.tone),
            2.5,
          );
          _label(canvas, l.label, at + 18, ty, color: palette.text, halo: true);
        });
        cx += _measure(l.label) + 32;
      }
    }
    for (final draw in labels) {
      draw();
    }
  }

  void _layer(
    Canvas canvas,
    SceneLayer layer,
    Rect r,
    _Scale xOf,
    _Scale yOf,
    double slotW,
    List<void Function()> labels,
  ) {
    switch (layer) {
      case ZoneLayer z:
        final color = palette.tone(z.tone);
        final y1 = yOf(z.y2);
        final y2 = yOf(z.y1);
        canvas.drawRect(
          Rect.fromLTWH(r.left, y1, r.width, math.max(1.0, y2 - y1)),
          Paint()..color = color.withValues(alpha: 0.12),
        );
        final label = z.label;
        if (label != null) {
          labels.add(
            () => _label(
              canvas,
              label,
              r.left + 6,
              math.max(r.top + font, y1 + font + 2),
              color: color,
              bold: true,
              halo: true,
            ),
          );
        }
      case VSpanLayer v:
        final color = palette.tone(v.tone);
        final x1 = math.max(r.left, xOf(v.x1));
        final x2 = math.min(r.right, xOf(v.x2));
        canvas.drawRect(
          Rect.fromLTWH(x1, r.top, math.max(1.0, x2 - x1), r.height),
          Paint()..color = color.withValues(alpha: 0.1),
        );
        final label = v.label;
        if (label != null) {
          labels.add(
            () => _label(
              canvas,
              label,
              (x1 + x2) / 2,
              r.top + font + 2,
              anchor: _Anchor.middle,
              color: color,
              bold: true,
              halo: true,
            ),
          );
        }
      case BandLayer b:
        // Each run of known values is one closed shape.
        final path = Path();
        var start = -1;
        for (var i = 0; i <= b.hi.length; i++) {
          final ok = i < b.hi.length && b.hi[i] != null && b.lo[i] != null;
          if (ok && start < 0) start = i;
          if (!ok && start >= 0) {
            path.moveTo(xOf(start.toDouble()), yOf(b.hi[start]!));
            for (var j = start + 1; j < i; j++) {
              path.lineTo(xOf(j.toDouble()), yOf(b.hi[j]!));
            }
            for (var j = i - 1; j >= start; j--) {
              path.lineTo(xOf(j.toDouble()), yOf(b.lo[j]!));
            }
            path.close();
            start = -1;
          }
        }
        canvas.drawPath(
          path,
          Paint()..color = palette.tone(b.tone).withValues(alpha: 0.1),
        );
      case BarsLayer b:
        final names = b.labels;
        final w = math.max(1.0, slotW * (names != null ? 0.56 : 0.66));
        final base = yOf(b.base);
        for (var i = 0; i < b.ys.length; i++) {
          final v = b.ys[i];
          if (v == null) continue;
          final cx = xOf(i.toDouble());
          final vy = yOf(v);
          final rect = Rect.fromLTWH(
            cx - w / 2,
            math.min(vy, base),
            w,
            math.max(1.0, (base - vy).abs()),
          );
          final tone = i < b.tones.length ? b.tones[i] : ChartTone.accent;
          final paint = Paint()
            ..color = palette.tone(tone).withValues(alpha: 0.8);
          if (names != null) {
            canvas.drawRRect(
              RRect.fromRectAndRadius(rect, const Radius.circular(3)),
              paint,
            );
          } else {
            canvas.drawRect(rect, paint);
          }
          final text = names != null && i < names.length ? names[i] : '';
          if (text.isNotEmpty) {
            final ly = v >= b.base ? vy - 6 : vy + font + 4;
            labels.add(
              () => _label(
                canvas,
                text,
                cx,
                ly,
                anchor: _Anchor.middle,
                color: palette.text,
                halo: true,
              ),
            );
          }
        }
      case CandlesLayer k:
        final bw = (slotW * 0.62).clamp(1.0, 18.0).toDouble();
        for (var i = 0; i < k.o.length; i++) {
          final o = k.o[i];
          final c = k.c[i];
          final color = c >= o ? palette.up : palette.down;
          final cx = xOf(i.toDouble());
          canvas.drawLine(
            Offset(cx, yOf(k.h[i])),
            Offset(cx, yOf(k.l[i])),
            _stroke(color, 1.2),
          );
          final top = yOf(math.max(o, c));
          canvas.drawRect(
            Rect.fromLTWH(
              cx - bw / 2,
              top,
              bw,
              math.max(1.0, yOf(math.min(o, c)) - top),
            ),
            Paint()..color = color,
          );
        }
      case LineLayer l:
        final color = palette.tone(l.tone);
        final xs = l.xs;
        // Runs of points without gaps (an indicator's warm-up is a gap).
        final runs = <List<Offset>>[];
        var run = <Offset>[];
        for (var i = 0; i < l.ys.length; i++) {
          final v = l.ys[i];
          if (v == null) {
            if (run.isNotEmpty) runs.add(run);
            run = <Offset>[];
            continue;
          }
          run.add(Offset(xOf(xs != null ? xs[i] : i.toDouble()), yOf(v)));
        }
        if (run.isNotEmpty) runs.add(run);
        if (l.area) {
          // Shaded down to the panel's floor.
          final fill = Paint()..color = color.withValues(alpha: 0.14);
          for (final pts in runs) {
            canvas.drawPath(
              _polyline(pts)
                ..lineTo(pts.last.dx, r.bottom)
                ..lineTo(pts.first.dx, r.bottom)
                ..close(),
              fill,
            );
          }
        }
        final stroke = _stroke(color, l.thin ? 1.6 : 2.2)
          ..strokeJoin = StrokeJoin.round
          ..strokeCap = StrokeCap.round;
        for (final pts in runs) {
          final path = _polyline(pts);
          canvas.drawPath(l.dash ? _dashed(path) : path, stroke);
        }
      case HLineLayer h:
        final ly = yOf(h.y);
        if (ly < r.top - 0.5 || ly > r.bottom + 0.5) return;
        final color = palette.tone(h.tone);
        _line(
          canvas,
          Offset(r.left, ly),
          Offset(r.right, ly),
          color,
          1.4,
          dash: h.dash,
        );
        final label = h.label;
        if (label != null) {
          final below = ly - font - 4 < r.top;
          final start = h.labelAtStart;
          labels.add(
            () => _label(
              canvas,
              label,
              start ? r.left + 4 : r.right - 4,
              below ? ly + font + 2 : ly - 5,
              anchor: start ? _Anchor.start : _Anchor.end,
              color: color,
              bold: true,
              halo: true,
            ),
          );
        }
      case SegLayer s:
        final color = palette.tone(s.tone);
        final x2 = xOf(s.x2);
        final y2 = yOf(s.y2);
        _line(
          canvas,
          Offset(xOf(s.x1), yOf(s.y1)),
          Offset(x2, y2),
          color,
          2,
          dash: s.dash,
        );
        final label = s.label;
        if (label != null) {
          final toRight = x2 + 6 + _measure(label, bold: true) <= r.right;
          final lx = toRight ? x2 + 6 : math.max(r.left + 2, x2 - 6);
          final ly = y2 < r.top + font + 4 ? y2 + font + 4 : y2 - 6;
          labels.add(
            () => _label(
              canvas,
              label,
              lx,
              ly,
              anchor: toRight ? _Anchor.start : _Anchor.end,
              color: color,
              bold: true,
              halo: true,
            ),
          );
        }
      case MarkLayer m:
        // A small triangle pointing at the candle, the words beyond it.
        final color = palette.tone(m.tone);
        final mx = xOf(m.x);
        final my = yOf(m.y);
        const s = 6.0;
        final tip = m.above ? my - 5 : my + 5;
        final back = m.above ? tip - s * 1.4 : tip + s * 1.4;
        final triangle = Path()
          ..moveTo(mx, tip)
          ..lineTo(mx - s, back)
          ..lineTo(mx + s, back)
          ..close();
        final w = _measure(m.label, bold: true);
        final anchor = mx - w / 2 < r.left
            ? _Anchor.start
            : mx + w / 2 > r.right
            ? _Anchor.end
            : _Anchor.middle;
        final lx = switch (anchor) {
          _Anchor.start => math.max(r.left + 2, mx - s),
          _Anchor.end => math.min(r.right - 2, mx + s),
          _Anchor.middle => mx,
        };
        final ly = m.above ? back - 5 : back + font + 1;
        labels.add(() {
          canvas.drawPath(triangle, Paint()..color = color);
          _label(
            canvas,
            m.label,
            lx,
            ly,
            anchor: anchor,
            color: color,
            bold: true,
            halo: true,
          );
        });
    }
  }

  // ── Drawing helpers ────────────────────────────────────────────────────

  Paint _stroke(Color color, double width) => Paint()
    ..style = PaintingStyle.stroke
    ..strokeWidth = width
    ..color = color;

  void _line(
    Canvas canvas,
    Offset a,
    Offset b,
    Color color,
    double width, {
    bool dash = false,
  }) {
    final paint = _stroke(color, width);
    if (!dash) {
      canvas.drawLine(a, b, paint);
      return;
    }
    canvas.drawPath(
      _dashed(
        Path()
          ..moveTo(a.dx, a.dy)
          ..lineTo(b.dx, b.dy),
      ),
      paint,
    );
  }

  Path _polyline(List<Offset> points) {
    final path = Path()..moveTo(points.first.dx, points.first.dy);
    for (final p in points.skip(1)) {
      path.lineTo(p.dx, p.dy);
    }
    return path;
  }

  /// [source] as 6-long dashes with 4-long gaps (the website's dash).
  Path _dashed(Path source) {
    final out = Path();
    for (final metric in source.computeMetrics()) {
      var d = 0.0;
      while (d < metric.length) {
        final end = math.min(d + 6, metric.length);
        out.addPath(metric.extractPath(d, end), Offset.zero);
        d = end + 4;
      }
    }
    return out;
  }

  TextStyle _style({required bool bold, Color? color, Paint? foreground}) =>
      TextStyle(
        fontFamily: 'Inter',
        fontSize: font,
        height: 1,
        fontWeight: bold ? FontWeight.w600 : FontWeight.w400,
        fontFeatures: const [FontFeature.tabularFigures()],
        color: color,
        foreground: foreground,
      );

  TextPainter _text(String text, TextStyle style) => TextPainter(
    text: TextSpan(text: text, style: style),
    textDirection: TextDirection.ltr,
    maxLines: 1,
  )..layout();

  double _measure(String text, {bool bold = false}) {
    final tp = _text(text, _style(bold: bold));
    final w = tp.width;
    tp.dispose();
    return w;
  }

  /// Words with their baseline at [baseline], placed at [x] by [anchor].
  /// A [halo] (the chart's background, round them) keeps them readable
  /// over lines and candles.
  void _label(
    Canvas canvas,
    String text,
    double x,
    double baseline, {
    _Anchor anchor = _Anchor.start,
    required Color color,
    bool bold = false,
    bool halo = false,
  }) {
    final fill = _text(text, _style(bold: bold, color: color));
    final dx = switch (anchor) {
      _Anchor.start => x,
      _Anchor.middle => x - fill.width / 2,
      _Anchor.end => x - fill.width,
    };
    final at = Offset(
      dx,
      baseline - fill.computeDistanceToActualBaseline(TextBaseline.alphabetic),
    );
    if (halo) {
      final outline = _text(
        text,
        _style(
          bold: bold,
          foreground: Paint()
            ..style = PaintingStyle.stroke
            ..strokeWidth = 3
            ..strokeJoin = StrokeJoin.round
            ..color = palette.halo,
        ),
      );
      outline.paint(canvas, at);
      outline.dispose();
    }
    fill.paint(canvas, at);
    fill.dispose();
  }
}
