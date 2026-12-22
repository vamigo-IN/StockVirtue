import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../core/error_mapper.dart';
import '../../../data/models/challenge.dart';
import '../../ads/ads_providers.dart';
import '../../ads/rewarded_ads.dart';
import '../../notifications/notifications_provider.dart';
import '../../portfolio/portfolio_providers.dart';
import '../../quiz/widgets/coin_burst.dart';
import '../../quiz/widgets/periodic_shine.dart';
import '../challenge_repository.dart';
import '../challenge_text.dart';

/// The daily challenge's bonus wallet: right answers wait here until the
/// person redeems them, with one rewarded ad for everything waiting (or
/// directly, when the admin has rewarded ads off). Nothing while nothing
/// waits.
class ChallengeWalletCard extends ConsumerStatefulWidget {
  const ChallengeWalletCard({super.key});

  @override
  ConsumerState<ChallengeWalletCard> createState() =>
      _ChallengeWalletCardState();
}

class _ChallengeWalletCardState extends ConsumerState<ChallengeWalletCard> {
  final _button = GlobalKey();
  bool _redeeming = false;
  bool _warmed = false;
  String? _note;

  static const _gold = Color(0xFFE59A0B);

  void _say(String text) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> _redeem(ChallengeWallet w) async {
    if (_redeeming || w.waiting <= 0) return;
    setState(() {
      _redeeming = true;
      _note = null;
    });
    final repo = ref.read(challengeRepositoryProvider);
    final controller = ref.read(challengeProvider.notifier);
    try {
      ChallengeClaim? out;
      final pending = controller.pendingTicket;
      if (!w.needsAd) {
        out = await repo.claimBonus();
      } else if (pending != null) {
        out = await _confirm(pending);
      } else {
        final ticket = await repo.bonusTicket();
        if (!mounted) return;
        final shown = await showRewardedAd(
          ref.read(adsProvider),
          ticket: ticket,
        );
        if (!mounted) return;
        switch (shown) {
          case RewardedOutcome.rewarded:
            out = await _confirm(ticket);
          case RewardedOutcome.closedEarly:
            _note = 'Watch the ad to the end to redeem your bonus.';
          case RewardedOutcome.unavailable:
            if (w.noAdFallback) {
              out = await repo.claimBonus(noAd: true);
            } else {
              _note =
                  'No ad is available right now. Try again in a little while.';
            }
        }
      }
      if (out != null && out.claimed && mounted) _paid(out.amount, w);
    } catch (e) {
      _note = friendlyError(e);
      // It may have been paid by AdMob's callback meanwhile.
      unawaited(controller.refresh());
    } finally {
      if (mounted) setState(() => _redeeming = false);
    }
  }

  /// Redeems with the watched ad's ticket; under server-side verification
  /// the bonus is paid once AdMob's callback reaches the server, so this
  /// asks a few times.
  Future<ChallengeClaim?> _confirm(String ticket) async {
    final repo = ref.read(challengeRepositoryProvider);
    final controller = ref.read(challengeProvider.notifier);
    for (var attempt = 0; attempt < 6; attempt++) {
      if (attempt > 0) await Future<void>.delayed(const Duration(seconds: 2));
      if (!mounted) return null;
      final out = await repo.claimBonus(ticket: ticket);
      if (out.claimed) {
        controller.pendingTicket = null;
        return out;
      }
    }
    controller.pendingTicket = ticket;
    _note =
        'Google is still confirming the ad. Your bonus will be added within '
        'a few minutes: pull down to check again.';
    return null;
  }

  void _paid(int amount, ChallengeWallet w) {
    final paid = amount > 0 ? amount : w.waiting;
    final from = _button.currentContext;
    if (from != null) showCoinBurst(from, coins: 26);
    ref.invalidate(portfolioProvider);
    unawaited(ref.read(challengeProvider.notifier).refresh());
    unawaited(
      ref
          .read(notificationsProvider.notifier)
          .push(
            kind: AppNotificationKind.info,
            title: 'Bonus added: ${challengeRupees(paid)}',
            body:
                'Your daily challenge bonus, in virtual money. It’s in your '
                'cash balance.',
          ),
    );
    _say('${challengeRupees(paid)} (virtual) added to your cash balance.');
  }

  @override
  Widget build(BuildContext context) {
    final w = ref.watch(challengeProvider.select((s) => s.value?.wallet));
    if (w == null || w.waiting <= 0) {
      final note = _note;
      return note == null
          ? const SizedBox.shrink()
          : Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(note, style: Theme.of(context).textTheme.bodySmall),
            );
    }
    if (w.needsAd && !_warmed && Visibility.of(context)) {
      // Have an ad ready by the time they tap (once the tab shows).
      _warmed = true;
      warmRewardedAd(ref.read(adsProvider));
    }
    final t = Theme.of(context).textTheme;
    final dark = Theme.of(context).brightness == Brightness.dark;
    final note = _note;
    return Container(
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(AppRadius.lg),
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: dark
              ? const [Color(0xFF3A2A06), Color(0xFF221A0A)]
              : const [Color(0xFFFFF3D6), Color(0xFFFFE6A8)],
        ),
        border: Border.all(color: _gold.withValues(alpha: 0.5)),
      ),
      padding: const EdgeInsets.all(AppSpace.md),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Container(
                width: 46,
                height: 46,
                alignment: Alignment.center,
                decoration: const BoxDecoration(
                  shape: BoxShape.circle,
                  gradient: LinearGradient(
                    colors: [Color(0xFFFFD866), Color(0xFFF0A012)],
                    begin: Alignment.topLeft,
                    end: Alignment.bottomRight,
                  ),
                ),
                child: const Icon(
                  Icons.savings_rounded,
                  color: Color(0xFF3A2200),
                  size: 25,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'CHALLENGE BONUS',
                      style: t.labelSmall?.copyWith(
                        fontSize: 10.5,
                        fontWeight: FontWeight.w800,
                        letterSpacing: 0.8,
                        color: _gold,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${challengeRupees(w.waiting)} waiting',
                      style: t.titleLarge?.copyWith(
                        fontWeight: FontWeight.w800,
                        fontFeatures: const [FontFeature.tabularFigures()],
                      ),
                    ),
                    Text(
                      'For ${w.days} right answer${w.days == 1 ? '' : 's'}. '
                      'Redeem it to add it to your cash balance (virtual '
                      'money).',
                      style: t.bodySmall?.copyWith(height: 1.35),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 12),
          PeriodicShine(
            key: _button,
            enabled: !_redeeming,
            radius: AppRadius.sm,
            child: FilledButton.icon(
              style: FilledButton.styleFrom(
                backgroundColor: const Color(0xFFF0A012),
                foregroundColor: const Color(0xFF2A1800),
                minimumSize: const Size.fromHeight(46),
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(AppRadius.sm),
                ),
              ),
              onPressed: _redeeming ? null : () => _redeem(w),
              icon: _redeeming
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2.2),
                    )
                  : Icon(
                      w.needsAd
                          ? Icons.play_circle_fill_rounded
                          : Icons.redeem_rounded,
                    ),
              label: Text(
                w.needsAd ? 'Watch an ad to redeem' : 'Redeem now',
                style: const TextStyle(fontWeight: FontWeight.w800),
              ),
            ),
          ),
          if (note != null) ...[
            const SizedBox(height: 8),
            Text(note, style: t.bodySmall?.copyWith(height: 1.35)),
          ],
        ],
      ),
    );
  }
}
