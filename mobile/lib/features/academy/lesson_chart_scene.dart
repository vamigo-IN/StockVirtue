import 'package:flutter/foundation.dart';

/// A lesson chart worked out for drawing, as GET /learn/catalog sends it on
/// a chart card (the backend's ChartScene, learn/academy-chart.ts). The
/// website draws the same scene as SVG; the app paints it
/// (widgets/lesson_chart.dart). Everything here is read defensively: a scene
/// this app can't read makes the card show as a note, and a layer kind it
/// doesn't know is left out.

/// The colours a chart may use; the app maps each to its theme.
enum ChartTone { up, down, accent, blue, amber, purple, muted }

ChartTone _tone(Object? v) =>
    (v is String ? ChartTone.values.asNameMap()[v] : null) ?? ChartTone.muted;

double? _num(Object? v) => v is num && v.isFinite ? v.toDouble() : null;

/// Every item a number, or null.
List<double>? _nums(Object? v) {
  if (v is! List) return null;
  final out = <double>[];
  for (final x in v) {
    final n = _num(x);
    if (n == null) return null;
    out.add(n);
  }
  return out;
}

/// Numbers with gaps (null: an indicator warming up), or null.
List<double?>? _gappy(Object? v) {
  if (v is! List) return null;
  final out = <double?>[];
  for (final x in v) {
    if (x == null) {
      out.add(null);
    } else {
      final n = _num(x);
      if (n == null) return null;
      out.add(n);
    }
  }
  return out;
}

String? _text(Object? v) => v is String && v.isNotEmpty ? v : null;

@immutable
class ChartTick {
  const ChartTick(this.at, this.label);
  final double at;
  final String label;

  static List<ChartTick> listFrom(Object? v) => [
    if (v is List)
      for (final t in v)
        if (t is Map && _num(t['at']) != null && t['label'] is String)
          ChartTick(_num(t['at'])!, t['label'] as String),
  ];
}

@immutable
class ChartLegendItem {
  const ChartLegendItem(this.label, this.tone, {this.dash = false});
  final String label;
  final ChartTone tone;
  final bool dash;
}

/// One thing drawn in a panel. x is a slot number (candle, point or bar) on
/// candle, line and bar charts, and a value on x–y charts.
sealed class SceneLayer {
  const SceneLayer();

  /// The layer, or null when it can't be read (or is a kind this app
  /// doesn't know: newer servers may add some).
  static SceneLayer? tryParse(Object? raw) {
    if (raw is! Map) return null;
    final tone = _tone(raw['tone']);
    final label = _text(raw['label']);
    final dash = raw['dash'] == true;
    switch (raw['t']) {
      case 'candles':
        final o = _nums(raw['o']);
        final h = _nums(raw['h']);
        final l = _nums(raw['l']);
        final c = _nums(raw['c']);
        if (o == null || h == null || l == null || c == null) return null;
        if (h.length != o.length ||
            l.length != o.length ||
            c.length != o.length) {
          return null;
        }
        return CandlesLayer(o: o, h: h, l: l, c: c);
      case 'line':
        final ys = _gappy(raw['ys']);
        if (ys == null) return null;
        final xs = raw['xs'] == null ? null : _nums(raw['xs']);
        if (xs != null && xs.length != ys.length) return null;
        return LineLayer(
          tone: tone,
          ys: ys,
          xs: xs,
          dash: dash,
          area: raw['area'] == true,
          thin: raw['thin'] == true,
        );
      case 'bars':
        final ys = _gappy(raw['ys']);
        final base = _num(raw['base']);
        if (ys == null || base == null) return null;
        final tones = raw['tones'] is List
            ? [for (final t in raw['tones'] as List) _tone(t)]
            : const <ChartTone>[];
        final labels = raw['labels'] is List
            ? [for (final t in raw['labels'] as List) t is String ? t : '']
            : null;
        return BarsLayer(ys: ys, tones: tones, base: base, labels: labels);
      case 'band':
        final hi = _gappy(raw['hi']);
        final lo = _gappy(raw['lo']);
        if (hi == null || lo == null || hi.length != lo.length) return null;
        return BandLayer(tone: tone, hi: hi, lo: lo);
      case 'hline':
        final y = _num(raw['y']);
        if (y == null) return null;
        return HLineLayer(
          y: y,
          tone: tone,
          dash: dash,
          label: label,
          labelAtStart: raw['labelAt'] == 'start',
        );
      case 'zone':
        final y1 = _num(raw['y1']);
        final y2 = _num(raw['y2']);
        if (y1 == null || y2 == null) return null;
        return ZoneLayer(y1: y1, y2: y2, tone: tone, label: label);
      case 'vspan':
        final x1 = _num(raw['x1']);
        final x2 = _num(raw['x2']);
        if (x1 == null || x2 == null) return null;
        return VSpanLayer(x1: x1, x2: x2, tone: tone, label: label);
      case 'seg':
        final x1 = _num(raw['x1']);
        final y1 = _num(raw['y1']);
        final x2 = _num(raw['x2']);
        final y2 = _num(raw['y2']);
        if (x1 == null || y1 == null || x2 == null || y2 == null) return null;
        return SegLayer(
          x1: x1,
          y1: y1,
          x2: x2,
          y2: y2,
          tone: tone,
          dash: dash,
          label: label,
        );
      case 'mark':
        final x = _num(raw['x']);
        final y = _num(raw['y']);
        if (x == null || y == null || label == null) return null;
        return MarkLayer(
          x: x,
          y: y,
          tone: tone,
          label: label,
          above: raw['place'] != 'below',
        );
    }
    return null;
  }
}

/// Candles; x = the candle's number.
class CandlesLayer extends SceneLayer {
  const CandlesLayer({
    required this.o,
    required this.h,
    required this.l,
    required this.c,
  });
  final List<double> o;
  final List<double> h;
  final List<double> l;
  final List<double> c;
}

/// A line; without [xs], x = the value's number. Nulls are gaps.
class LineLayer extends SceneLayer {
  const LineLayer({
    required this.tone,
    required this.ys,
    this.xs,
    this.dash = false,
    this.area = false,
    this.thin = false,
  });
  final ChartTone tone;
  final List<double?> ys;
  final List<double>? xs;
  final bool dash;

  /// Shaded down to the panel's floor.
  final bool area;

  /// Thinner than a price line (indicators).
  final bool thin;
}

/// Bars from [base] to each value; x = the bar's number.
class BarsLayer extends SceneLayer {
  const BarsLayer({
    required this.ys,
    required this.tones,
    required this.base,
    this.labels,
  });
  final List<double?> ys;
  final List<ChartTone> tones;
  final double base;

  /// Printed over each bar (bar charts).
  final List<String>? labels;
}

/// Shading between two lines (Bollinger Bands).
class BandLayer extends SceneLayer {
  const BandLayer({required this.tone, required this.hi, required this.lo});
  final ChartTone tone;
  final List<double?> hi;
  final List<double?> lo;
}

/// A level across the panel.
class HLineLayer extends SceneLayer {
  const HLineLayer({
    required this.y,
    required this.tone,
    this.dash = false,
    this.label,
    this.labelAtStart = false,
  });
  final double y;
  final ChartTone tone;
  final bool dash;
  final String? label;

  /// Its words go at the line's left end (the right end is busier).
  final bool labelAtStart;
}

/// A shaded band of prices.
class ZoneLayer extends SceneLayer {
  const ZoneLayer({
    required this.y1,
    required this.y2,
    required this.tone,
    this.label,
  });
  final double y1;
  final double y2;
  final ChartTone tone;
  final String? label;
}

/// A shaded stretch of time.
class VSpanLayer extends SceneLayer {
  const VSpanLayer({
    required this.x1,
    required this.x2,
    required this.tone,
    this.label,
  });
  final double x1;
  final double x2;
  final ChartTone tone;
  final String? label;
}

/// A straight line between two points (a trendline).
class SegLayer extends SceneLayer {
  const SegLayer({
    required this.x1,
    required this.y1,
    required this.x2,
    required this.y2,
    required this.tone,
    this.dash = false,
    this.label,
  });
  final double x1;
  final double y1;
  final double x2;
  final double y2;
  final ChartTone tone;
  final bool dash;
  final String? label;
}

/// A pointer at one candle or point, with its words.
class MarkLayer extends SceneLayer {
  const MarkLayer({
    required this.x,
    required this.y,
    required this.tone,
    required this.label,
    required this.above,
  });
  final double x;
  final double y;
  final ChartTone tone;
  final String label;
  final bool above;
}

@immutable
class ScenePanel {
  const ScenePanel({
    required this.weight,
    required this.legend,
    required this.yMin,
    required this.yMax,
    required this.yTicks,
    required this.layers,
    this.title,
  });

  /// Share of the chart's height (the price panel 3, an indicator 1).
  final double weight;

  /// Named at the panel's top left ("RSI (14)").
  final String? title;
  final List<ChartLegendItem> legend;
  final double yMin;
  final double yMax;
  final List<ChartTick> yTicks;
  final List<SceneLayer> layers;

  static ScenePanel? tryParse(Object? raw) {
    if (raw is! Map || raw['y'] is! Map) return null;
    final y = raw['y'] as Map;
    final min = _num(y['min']);
    final max = _num(y['max']);
    if (min == null || max == null) return null;
    return ScenePanel(
      weight: _num(raw['weight']) ?? 1,
      title: _text(raw['title']),
      legend: [
        if (raw['legend'] is List)
          for (final l in raw['legend'] as List)
            if (l is Map && l['label'] is String)
              ChartLegendItem(
                l['label'] as String,
                _tone(l['tone']),
                dash: l['dash'] == true,
              ),
      ],
      yMin: min,
      yMax: max,
      yTicks: ChartTick.listFrom(y['ticks']),
      layers: [
        if (raw['layers'] is List)
          for (final l in raw['layers'] as List) ?SceneLayer.tryParse(l),
      ],
    );
  }
}

@immutable
class ChartScene {
  const ChartScene({
    required this.type,
    required this.slots,
    required this.xMin,
    required this.xMax,
    required this.xTicks,
    required this.panels,
    required this.alt,
    this.xTitle,
    this.yTitle,
  });

  /// 'candles', 'line', 'bars' or 'xy'.
  final String type;

  /// Candle, line and bar charts place things by number (0 to slots − 1),
  /// each in a slot of its own; x–y charts by value (null here).
  final int? slots;
  final double xMin;
  final double xMax;
  final List<ChartTick> xTicks;
  final String? xTitle;
  final String? yTitle;
  final List<ScenePanel> panels;

  /// Says what the chart shows, for screen readers.
  final String alt;

  /// The scene, or null when this app can't draw it (another version of
  /// the format, or something missing).
  static ChartScene? tryParse(Object? raw) {
    if (raw is! Map || raw['v'] != 1 || raw['x'] is! Map) return null;
    final x = raw['x'] as Map;
    final min = _num(x['min']);
    final max = _num(x['max']);
    if (min == null || max == null) return null;
    final panels = [
      if (raw['panels'] is List)
        for (final p in raw['panels'] as List) ?ScenePanel.tryParse(p),
    ];
    if (panels.isEmpty) return null;
    final slots = _num(raw['slots']);
    return ChartScene(
      type: raw['type'] is String ? raw['type'] as String : 'line',
      slots: slots == null || slots < 1 ? null : slots.round(),
      xMin: min,
      xMax: max,
      xTicks: ChartTick.listFrom(x['ticks']),
      xTitle: _text(x['title']),
      yTitle: _text(raw['yTitle']),
      panels: panels,
      alt: raw['alt'] is String ? raw['alt'] as String : 'A chart',
    );
  }
}
