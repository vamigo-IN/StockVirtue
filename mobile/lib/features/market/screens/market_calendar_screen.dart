import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/design/tokens.dart';
import '../../../core/market_hours.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../market_calendar_loader.dart';
import '../market_calendar_text.dart';
import '../../ads/ad_places.dart';
import '../../ads/widgets/bottom_ad_banner.dart';

/// Opens the market calendar.
Future<void> openMarketCalendar(BuildContext context) => Navigator.of(
  context,
).push(MaterialPageRoute<void>(builder: (_) => const MarketCalendarScreen()));

/// The market calendar: each segment right now, the regular hours (Equity,
/// F&O, Currency, MCX) and the holidays and special sessions of the next
/// three months, by month, with the segments each one affects and the times
/// of special sessions. Reads the calendar the app holds, so it works
/// offline; pull down to re-read the server.
class MarketCalendarScreen extends ConsumerWidget {
  const MarketCalendarScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final calendar = ref.watch(marketCalendarProvider);
    final now = marketMomentOf(ref);
    final to = addMonths(now.date, kMarketCalendarMonths);
    final events = calendar.eventsBetween(now.date, to);
    final months = <String, List<CalendarEvent>>{};
    for (final e in events) {
      months.putIfAbsent(e.date.substring(0, 7), () => []).add(e);
    }
    return BottomAdBanner(place: AdPlaces.marketCalendar, child: Scaffold(
      appBar: AppBar(
        title: const Text(
          'Market calendar',
          style: TextStyle(fontWeight: FontWeight.w700),
        ),
      ),
      body: RefreshIndicator(
        onRefresh: () =>
            ref.read(marketCalendarLoaderProvider).refresh(force: true),
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(
            AppSpace.md,
            AppSpace.xs,
            AppSpace.md,
            AppSpace.xxl,
          ),
          children: [
            if (_originBanner(calendar) case final banner?) ...[
              banner,
              const SizedBox(height: AppSpace.xs),
            ],
            const _Label('Right now'),
            _NowCard(calendar: calendar, now: now),
            const _Label('Holidays & special sessions'),
            if (events.isEmpty)
              AppCard(
                child: Text(
                  'No holidays or special sessions before ${dateText(to)}. '
                  'Markets keep their regular hours.',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              )
            else
              for (final month in months.entries) ...[
                _MonthLabel(monthTitle('${month.key}-01')),
                AppCard(
                  padding: EdgeInsets.zero,
                  child: Column(
                    children: [
                      for (var i = 0; i < month.value.length; i++) ...[
                        if (i > 0) const Divider(height: 1),
                        _EventTile(event: month.value[i], today: now.date),
                      ],
                    ],
                  ),
                ),
              ],
            const _Label('Regular hours', trailing: 'Mon–Fri · IST'),
            _RegularHoursCard(calendar: calendar, date: now.date),
            const SizedBox(height: AppSpace.md),
            _Footer(calendar: calendar, to: to),
          ],
        ),
      ),
    ));
  }
}

/// The moment the screen shows (the 15-second tick, else the clock).
IstMoment marketMomentOf(WidgetRef ref) => IstMoment.at(
  ref.watch(marketTickProvider).value ?? ref.read(marketClockProvider)(),
);

Widget? _originBanner(MarketCalendar calendar) {
  switch (calendar.origin) {
    case CalendarOrigin.live:
      return null;
    case CalendarOrigin.saved:
      final at = calendar.updatedAt;
      return InfoBanner(
        tone: BannerTone.warning,
        icon: Icons.cloud_off_rounded,
        title: 'Offline',
        message: at == null
            ? 'Showing the calendar saved on this phone. Pull down to refresh.'
            : 'Showing the calendar saved on ${dateText(IstMoment.at(at).date)}. '
                  'Pull down to refresh.',
      );
    case CalendarOrigin.legacy:
      return const InfoBanner(
        icon: Icons.info_outline_rounded,
        message:
            'Showing the exchanges’ holiday list. Special sessions and '
            'MCX evening sessions on holidays will appear here soon.',
      );
    case CalendarOrigin.bundled:
      return const InfoBanner(
        tone: BannerTone.warning,
        icon: Icons.cloud_off_rounded,
        title: 'Offline',
        message:
            'Showing the hours and holidays built into the app. Special '
            'sessions appear once you’re back online. Pull down to refresh.',
      );
  }
}

class _Label extends StatelessWidget {
  const _Label(this.text, {this.trailing});
  final String text;
  final String? trailing;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, AppSpace.lg, 4, AppSpace.xs),
      child: Row(
        children: [
          Expanded(child: Text(text, style: t.titleMedium)),
          if (trailing != null) Text(trailing!, style: t.bodySmall),
        ],
      ),
    );
  }
}

class _MonthLabel extends StatelessWidget {
  const _MonthLabel(this.text);
  final String text;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, AppSpace.sm, 4, AppSpace.xs),
      child: Text(
        text.toUpperCase(),
        style: Theme.of(context).textTheme.labelSmall?.copyWith(
          color: Theme.of(context).colorScheme.onSurfaceVariant,
          letterSpacing: 0.8,
        ),
      ),
    );
  }
}

Color _stateColor(BuildContext context, MarketStateKind kind) {
  final m = context.market;
  return switch (kind) {
    MarketStateKind.open => m.up,
    MarketStateKind.preOpen => m.warning,
    MarketStateKind.holiday => m.violet,
    MarketStateKind.closed => Theme.of(context).colorScheme.outline,
  };
}

/// Each segment now: open till when, or when it next opens.
class _NowCard extends StatelessWidget {
  const _NowCard({required this.calendar, required this.now});
  final MarketCalendar calendar;
  final IstMoment now;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final rows = [
      for (final s in MarketSegment.values) segmentNow(calendar, now, s),
    ];
    return AppCard(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
      child: Column(
        children: [
          for (final row in rows) ...[
            if (row.segment != MarketSegment.eq) const Divider(height: 1),
            _SegmentRow(
              segment: row.segment,
              dot: _stateColor(context, row.kind),
              trailing: [
                Text(
                  row.state,
                  style: t.titleSmall?.copyWith(
                    color: row.kind == MarketStateKind.closed
                        ? null
                        : _stateColor(context, row.kind),
                    fontWeight: FontWeight.w700,
                  ),
                ),
                Text(
                  keepTimesTogether(row.detail),
                  textAlign: TextAlign.end,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: t.bodySmall,
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

/// A segment's name and venues on the left, [trailing] lines on the right.
class _SegmentRow extends StatelessWidget {
  const _SegmentRow({required this.segment, required this.trailing, this.dot});
  final MarketSegment segment;
  final List<Widget> trailing;
  final Color? dot;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (dot != null) ...[
            Padding(
              padding: const EdgeInsets.only(top: 5),
              child: Container(
                width: 9,
                height: 9,
                decoration: BoxDecoration(color: dot, shape: BoxShape.circle),
              ),
            ),
            const SizedBox(width: 12),
          ],
          Expanded(
            flex: 4,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(segment.label, style: t.titleSmall),
                Text(segment.venues, style: t.bodySmall),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Expanded(
            flex: 7,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: trailing,
            ),
          ),
        ],
      ),
    );
  }
}

/// The regular weekly hours per segment.
class _RegularHoursCard extends StatelessWidget {
  const _RegularHoursCard({required this.calendar, required this.date});
  final MarketCalendar calendar;
  final String date;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final hours = [
      for (final s in MarketSegment.values) calendar.regularHours(s, date),
    ];
    final notes = [
      for (final h in hours)
        if (h.note case final note?) '${h.segment.label}: $note',
    ];
    final figures = t.titleSmall?.copyWith(
      fontFeatures: const [FontFeature.tabularFigures()],
    );
    return AppCard(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final h in hours) ...[
            if (h.segment != MarketSegment.eq) const Divider(height: 1),
            _SegmentRow(
              segment: h.segment,
              trailing: [
                for (final line in regularHoursLines(h))
                  Text(
                    keepTimesTogether(line),
                    textAlign: TextAlign.end,
                    style: figures,
                  ),
                if (h.preOpen case final pre?)
                  Text(
                    keepTimesTogether('Pre-open ${windowText(pre)}'),
                    textAlign: TextAlign.end,
                    style: t.bodySmall,
                  ),
              ],
            ),
          ],
          if (notes.isNotEmpty) ...[
            const Divider(height: 1),
            const SizedBox(height: 8),
            for (final note in notes)
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Text(note, style: t.bodySmall?.copyWith(fontSize: 11.5)),
              ),
            const SizedBox(height: 4),
          ],
        ],
      ),
    );
  }
}

/// One holiday or special session: the date, its name and kind, and what
/// each segment does that day.
class _EventTile extends StatelessWidget {
  const _EventTile({required this.event, required this.today});
  final CalendarEvent event;
  final String today;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final scheme = Theme.of(context).colorScheme;
    final m = context.market;
    final (kindLabel, kindColor) = switch (event.kind) {
      CalendarEventKind.special => ('Special session', m.gold),
      CalendarEventKind.holiday => ('Holiday', m.violet),
      CalendarEventKind.partial => ('Half day', m.info),
      CalendarEventKind.tradingDay => ('Trading day', m.up),
    };
    final lines = describeEvent(event);
    final isToday = event.date == today;
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 12, 14, 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          _DateBlock(date: event.date, color: kindColor, highlight: isToday),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Text(
                        event.name,
                        style: t.titleSmall?.copyWith(
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    _Tag(
                      text: isToday ? 'Today' : kindLabel,
                      color: isToday ? scheme.primary : kindColor,
                    ),
                  ],
                ),
                const SizedBox(height: 2),
                Text(
                  isToday
                      ? '${weekdayName(event.date)} · $kindLabel'
                      : weekdayName(event.date),
                  style: t.bodySmall,
                ),
                const SizedBox(height: 8),
                for (final line in lines)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 3),
                    child: _SegmentLineText(line: line),
                  ),
                if (event.note case final note?)
                  Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: Text(
                      note,
                      style: t.bodySmall?.copyWith(fontSize: 11.5),
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// "Equity, Currency: 2:20–3:30 pm", "MCX: Evening session only, …", or
/// "All markets closed".
class _SegmentLineText extends StatelessWidget {
  const _SegmentLineText({required this.line});
  final SegmentLine line;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final m = context.market;
    final color = switch (line.status) {
      SegmentDayStatus.special => m.gold,
      SegmentDayStatus.partial => m.info,
      SegmentDayStatus.closed => null,
      SegmentDayStatus.open => m.up,
    };
    final who = t.labelMedium?.copyWith(
      color: Theme.of(context).colorScheme.onSurface,
    );
    final what = t.bodySmall?.copyWith(
      color: color,
      fontWeight: line.status == SegmentDayStatus.special
          ? FontWeight.w600
          : null,
      fontFeatures: const [FontFeature.tabularFigures()],
    );
    final allClosed =
        line.segments.length == MarketSegment.values.length &&
        line.status == SegmentDayStatus.closed;
    return Text.rich(
      allClosed
          ? TextSpan(text: 'All markets closed', style: who)
          : TextSpan(
              children: [
                TextSpan(text: '${line.who}: ', style: who),
                TextSpan(text: keepTimesTogether(line.text), style: what),
              ],
            ),
    );
  }
}

class _DateBlock extends StatelessWidget {
  const _DateBlock({
    required this.date,
    required this.color,
    required this.highlight,
  });
  final String date;
  final Color color;
  final bool highlight;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final small = TextStyle(
      fontSize: 9.5,
      fontWeight: FontWeight.w700,
      letterSpacing: 0.6,
      color: scheme.onSurfaceVariant,
    );
    return Container(
      width: 50,
      padding: const EdgeInsets.symmetric(vertical: 6),
      decoration: BoxDecoration(
        color: color.withValues(alpha: highlight ? 0.2 : 0.1),
        borderRadius: BorderRadius.circular(AppRadius.xs + 2),
        border: highlight
            ? Border.all(color: color.withValues(alpha: 0.6))
            : null,
      ),
      child: Column(
        children: [
          Text(monthTag(date), style: small),
          Text(
            dayOfMonth(date),
            style: TextStyle(
              fontSize: 19,
              height: 1.15,
              fontWeight: FontWeight.w800,
              color: scheme.onSurface,
            ),
          ),
          Text(weekdayTag(date), style: small.copyWith(color: color)),
        ],
      ),
    );
  }
}

class _Tag extends StatelessWidget {
  const _Tag({required this.text, required this.color});
  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.14),
        borderRadius: BorderRadius.circular(AppRadius.pill),
      ),
      child: Text(
        text,
        style: TextStyle(
          fontSize: 10.5,
          fontWeight: FontWeight.w700,
          letterSpacing: 0.2,
          color: color,
        ),
      ),
    );
  }
}

class _Footer extends StatelessWidget {
  const _Footer({required this.calendar, required this.to});
  final MarketCalendar calendar;
  final String to;

  @override
  Widget build(BuildContext context) {
    final t = Theme.of(context).textTheme;
    final parts = <String>[
      if (calendar.origin == CalendarOrigin.live) ...[
        'Source: ${calendar.sourceName ?? 'the exchanges’ holiday lists'}'
            '${calendar.updatedAt == null ? '' : ', checked ${_checked(calendar.updatedAt!)}'}.',
      ],
      'Showing the next $kMarketCalendarMonths months, to ${dateText(to)}. '
          'Times are IST. The exchanges can change the schedule; the app '
          'follows their circulars.',
    ];
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 4),
      child: Text(
        parts.join(' '),
        style: t.bodySmall?.copyWith(fontSize: 11.5),
      ),
    );
  }

  String _checked(DateTime at) {
    final m = IstMoment.at(at);
    return '${dateText(m.date)}, ${clock12(m.minutes)}';
  }
}
