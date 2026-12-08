import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/error_mapper.dart';
import '../../../data/models/user.dart';
import '../../auth/auth_controller.dart';
import '../../auth/widgets/auth_ui.dart';
import '../privacy_repository.dart';
import '../widgets/consent_box.dart';
import 'delete_account_screen.dart';

/// Which version of the notice screen an account sees.
enum NoticeMode {
  /// They never accepted a notice: the short notice.
  firstTime,

  /// They accepted an earlier version: when it changed, and what changed.
  updated,
}

/// How the notice screen sets itself up for an account. It is fixed when the
/// screen draws a version, so what the person accepts is what they read.
class NoticeSetup {
  const NoticeSetup({
    required this.mode,
    required this.version,
    required this.updatedAt,
    required this.summary,
    required this.analyticsStart,
    required this.prefilled,
    required this.hadAllowed,
  });

  factory NoticeSetup.of(AppUser? user) {
    if (user == null) {
      return const NoticeSetup(
        mode: NoticeMode.firstTime,
        version: null,
        updatedAt: null,
        summary: null,
        analyticsStart: false,
        prefilled: false,
        hadAllowed: false,
      );
    }
    final accepted = user.acceptedNoticeVersion;
    final updated = user.needsPrivacyNotice &&
        accepted != null &&
        accepted != user.currentNoticeVersion;
    // The person's choice carries over only when the server says it still
    // holds. An older server doesn't say, so the box starts unticked there,
    // as it always did.
    final keep = updated && !user.analyticsReask;
    return NoticeSetup(
      mode: updated ? NoticeMode.updated : NoticeMode.firstTime,
      version: user.currentNoticeVersion,
      updatedAt: user.noticeUpdatedAt,
      summary: user.noticeChangeSummary,
      analyticsStart: keep && user.analyticsConsent,
      prefilled: keep,
      hadAllowed: updated && !keep && user.analyticsConsent,
    );
  }

  final NoticeMode mode;

  /// The notice version shown, which accepting sends.
  final String? version;

  /// When the notice changed (updated mode).
  final DateTime? updatedAt;

  /// What changed (updated mode).
  final NoticeChangeSummary? summary;

  /// The analytics box's starting value.
  final bool analyticsStart;

  /// The box was set to the person's current choice, so accepting tells the
  /// API which value it showed (`analyticsPrefilled`).
  final bool prefilled;

  /// Analytics was on, but this change asks about it afresh: the box starts
  /// unticked with "You had allowed this before."
  final bool hadAllowed;

  /// Whether [other] draws the same screen: the same version, date, summary
  /// and analytics box. A 409 `notice_outdated` can keep the version and
  /// change only the analytics question (it is now asked afresh), so the
  /// whole setup is compared, never the version alone.
  bool sameAs(NoticeSetup other) =>
      mode == other.mode &&
      version == other.version &&
      updatedAt == other.updatedAt &&
      summary?.en == other.summary?.en &&
      summary?.hi == other.summary?.hi &&
      analyticsStart == other.analyticsStart &&
      prefilled == other.prefilled &&
      hadAllowed == other.hadAllowed;
}

const _months = [
  'January', 'February', 'March', 'April', 'May', 'June', //
  'July', 'August', 'September', 'October', 'November', 'December',
];

/// "14 September 2027": the day in India.
String noticeDate(DateTime at) {
  final ist = at.toUtc().add(const Duration(hours: 5, minutes: 30));
  return '${ist.day} ${_months[ist.month - 1]} ${ist.year}';
}

/// Shown before anything else when the account hasn't accepted the current
/// privacy notice (DPDP Act 2023 s.5: notice, and consent, before use).
///
/// First time (accounts from before notices were recorded): a short version
/// of the notice. After a change: "We updated our privacy notice", the date
/// and what changed (in English, Hindi a tap away), with the analytics box
/// set to the person's current choice unless the change concerns analytics.
/// Both: the full notice a tap away (English or Hindi), the 18+ confirmation,
/// the optional analytics choice, and the ways out (sign out, delete the
/// account, ask for a copy of the data).
class PrivacyNoticeScreen extends ConsumerStatefulWidget {
  const PrivacyNoticeScreen({super.key});

  @override
  ConsumerState<PrivacyNoticeScreen> createState() =>
      _PrivacyNoticeScreenState();
}

class _PrivacyNoticeScreenState extends ConsumerState<PrivacyNoticeScreen> {
  late NoticeSetup _setup;
  bool _adult = false;
  bool _analytics = false;
  bool _showHindi = false;
  bool _busy = false;
  String? _error;

  /// The agreement box is outlined: "Agree" was tapped without it.
  bool _nudge = false;

  @override
  void initState() {
    super.initState();
    _setUp(ref.read(authControllerProvider).value);
  }

  /// Starts the boxes for [user]'s current notice: agreement unticked (the
  /// person agrees to what this version says), analytics per [NoticeSetup].
  void _setUp(AppUser? user) {
    _setup = NoticeSetup.of(user);
    _adult = false;
    _analytics = _setup.analyticsStart;
    _showHindi = false;
  }

  static const _tickFirst =
      'Tick the first box to confirm you are 18 or older.';

  void _setAdult(bool v) => setState(() {
        _adult = v;
        if (v) {
          _nudge = false;
          if (_error == _tickFirst) _error = null;
        }
      });

  Future<void> _accept() async {
    if (!_adult) {
      HapticFeedback.mediumImpact();
      setState(() {
        _nudge = true;
        _error = _tickFirst;
      });
      return;
    }
    final setup = _setup;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(authControllerProvider.notifier).acceptPrivacyNotice(
            noticeVersion: setup.version,
            analytics: _analytics,
            analyticsPrefilled: setup.prefilled ? setup.analyticsStart : null,
          );
    } catch (e) {
      if (mounted) setState(() => _error = friendlyError(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    // A newer notice, or a fresh analytics question, arrived while the screen
    // was open (accepting answered 409, or a refresh found it): start again
    // with what it says, so the person accepts what they now read.
    ref.listen<AsyncValue<AppUser?>>(authControllerProvider, (_, next) {
      final user = next.value;
      if (user == null || !user.needsPrivacyNotice) return;
      if (!NoticeSetup.of(user).sameAs(_setup)) setState(() => _setUp(user));
    });

    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final dark = theme.brightness == Brightness.dark;
    final muted = scheme.onSurface.withValues(alpha: 0.7);
    final updated = _setup.mode == NoticeMode.updated;
    final headline = theme.textTheme.titleLarge?.copyWith(
      fontWeight: FontWeight.w800,
      letterSpacing: -0.2,
    );
    final still = MediaQuery.disableAnimationsOf(context);
    final small = theme.textTheme.labelLarge?.copyWith(
      fontWeight: FontWeight.w700,
    );

    final card = AuthCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _Seal(icon: updated ? Icons.update_rounded : Icons.privacy_tip_outlined),
          const SizedBox(height: 12),
          if (updated)
            ..._updatedIntro(headline, muted, scheme)
          else
            ..._firstTimeIntro(headline, muted, scheme),
          Wrap(
            spacing: 4,
            children: [
              TextButton.icon(
                onPressed: () => openWebPage(context, privacyNoticeUrl),
                icon: const Icon(Icons.open_in_new, size: 16),
                label: const Text('Full privacy notice'),
              ),
              TextButton(
                onPressed: () => openWebPage(context, privacyNoticeHindiUrl),
                child: const Text('हिंदी में पढ़ें'),
              ),
            ],
          ),
          const SizedBox(height: 8),
          _choices(scheme, dark, muted, updated),
          AnimatedSize(
            duration: const Duration(milliseconds: 200),
            alignment: Alignment.topCenter,
            child: _error == null
                ? const SizedBox(width: double.infinity)
                : Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: AuthErrorNote(message: _error!),
                  ),
          ),
          const SizedBox(height: 16),
          AuthPrimaryButton(
            label: 'Agree and continue',
            loading: _busy,
            onPressed: _busy ? null : _accept,
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: TextButton(
                  onPressed: _busy
                      ? null
                      : () => ref.read(authControllerProvider.notifier).logout(),
                  style: TextButton.styleFrom(
                    foregroundColor: muted,
                    textStyle: small,
                  ),
                  child: const Text('Sign out'),
                ),
              ),
              Expanded(
                child: TextButton(
                  onPressed: _busy
                      ? null
                      : () => Navigator.of(context).push(
                            MaterialPageRoute(
                              builder: (_) => const DeleteAccountScreen(),
                            ),
                          ),
                  style: TextButton.styleFrom(
                    foregroundColor: Colors.redAccent,
                    textStyle: small,
                  ),
                  child: const Text('Delete my account'),
                ),
              ),
            ],
          ),
        ],
      ),
    );

    return Scaffold(
      body: Stack(
        children: [
          // The sign-in screen's backdrop, held still: this card follows it.
          const Positioned.fill(
            child: AuthBackdrop(ambient: AlwaysStoppedAnimation(0.12)),
          ),
          SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(16, 20, 16, 24),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 480),
                  // Rises into place once, like a dialog opening.
                  child: TweenAnimationBuilder<double>(
                    tween: Tween(begin: still ? 1 : 0, end: 1),
                    duration: const Duration(milliseconds: 420),
                    curve: Curves.easeOutCubic,
                    builder: (_, v, child) => Opacity(
                      opacity: v,
                      child: Transform.translate(
                        offset: Offset(0, (1 - v) * 28),
                        child: child,
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const Center(child: AuthLogo(size: 52)),
                        const SizedBox(height: 16),
                        card,
                        const SizedBox(height: 8),
                        // The app's own Privacy & your data screen is behind
                        // this gate, so the request form on the website.
                        Center(
                          child: TextButton.icon(
                            onPressed: () =>
                                openWebPage(context, privacyRequestsUrl),
                            style: TextButton.styleFrom(
                              foregroundColor: muted,
                              textStyle: small,
                            ),
                            icon: const Icon(Icons.open_in_new, size: 16),
                            label: const Text('Ask for a copy of your data'),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  /// The two choices on a soft panel: the agreement (outlined when "Agree"
  /// was tapped without it) and the optional analytics. A Material, so the
  /// rows' ink shows on it.
  Widget _choices(ColorScheme scheme, bool dark, Color muted, bool updated) {
    final shape = RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(12),
    );
    const padding = EdgeInsets.symmetric(horizontal: 4);
    final agreement = CheckboxListTile(
      value: _adult,
      onChanged: _busy ? null : (v) => _setAdult(v ?? false),
      controlAffinity: ListTileControlAffinity.leading,
      contentPadding: padding,
      shape: shape,
      title: Text(
        updated
            ? 'I am 18 or older, and I agree to the updated privacy notice '
                'and the terms of use.'
            : 'I am 18 or older, and I agree to the privacy notice and the '
                'terms of use.',
        style: const TextStyle(
          fontSize: 13.5,
          fontWeight: FontWeight.w600,
          height: 1.35,
        ),
      ),
    );
    final analytics = CheckboxListTile(
      value: _analytics,
      onChanged:
          _busy ? null : (v) => setState(() => _analytics = v ?? false),
      controlAffinity: ListTileControlAffinity.leading,
      contentPadding: padding,
      shape: shape,
      title: Text(
        'Optional: help improve the app by sharing which screens I use '
        '(Google Analytics for Firebase). Never my trades or my identity.',
        style: TextStyle(
          fontSize: 13,
          height: 1.35,
          fontWeight: FontWeight.w400,
          color: muted,
        ),
      ),
      subtitle: _setup.hadAllowed
          ? Text(
              'You had allowed this before.',
              style: TextStyle(fontSize: 12.5, color: muted),
            )
          : null,
    );
    return Material(
      color: scheme.surfaceContainerHighest.withValues(
        alpha: dark ? 0.28 : 0.5,
      ),
      borderRadius: BorderRadius.circular(16),
      child: Padding(
        padding: const EdgeInsets.all(4),
        child: Column(
          children: [
            AnimatedContainer(
              duration: const Duration(milliseconds: 220),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(12),
                border: Border.all(
                  color: _nudge
                      ? Colors.redAccent.withValues(alpha: 0.7)
                      : Colors.transparent,
                  width: 1.4,
                ),
              ),
              child: agreement,
            ),
            analytics,
          ],
        ),
      ),
    );
  }

  /// First time: what we do with the data, in five points.
  List<Widget> _firstTimeIntro(
    TextStyle? headline,
    Color muted,
    ColorScheme scheme,
  ) {
    Widget point(IconData icon, String title, String body) => Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 32,
                height: 32,
                decoration: BoxDecoration(
                  color: scheme.primary.withValues(alpha: 0.1),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Icon(icon, size: 18, color: scheme.primary),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Text.rich(
                  TextSpan(
                    children: [
                      TextSpan(
                        text: '$title ',
                        style: const TextStyle(fontWeight: FontWeight.w700),
                      ),
                      TextSpan(text: body, style: TextStyle(color: muted)),
                    ],
                  ),
                  style: const TextStyle(fontSize: 13.5, height: 1.4),
                ),
              ),
            ],
          ),
        );
    return [
      Text('Your privacy', style: headline),
      const SizedBox(height: 6),
      Text(
        'Before you carry on, here is what we do with your data, under '
        'India’s Digital Personal Data Protection Act, 2023.',
        style: TextStyle(color: muted, height: 1.4),
      ),
      const SizedBox(height: 20),
      point(
        Icons.person_outline,
        'Your account:',
        'your email, phone and name, to sign you in and keep your '
            'account safe.',
      ),
      point(
        Icons.candlestick_chart_outlined,
        'Your practice trading:',
        'virtual wallet, orders, portfolio and watchlists. Virtual '
            'money only; we never ask for bank, card, PAN or Aadhaar.',
      ),
      point(
        Icons.emoji_events_outlined,
        'Leaderboards and rooms:',
        'other traders see your display name and returns. Use a '
            'nickname if you prefer.',
      ),
      point(
        Icons.shield_outlined,
        'Security:',
        'IP address and device details, kept a year as the law '
            'requires.',
      ),
      point(
        Icons.tune,
        'Your rights:',
        'download your data, correct it, name a nominee, complain, or '
            'delete your account any time from Profile → Privacy & your '
            'data.',
      ),
    ];
  }

  /// After a change: when, and what changed (Hindi a tap away).
  List<Widget> _updatedIntro(
    TextStyle? headline,
    Color muted,
    ColorScheme scheme,
  ) {
    final date = _setup.updatedAt;
    final summary = _setup.summary;
    final en = summary?.en ?? '';
    final hi = summary?.hi ?? '';
    return [
      Text('We updated our privacy notice', style: headline),
      if (date != null) ...[
        const SizedBox(height: 6),
        Text(
          'On ${noticeDate(date)} we changed our privacy notice.',
          style: TextStyle(color: muted, height: 1.4),
        ),
      ],
      if (en.isNotEmpty || hi.isNotEmpty) ...[
        const SizedBox(height: 14),
        Container(
          width: double.infinity,
          padding: const EdgeInsets.fromLTRB(14, 12, 14, 4),
          decoration: BoxDecoration(
            color: scheme.primary.withValues(alpha: 0.07),
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: scheme.primary.withValues(alpha: 0.18)),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (en.isNotEmpty)
                Text.rich(
                  TextSpan(
                    children: [
                      const TextSpan(
                        text: 'What changed: ',
                        style: TextStyle(fontWeight: FontWeight.w700),
                      ),
                      TextSpan(text: en),
                    ],
                  ),
                  style: const TextStyle(fontSize: 13.5, height: 1.4),
                ),
              if (hi.isNotEmpty) ...[
                Semantics(
                  expanded: _showHindi,
                  child: TextButton.icon(
                    onPressed: () => setState(() => _showHindi = !_showHindi),
                    style: TextButton.styleFrom(
                      padding: EdgeInsets.zero,
                      visualDensity: VisualDensity.compact,
                    ),
                    icon: Icon(
                      _showHindi ? Icons.expand_less : Icons.expand_more,
                      size: 18,
                    ),
                    label: const Text('हिंदी में पढ़ें'),
                  ),
                ),
                if (_showHindi)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: Text(
                      hi,
                      locale: const Locale('hi', 'IN'),
                      style: const TextStyle(fontSize: 13.5, height: 1.5),
                    ),
                  ),
              ] else
                const SizedBox(height: 8),
            ],
          ),
        ),
      ],
      const SizedBox(height: 12),
    ];
  }
}

/// The card's emblem: an icon in a glowing ring.
class _Seal extends StatelessWidget {
  const _Seal({required this.icon});
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Align(
      alignment: Alignment.centerLeft,
      child: Container(
        width: 46,
        height: 46,
        decoration: BoxDecoration(
          shape: BoxShape.circle,
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [
              scheme.primary.withValues(alpha: 0.22),
              scheme.tertiary.withValues(alpha: 0.12),
            ],
          ),
          border: Border.all(color: scheme.primary.withValues(alpha: 0.35)),
        ),
        child: Icon(icon, size: 24, color: scheme.primary),
      ),
    );
  }
}
