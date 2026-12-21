import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../../core/config.dart';
import '../../../core/design/tokens.dart';
import '../../../core/error_mapper.dart';
import '../../../core/money_format.dart';
import '../../../core/trading_account.dart';
import '../../../data/models/tournament.dart';
import '../../../widgets/error_retry_view.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../../widgets/ui/skeletons.dart';
import '../certificate_words.dart';
import '../tournaments_repository.dart';
import '../widgets/tournament_bits.dart';
import 'certificate_screen.dart';

/// A hosted tournament: what it is, where the person stands, joining and
/// leaving, trading in its account, the rules and the leaderboard, and after
/// the end their certificate.
///
/// A private tournament found by its code arrives as [preview] (with the
/// [code]): the server shows its detail only to participants, so the
/// preview is shown until the person joins.
class TournamentDetailScreen extends ConsumerStatefulWidget {
  const TournamentDetailScreen({
    super.key,
    required this.id,
    this.preview,
    this.code,
  });

  final String id;
  final TournamentDetail? preview;
  final String? code;

  @override
  ConsumerState<TournamentDetailScreen> createState() =>
      _TournamentDetailScreenState();
}

class _TournamentDetailScreenState
    extends ConsumerState<TournamentDetailScreen> {
  /// Shown instead of the detail until the person joins.
  TournamentDetail? _preview;

  @override
  void initState() {
    super.initState();
    final p = widget.preview;
    if (p != null && !p.summary.joined && !p.summary.isPublic) _preview = p;
  }

  Future<void> _refresh() async {
    if (_preview != null) {
      final code = widget.code ?? _preview!.summary.code;
      if (code == null) return;
      final fresh = await ref.read(tournamentsRepositoryProvider).byCode(code);
      if (!mounted) return;
      setState(() => _preview = fresh.summary.joined ? null : fresh);
      return;
    }
    ref.invalidate(tournamentDetailProvider(widget.id));
    await ref.read(tournamentDetailProvider(widget.id).future);
  }

  Future<void> _join(TournamentDetail d) async {
    final joined = await showModalBottomSheet<TournamentDetail>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) =>
          _JoinSheet(detail: d, code: widget.code ?? d.summary.code),
    );
    if (joined == null || !mounted) return;
    setState(() => _preview = null);
    refreshTournaments(ref, widget.id);
    final trade = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('You’re in'),
        content: Text(
          'You have ${formatInrCompact(joined.summary.capital)} of virtual '
          'money in a separate account for ${joined.summary.name}. Your own '
          'portfolio isn’t touched.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Later'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Trade in it'),
          ),
        ],
      ),
    );
    if (trade == true && mounted) {
      tradeInTournament(context, ref, joined.summary);
    }
  }

  Future<void> _leave(TournamentSummary t) async {
    final beforeStart = t.phase == TournamentPhase.upcoming;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Leave ${t.name}?'),
        content: Text(
          beforeStart
              ? 'Its account goes, and you can join again before it starts '
                    'if places are left.'
              : 'Your open orders in it are cancelled, you drop off the '
                    'leaderboard, and you can’t join again.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Stay'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: tournamentDown),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Leave'),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    try {
      await ref.read(tournamentsRepositoryProvider).leave(t.id);
      ref.read(tradingAccountProvider.notifier).leaveIf(t.id);
      refreshTournaments(ref, t.id);
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text('You left ${t.name}.')));
      if (beforeStart) Navigator.of(context).maybePop();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(friendlyError(e)),
          backgroundColor: Colors.redAccent,
        ),
      );
    }
  }

  void _share(TournamentSummary t, String code) {
    SharePlus.instance.share(
      ShareParams(
        subject: t.name,
        text:
            'Join ${t.name} on StockVirtue, a stock-market competition with '
            'virtual money.\n\n1. Install the app: $kPlayStoreUrl\n'
            '2. Open Rooms, then Tournaments, and tap “Join with code”.\n'
            '3. Enter the code $code',
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final preview = _preview;
    if (preview != null) return _scaffold(context, preview);
    final async = ref.watch(tournamentDetailProvider(widget.id));
    return async.when(
      loading: () => Scaffold(
        appBar: AppBar(
          title: Text(widget.preview?.summary.name ?? 'Tournament'),
        ),
        body: const SkeletonList(rows: 6),
      ),
      error: (e, _) => Scaffold(
        appBar: AppBar(title: const Text('Tournament')),
        body: ErrorRetryView(
          error: e,
          onRetry: () => ref.invalidate(tournamentDetailProvider(widget.id)),
        ),
      ),
      data: (d) => _scaffold(context, d),
    );
  }

  Widget _scaffold(BuildContext context, TournamentDetail d) {
    final t = d.summary;
    final active = ref.watch(tradingAccountIdProvider) == t.id;
    final code = t.code ?? widget.code;
    return Scaffold(
      appBar: AppBar(
        title: Text(
          t.name,
          style: const TextStyle(fontWeight: FontWeight.w700),
          overflow: TextOverflow.ellipsis,
        ),
        actions: [
          if (code != null && (t.joined || t.isPublic))
            IconButton(
              tooltip: 'Share',
              icon: const Icon(Icons.ios_share_rounded),
              onPressed: () => _share(t, code),
            ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _refresh,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 40),
          children: [
            _Header(t: t),
            if (t.phase == TournamentPhase.cancelled) ...[
              const SizedBox(height: 12),
              _Notice(
                icon: Icons.block_rounded,
                color: tournamentDown,
                text: t.cancelReason == null
                    ? 'This tournament was cancelled.'
                    : 'This tournament was cancelled: ${t.cancelReason}',
              ),
            ],
            if (d.me != null) ...[
              const SizedBox(height: 12),
              _Standing(me: d.me!, t: t, ranked: d.ranked, frozen: d.frozen),
            ],
            if (d.certificate != null) ...[
              const SizedBox(height: 12),
              _CertificateCard(t: t, c: d.certificate!),
            ],
            const SizedBox(height: 16),
            ..._actions(context, d, active),
            if (t.description != null)
              _Section(title: 'About', child: _Body(t.description!)),
            if (t.prizes != null)
              _Section(
                title: 'Prizes',
                subtitle: 'Given by ${t.organizer.name}, not StockVirtue.',
                child: _Body(t.prizes!),
              ),
            if (d.rules != null)
              _Section(title: 'Rules', child: _Body(d.rules!)),
            if (code != null && t.joined)
              _Section(
                title: 'Joining code',
                child: _CodeRow(code: code, onShare: () => _share(t, code)),
              ),
            _Section(
              title: d.frozen ? 'Final standings' : 'Leaderboard',
              subtitle: d.preview
                  ? null
                  : t.minTrades > 0
                  ? 'Ranked by return. Ranks need at least '
                        '${t.minTrades} trade${t.minTrades == 1 ? '' : 's'}.'
                  : 'Ranked by return.',
              child: d.preview
                  ? const _Body('Join to see the leaderboard.')
                  : _Leaderboard(rows: d.leaderboard),
            ),
            if (d.webUrl != null)
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton.icon(
                  onPressed: () => launchUrl(
                    Uri.parse(d.webUrl!),
                    mode: LaunchMode.externalApplication,
                  ),
                  icon: const Icon(Icons.open_in_new_rounded, size: 18),
                  label: const Text('Also on our website'),
                ),
              ),
          ],
        ),
      ),
    );
  }

  List<Widget> _actions(BuildContext context, TournamentDetail d, bool active) {
    final t = d.summary;
    final me = d.me;
    final buttonStyle = FilledButton.styleFrom(
      minimumSize: const Size.fromHeight(48),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    );
    if (t.phase == TournamentPhase.cancelled) return const [];
    // Not in it (yet): join, or why not.
    if (!t.joined) {
      final reason = !t.joinOpen
          ? (t.phase == TournamentPhase.ended
                ? 'This tournament has ended.'
                : 'Joining closed ${tournamentWhen(t.joinUntil)}.')
          : t.isFull
          ? 'This tournament is full.'
          : null;
      if (reason != null) {
        return [_Notice(icon: Icons.info_outline, text: reason)];
      }
      return [
        FilledButton.icon(
          style: buttonStyle,
          onPressed: () => _join(d),
          icon: const Icon(Icons.how_to_reg_rounded),
          label: const Text(
            'Join tournament',
            style: TextStyle(fontWeight: FontWeight.w800),
          ),
        ),
        const SizedBox(height: 6),
        Text(
          'Joining closes ${tournamentWhen(t.joinUntil)}.',
          textAlign: TextAlign.center,
          style: TextStyle(
            fontSize: 12,
            color: Theme.of(
              context,
            ).colorScheme.onSurface.withValues(alpha: 0.6),
          ),
        ),
      ];
    }
    if (me != null && !me.active) return const [];
    final canLeave =
        t.phase == TournamentPhase.upcoming || t.phase == TournamentPhase.live;
    return [
      if (active)
        OutlinedButton.icon(
          style: OutlinedButton.styleFrom(
            minimumSize: const Size.fromHeight(48),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
            ),
          ),
          onPressed: () => leaveTournamentAccount(context, ref),
          icon: const Icon(Icons.logout_rounded),
          label: const Text('Back to your own account'),
        )
      else
        FilledButton.icon(
          style: buttonStyle,
          onPressed: () => tradeInTournament(context, ref, t),
          icon: const Icon(Icons.candlestick_chart_rounded),
          label: Text(
            t.phase == TournamentPhase.ended
                ? 'See your tournament account'
                : 'Trade in this tournament',
            style: const TextStyle(fontWeight: FontWeight.w800),
          ),
        ),
      if (canLeave)
        Align(
          child: TextButton(
            onPressed: () => _leave(t),
            child: const Text('Leave tournament'),
          ),
        ),
    ];
  }
}

class _Header extends StatelessWidget {
  const _Header({required this.t});

  final TournamentSummary t;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final muted = scheme.onSurface.withValues(alpha: 0.6);
    final org = t.organizer.subtitle;
    final max = t.maxParticipants ?? 0;
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest.withValues(alpha: 0.4),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: scheme.outlineVariant.withValues(alpha: 0.3)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              TournamentPhaseChip(phase: t.phase),
              const SizedBox(width: 6),
              if (!t.isPublic)
                Text(
                  'PRIVATE',
                  style: TextStyle(
                    color: muted,
                    fontSize: 9.5,
                    fontWeight: FontWeight.w800,
                    letterSpacing: 0.5,
                  ),
                ),
            ],
          ),
          if (t.organizer.logoUrl != null) ...[
            const SizedBox(height: 12),
            _OrganizerLogo(url: t.organizer.logoUrl!),
          ],
          const SizedBox(height: 8),
          Text(
            t.name,
            style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 4),
          Text(
            org.isEmpty
                ? 'By ${t.organizer.name}'
                : 'By ${t.organizer.name} · $org',
            style: TextStyle(fontSize: 12.5, color: muted),
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 18,
            runSpacing: 10,
            children: [
              _Fact(label: 'Capital', value: formatInrCompact(t.capital)),
              _Fact(
                label: 'Participants',
                value: max > 0
                    ? '${t.participants} / $max'
                    : '${t.participants}',
              ),
              _Fact(label: 'Starts', value: tournamentWhen(t.startsAt)),
              _Fact(label: 'Ends', value: tournamentWhen(t.endsAt)),
            ],
          ),
          if (t.segmentLabels.isNotEmpty) ...[
            const SizedBox(height: 10),
            Text(
              'Markets: ${t.segmentLabels.join(' · ')}',
              style: TextStyle(fontSize: 12.5, color: muted),
            ),
          ],
          if (t.minTrades > 0) ...[
            const SizedBox(height: 4),
            Text(
              'Make at least ${t.minTrades} trade${t.minTrades == 1 ? '' : 's'} '
              'to be ranked.',
              style: TextStyle(fontSize: 12.5, color: muted),
            ),
          ],
          if (t.phase == TournamentPhase.upcoming ||
              t.phase == TournamentPhase.live) ...[
            const SizedBox(height: 4),
            Text(
              'Everyone in it at the end gets a certificate.',
              style: TextStyle(fontSize: 12.5, color: muted),
            ),
          ],
        ],
      ),
    );
  }
}

/// The organizer's logo as they uploaded it. It's drawn for white, so it
/// sits on white in the dark theme too. Nothing when it can't be loaded.
class _OrganizerLogo extends StatelessWidget {
  const _OrganizerLogo({required this.url});

  final String url;

  @override
  Widget build(BuildContext context) => Image.network(
    url,
    height: 44,
    fit: BoxFit.contain,
    alignment: Alignment.centerLeft,
    filterQuality: FilterQuality.medium,
    frameBuilder: (_, child, frame, sync) => frame == null && !sync
        ? const SizedBox(height: 60)
        : Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              color: Colors.white,
              borderRadius: BorderRadius.circular(AppRadius.xs),
            ),
            child: child,
          ),
    errorBuilder: (_, _, _) => const SizedBox.shrink(),
  );
}

/// Opens the certificate: gold for the first three.
class _CertificateCard extends StatelessWidget {
  const _CertificateCard({required this.t, required this.c});

  final TournamentSummary t;
  final TournamentCertificate c;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final color = c.winner ? context.market.gold : context.market.up;
    final rank = c.rank;
    return AppCard(
      radius: 14,
      padding: const EdgeInsets.fromLTRB(14, 12, 10, 12),
      color: color.withValues(alpha: 0.08),
      borderColor: color.withValues(alpha: 0.4),
      onTap: () => Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => CertificateScreen(t: t, c: c),
        ),
      ),
      child: Row(
        children: [
          Icon(Icons.workspace_premium_rounded, color: color, size: 32),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Your certificate',
                  style: theme.textTheme.titleSmall?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  rank == null
                      ? 'For taking part. Share it or save it.'
                      : 'You finished ${ordinal(rank)} of '
                            '${grouped(c.ranked)}. Share it or save it.',
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.onSurface.withValues(alpha: 0.7),
                  ),
                ),
              ],
            ),
          ),
          Icon(
            Icons.chevron_right,
            color: theme.colorScheme.onSurface.withValues(alpha: 0.45),
          ),
        ],
      ),
    );
  }
}

class _Fact extends StatelessWidget {
  const _Fact({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(
      context,
    ).colorScheme.onSurface.withValues(alpha: 0.55);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(label, style: TextStyle(fontSize: 11, color: muted)),
        const SizedBox(height: 2),
        Text(
          value,
          style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700),
        ),
      ],
    );
  }
}

class _Standing extends StatelessWidget {
  const _Standing({
    required this.me,
    required this.t,
    required this.ranked,
    required this.frozen,
  });

  final TournamentStanding me;
  final TournamentSummary t;
  final int ranked;
  final bool frozen;

  @override
  Widget build(BuildContext context) {
    if (me.status == 'REMOVED') {
      return _Notice(
        icon: Icons.person_remove_alt_1_outlined,
        color: tournamentDown,
        text: me.removedReason == null
            ? 'The organizer removed you from this tournament.'
            : 'The organizer removed you: ${me.removedReason}',
      );
    }
    if (me.status == 'LEFT') {
      return const _Notice(
        icon: Icons.logout_rounded,
        text: 'You left this tournament.',
      );
    }
    final scheme = Theme.of(context).colorScheme;
    final muted = scheme.onSurface.withValues(alpha: 0.6);
    final rankText = me.rank != null
        ? '#${me.rank} of $ranked'
        : me.tradesNeeded > 0
        ? '${me.tradesNeeded} more trade${me.tradesNeeded == 1 ? '' : 's'} to rank'
        : '—';
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 14),
      decoration: BoxDecoration(
        color: scheme.primary.withValues(alpha: 0.07),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: scheme.primary.withValues(alpha: 0.25)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            frozen ? 'Your result' : 'Where you stand',
            style: TextStyle(
              fontSize: 12,
              fontWeight: FontWeight.w700,
              color: muted,
            ),
          ),
          const SizedBox(height: 8),
          Wrap(
            spacing: 18,
            runSpacing: 10,
            children: [
              _Fact(label: 'Rank', value: rankText),
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text('Return', style: TextStyle(fontSize: 11, color: muted)),
                  const SizedBox(height: 2),
                  Text(
                    tournamentPct(me.returnPct),
                    style: TextStyle(
                      fontSize: 13.5,
                      fontWeight: FontWeight.w800,
                      color: tournamentPctColor(context, me.returnPct),
                    ),
                  ),
                ],
              ),
              _Fact(label: 'Value', value: formatInrCompact(me.equity)),
              _Fact(label: 'Trades', value: '${me.trades}'),
            ],
          ),
        ],
      ),
    );
  }
}

class _Leaderboard extends StatelessWidget {
  const _Leaderboard({required this.rows});

  final List<TournamentRow> rows;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final muted = scheme.onSurface.withValues(alpha: 0.55);
    if (rows.isEmpty) return const _Body('Nobody has joined yet.');
    return Column(
      children: [
        for (final r in rows)
          Container(
            margin: const EdgeInsets.only(bottom: 6),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: r.isYou
                  ? scheme.primary.withValues(alpha: 0.08)
                  : scheme.surfaceContainerHighest.withValues(alpha: 0.35),
              borderRadius: BorderRadius.circular(10),
              border: r.isYou
                  ? Border.all(color: scheme.primary.withValues(alpha: 0.3))
                  : null,
            ),
            child: Row(
              children: [
                SizedBox(
                  width: 40,
                  child: Text(
                    r.rank != null ? '#${r.rank}' : '—',
                    style: const TextStyle(
                      fontWeight: FontWeight.w800,
                      fontSize: 13,
                    ),
                  ),
                ),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        r.isYou ? '${r.name} (you)' : r.name,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontWeight: r.isYou
                              ? FontWeight.w800
                              : FontWeight.w600,
                          fontSize: 13.5,
                        ),
                      ),
                      Text(
                        '${r.trades} trade${r.trades == 1 ? '' : 's'}'
                        '${r.qualified ? '' : ' · not ranked yet'}',
                        style: TextStyle(fontSize: 11.5, color: muted),
                      ),
                    ],
                  ),
                ),
                Text(
                  tournamentPct(r.returnPct),
                  style: TextStyle(
                    fontWeight: FontWeight.w800,
                    fontSize: 13.5,
                    color: tournamentPctColor(context, r.returnPct),
                  ),
                ),
              ],
            ),
          ),
      ],
    );
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.title, this.subtitle, required this.child});

  final String title;
  final String? subtitle;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(
      context,
    ).colorScheme.onSurface.withValues(alpha: 0.55);
    return Padding(
      padding: const EdgeInsets.only(top: 22),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            title,
            style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w800),
          ),
          if (subtitle != null) ...[
            const SizedBox(height: 2),
            Text(subtitle!, style: TextStyle(fontSize: 12, color: muted)),
          ],
          const SizedBox(height: 10),
          child,
        ],
      ),
    );
  }
}

class _Body extends StatelessWidget {
  const _Body(this.text);

  final String text;

  @override
  Widget build(BuildContext context) => Text(
    text,
    style: TextStyle(
      fontSize: 13.5,
      height: 1.5,
      color: Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.85),
    ),
  );
}

class _Notice extends StatelessWidget {
  const _Notice({required this.icon, required this.text, this.color});

  final IconData icon;
  final String text;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final tint =
        color ?? Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.7);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: tint.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 18, color: tint),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              text,
              style: TextStyle(fontSize: 13, height: 1.4, color: tint),
            ),
          ),
        ],
      ),
    );
  }
}

class _CodeRow extends StatelessWidget {
  const _CodeRow({required this.code, required this.onShare});

  final String code;
  final VoidCallback onShare;

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Expanded(
          child: SelectableText(
            code,
            style: const TextStyle(
              fontSize: 20,
              fontWeight: FontWeight.w900,
              letterSpacing: 4,
            ),
          ),
        ),
        IconButton(
          tooltip: 'Copy',
          icon: const Icon(Icons.copy_rounded),
          onPressed: () {
            Clipboard.setData(ClipboardData(text: code));
            ScaffoldMessenger.of(
              context,
            ).showSnackBar(const SnackBar(content: Text('Code copied')));
          },
        ),
        IconButton(
          tooltip: 'Share',
          icon: const Icon(Icons.ios_share_rounded),
          onPressed: onShare,
        ),
      ],
    );
  }
}

/// Joining: the organizer's question, the rules to accept, and what the
/// organizer will see. Pops with the joined tournament's detail.
class _JoinSheet extends ConsumerStatefulWidget {
  const _JoinSheet({required this.detail, this.code});

  final TournamentDetail detail;
  final String? code;

  @override
  ConsumerState<_JoinSheet> createState() => _JoinSheetState();
}

class _JoinSheetState extends ConsumerState<_JoinSheet> {
  final _answer = TextEditingController();
  bool _accepted = false;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _answer.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final d = widget.detail;
    if (d.joinQuestion != null && _answer.text.trim().isEmpty) {
      setState(() => _error = 'Answer “${d.joinQuestion}” to join.');
      return;
    }
    if (!_accepted) {
      setState(() => _error = 'Accept the rules to join.');
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final joined = await ref
          .read(tournamentsRepositoryProvider)
          .join(
            d.summary.id,
            code: d.summary.isPublic ? null : widget.code,
            answer: _answer.text,
          );
      if (mounted) Navigator.of(context).pop(joined);
    } catch (e) {
      if (mounted) setState(() => _error = friendlyError(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final d = widget.detail;
    final t = d.summary;
    final scheme = Theme.of(context).colorScheme;
    final muted = scheme.onSurface.withValues(alpha: 0.6);
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          20,
          8,
          20,
          20 + MediaQuery.paddingOf(context).bottom,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              'Join ${t.name}',
              style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 6),
            Text(
              'You get ${formatInrCompact(t.capital)} of virtual money in a '
              'separate account for this tournament. Your own portfolio '
              'isn’t touched.',
              style: TextStyle(fontSize: 13, height: 1.45, color: muted),
            ),
            if (d.joinQuestion != null) ...[
              const SizedBox(height: 16),
              TextField(
                controller: _answer,
                maxLength: 120,
                textInputAction: TextInputAction.done,
                decoration: InputDecoration(
                  labelText: d.joinQuestion,
                  helperText: 'The organizer asks this of everyone who joins.',
                ),
              ),
            ],
            if (d.rules != null) ...[
              const SizedBox(height: 12),
              Text(
                'Rules',
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: muted,
                ),
              ),
              const SizedBox(height: 4),
              ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 180),
                child: SingleChildScrollView(
                  child: Text(
                    d.rules!,
                    style: const TextStyle(fontSize: 13, height: 1.45),
                  ),
                ),
              ),
            ],
            const SizedBox(height: 8),
            CheckboxListTile(
              value: _accepted,
              contentPadding: EdgeInsets.zero,
              controlAffinity: ListTileControlAffinity.leading,
              onChanged: _busy
                  ? null
                  : (v) => setState(() {
                      _accepted = v ?? false;
                      _error = null;
                    }),
              title: Text(
                d.rules != null
                    ? 'I accept the rules'
                    : 'I’ll follow the organizer’s rules',
                style: const TextStyle(fontSize: 13.5),
              ),
            ),
            Text(
              '${t.organizer.name} sees your name'
              '${d.joinQuestion != null ? ', your answer' : ''} and your '
              'results: your trades, account value and return. Not your '
              'email address or phone number.',
              style: TextStyle(fontSize: 12, height: 1.4, color: muted),
            ),
            if (t.showStandings) ...[
              const SizedBox(height: 6),
              Text(
                'Its standings are on stockvirtue.com too, where everyone '
                'sees your first name and initial, return and number of '
                'trades.',
                style: TextStyle(fontSize: 12, height: 1.4, color: muted),
              ),
            ],
            if (_error != null) ...[
              const SizedBox(height: 10),
              Text(
                _error!,
                style: const TextStyle(color: Colors.redAccent, fontSize: 12.5),
              ),
            ],
            const SizedBox(height: 16),
            FilledButton(
              onPressed: _busy ? null : _submit,
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(12),
                ),
              ),
              child: _busy
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Text(
                      'Join',
                      style: TextStyle(fontWeight: FontWeight.w800),
                    ),
            ),
          ],
        ),
      ),
    );
  }
}
