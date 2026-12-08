import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../privacy/privacy_repository.dart';
import '../../privacy/widgets/consent_box.dart';
import '../auth_controller.dart';
import '../auth_errors.dart';
import '../auth_repository.dart';
import '../widgets/auth_ui.dart';
import '../widgets/new_account_sheet.dart';
import 'email_verify_screen.dart';
import 'forgot_password_screen.dart';
import 'phone_screen.dart';

/// Where the sign-in screen is: choosing a way in, or the email form.
enum _Stage { choose, signIn, signUp }

/// The entry screen. Google first, then email, then phone (while the
/// admin's `mobileOtpEnabled` switch is on). Email opens its form, to sign
/// in, or, from "Don't have an account? Sign up", to create an account.
///
/// Consent is asked once, when an account is created: on the email sign-up
/// form (the 18+ agreement, required; analytics, optional), or on the
/// new-account sheet when a Google or phone sign-in turns out to be new
/// ([SignUpConsentNeeded]). Signing in asks nothing. An existing account
/// that never agreed meets the privacy notice after signing in.
class LoginScreen extends ConsumerStatefulWidget {
  const LoginScreen({super.key});

  @override
  ConsumerState<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends ConsumerState<LoginScreen>
    with TickerProviderStateMixin {
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _referral = TextEditingController();
  final _emailFocus = FocusNode();
  final _passwordFocus = FocusNode();
  final _referralFocus = FocusNode();

  /// The agreement panel, scrolled into view when it needs a tick.
  final _consentKey = GlobalKey();

  _Stage _stage = _Stage.choose;
  bool _busy = false;
  bool _googleBusy = false;
  bool _obscure = true;

  /// Sign-up: the referral field, behind "Have a referral code?".
  bool _showReferral = false;

  /// A problem with the attempt as a whole (the server's answer, the
  /// agreement). Field problems show under their field instead.
  String? _error;
  String? _emailError;
  String? _passwordError;

  /// "Did you mean name@gmail.com?", after the email field is left.
  String? _emailFix;

  /// "18 or older, and I agree": needed to create an account (DPDP Act
  /// 2023: consent before any processing). Asked on the sign-up form only.
  bool _consent = false;
  bool _consentNudge = false;
  bool _analyticsConsent = false;

  // One-shot staggered entrance; one looping controller for the live
  // background (drifting glow + oscillating candles).
  late final AnimationController _entrance;
  late final AnimationController _ambient;

  @override
  void initState() {
    super.initState();
    _entrance = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1100),
    )..forward();
    _ambient = AnimationController(
      vsync: this,
      duration: const Duration(seconds: 14),
    );
    _emailFocus.addListener(_checkEmail);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // "Remove animations" in the phone's settings: a still backdrop and no
    // entrance. Otherwise the backdrop drifts.
    if (MediaQuery.disableAnimationsOf(context)) {
      _ambient.stop();
      _entrance.value = 1;
    } else if (!_ambient.isAnimating) {
      _ambient.repeat();
    }
  }

  @override
  void dispose() {
    _entrance.dispose();
    _ambient.dispose();
    _email.dispose();
    _password.dispose();
    _referral.dispose();
    _emailFocus.dispose();
    _passwordFocus.dispose();
    _referralFocus.dispose();
    super.dispose();
  }

  bool get _signingUp => _stage == _Stage.signUp;

  /// Shows "Did you mean …?" when the address just left looks mistyped.
  void _checkEmail() {
    if (_emailFocus.hasFocus || !mounted) return;
    final fix = emailTypoFix(_email.text.trim());
    if (fix != _emailFix) setState(() => _emailFix = fix);
  }

  void _useEmailFix() {
    final fix = _emailFix;
    if (fix == null) return;
    _email.value = TextEditingValue(
      text: fix,
      selection: TextSelection.collapsed(offset: fix.length),
    );
    setState(() {
      _emailFix = null;
      _emailError = null;
    });
  }

  /// Moves between choosing a way in and the email form. Opening the form
  /// goes straight to its first empty field.
  void _go(_Stage stage) {
    if (stage == _stage) return;
    HapticFeedback.selectionClick();
    setState(() {
      _stage = stage;
      _error = null;
      _emailError = null;
      _passwordError = null;
    });
    if (stage == _Stage.choose) {
      FocusManager.instance.primaryFocus?.unfocus();
      return;
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || _stage != stage) return;
      (_email.text.trim().isEmpty ? _emailFocus : _passwordFocus)
          .requestFocus();
    });
  }

  void _setConsent(bool v) {
    ref.read(authControllerProvider.notifier).consentGiven = v;
    setState(() {
      _consent = v;
      if (v) {
        _consentNudge = false;
        if (_error == _consentMessage || _error == _refusal) _error = null;
      }
    });
  }

  void _setAnalyticsConsent(bool v) {
    ref.read(authControllerProvider.notifier).analyticsConsent = v;
    setState(() => _analyticsConsent = v);
  }

  /// The server's words when it refused the agreement (428 consent_required
  /// or 409 notice_outdated), until the person ticks the box again.
  String? _refusal;

  /// The sign-up was refused over the notice: untick the box (the
  /// controller has dropped the agreement and will read the notice afresh),
  /// point at it and say why. The person ticks again, informed; nothing is
  /// retried for them.
  void _onConsentRefused(ConsentRefusal? refusal) {
    if (refusal == null || !mounted) return;
    setState(() {
      _consent = false;
      _consentNudge = true;
      _refusal = refusal.message;
      _error = refusal.message;
    });
    _revealConsent();
  }

  static const _consentMessage =
      'Tick the box to confirm you are 18 or older and agree to the privacy notice.';

  /// Whether the person has agreed; nudges them to the box when not.
  bool _requireConsent() {
    if (_consent) return true;
    setState(() {
      _consentNudge = true;
      _error = _consentMessage;
    });
    HapticFeedback.mediumImpact();
    _revealConsent();
    return false;
  }

  /// Brings the agreement panel into view (it can be below the fold).
  void _revealConsent() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final ctx = _consentKey.currentContext;
      if (ctx == null || !mounted) return;
      Scrollable.ensureVisible(
        ctx,
        duration: const Duration(milliseconds: 320),
        curve: Curves.easeOutCubic,
        alignment: 0.4,
      );
    });
  }

  void _openReferral() {
    setState(() => _showReferral = true);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _referralFocus.requestFocus();
    });
  }

  void _toVerify(String email) {
    Navigator.of(
      context,
    ).push(MaterialPageRoute(builder: (_) => EmailVerifyScreen(email: email)));
  }

  static final _emailPattern = RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$');

  Future<void> _submitEmail() async {
    final email = _email.text.trim();
    final password = _password.text;
    final emailError = email.isEmpty
        ? 'Enter your email address.'
        : _emailPattern.hasMatch(email)
        ? null
        : 'Enter a valid email address.';
    final passwordError = password.isEmpty
        ? 'Enter your password.'
        : password.length < 6
        ? 'Password must be at least 6 characters.'
        : null;
    if (emailError != null || passwordError != null) {
      setState(() {
        _emailError = emailError;
        _passwordError = passwordError;
        _error = null;
      });
      HapticFeedback.mediumImpact();
      (emailError != null ? _emailFocus : _passwordFocus).requestFocus();
      return;
    }
    if (_signingUp && !_requireConsent()) return;
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final controller = ref.read(authControllerProvider.notifier);
      if (_signingUp) {
        // Stash any referral code now; it's redeemed at profile-completion
        // once the account exists and is authenticated.
        final code = _referral.text.trim().toUpperCase();
        controller.pendingReferralCode = code.isEmpty ? null : code;
        // Creates the account + emails an OTP; finish on the verify screen.
        await controller.registerWithEmail(email, password);
        if (!mounted) return;
        _toVerify(email);
      } else {
        final needsVerification = await controller.loginWithEmail(
          email,
          password,
        );
        if (!mounted) return;
        if (needsVerification) {
          _toVerify(email);
        }
        // Otherwise we're signed in and the AuthGate routes us onward (the
        // AutofillGroup then offers to save the password).
      }
    } catch (e) {
      if (mounted) setState(() => _error = friendlyAuthError(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _signInWithGoogle() async {
    setState(() {
      _googleBusy = true;
      _error = null;
    });
    try {
      // Signed in: the AuthGate routes onward.
      await ref.read(authControllerProvider.notifier).signInWithGoogle();
    } on SignInCancelled {
      // They closed Google's account picker: nothing to say.
    } on SignUpConsentNeeded {
      // A Google account new to StockVirtue: agree once, and it's created.
      if (mounted) await askToCreateAccount(context, ref);
    } catch (e) {
      if (mounted) setState(() => _error = friendlyAuthError(e));
    } finally {
      if (mounted) setState(() => _googleBusy = false);
    }
  }

  void _goToPhone() {
    Navigator.of(
      context,
    ).push(MaterialPageRoute(builder: (_) => const PhoneScreen()));
  }

  void _goToForgotPassword() {
    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => ForgotPasswordScreen(initialEmail: _email.text.trim()),
      ),
    );
  }

  /// Staggered fade + rise for the page's pieces, keyed by [index]. The curve
  /// is applied by hand: a CurvedAnimation made here would add a listener to
  /// [_entrance] on every rebuild (and the form rebuilds as people type).
  Widget _reveal(int index, Widget child) {
    final start = (0.12 + index * 0.1).clamp(0.0, 0.7);
    final curve = Interval(
      start,
      (start + 0.45).clamp(0.0, 1.0),
      curve: Curves.easeOutCubic,
    );
    return AnimatedBuilder(
      animation: _entrance,
      builder: (_, c) {
        final v = curve.transform(_entrance.value);
        return Opacity(
          opacity: v.clamp(0.0, 1.0),
          child: Transform.translate(offset: Offset(0, (1 - v) * 18), child: c),
        );
      },
      child: child,
    );
  }

  @override
  Widget build(BuildContext context) {
    ref.listen<ConsentRefusal?>(
      consentRefusalProvider,
      (_, refusal) => _onConsentRefused(refusal),
    );
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final muted = scheme.onSurface.withValues(alpha: 0.65);
    final busy = _busy || _googleBusy;
    final showPhone = ref
        .watch(authConfigProvider)
        .maybeWhen(data: (c) => c.mobileOtpEnabled, orElse: () => false);
    final last = ref.watch(lastSignInProvider).value;
    final still = MediaQuery.disableAnimationsOf(context);
    final size = MediaQuery.sizeOf(context);
    // Room for a bigger logo (not on small phones), and for the highlights
    // where they also fit on one line.
    final roomy = size.height >= 780;
    final choosing = _stage == _Stage.choose;
    final showHighlights = choosing && roomy && size.width >= 380;
    final motion = Duration(milliseconds: still ? 0 : 280);

    final hero = Column(
      children: [
        // The logo pops in, and shrinks while the email form is open.
        AnimatedBuilder(
          animation: _entrance,
          builder: (_, c) => Transform.scale(
            scale: 0.7 + 0.3 * _logoPop.transform(_entrance.value),
            child: c,
          ),
          child: TweenAnimationBuilder<double>(
            tween: Tween(end: choosing ? (roomy ? 96 : 80) : 60),
            duration: motion,
            curve: Curves.easeOutCubic,
            builder: (_, s, _) => AuthLogo(size: s),
          ),
        ),
        const SizedBox(height: 12),
        Text(
          'StockVirtue',
          textAlign: TextAlign.center,
          style: theme.textTheme.headlineSmall?.copyWith(
            fontWeight: FontWeight.w900,
            letterSpacing: -0.4,
          ),
        ),
        AnimatedSize(
          duration: motion,
          curve: Curves.easeOutCubic,
          alignment: Alignment.topCenter,
          child: !choosing
              ? const SizedBox(width: double.infinity)
              : Column(
                  children: [
                    const SizedBox(height: 4),
                    Text(
                      // Two even lines rather than one long one and a
                      // stray word.
                      'Trade Indian markets with\n₹10,00,000 of virtual money.',
                      textAlign: TextAlign.center,
                      style: theme.textTheme.bodyMedium?.copyWith(color: muted),
                    ),
                    if (showHighlights)
                      const Padding(
                        padding: EdgeInsets.only(top: 14),
                        child: _Highlights(),
                      ),
                  ],
                ),
        ),
      ],
    );

    final content = switch (_stage) {
      _Stage.choose => _choose(theme, muted, busy, showPhone, last),
      _Stage.signIn || _Stage.signUp => _emailForm(theme, muted, busy),
    };

    final card = AuthCard(
      // The new step fades and rises in; it lays out at once, so nothing
      // under a finger moves out of reach mid-animation.
      child: TweenAnimationBuilder<double>(
        key: ValueKey(_stage),
        tween: Tween(begin: still ? 1 : 0, end: 1),
        duration: const Duration(milliseconds: 260),
        curve: Curves.easeOutCubic,
        builder: (_, v, child) => Opacity(
          opacity: v,
          child: Transform.translate(
            offset: Offset(0, (1 - v) * 10),
            child: child,
          ),
        ),
        child: content,
      ),
    );

    final pieces = <Widget>[
      hero,
      Padding(
        padding: EdgeInsets.only(top: roomy ? 22 : 16),
        child: card,
      ),
      const _Footer(),
    ];

    return PopScope(
      // Back from the email form returns to the ways in.
      canPop: choosing,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop && !busy) _go(_Stage.choose);
      },
      child: Scaffold(
        body: Stack(
          children: [
            // Live, drifting glow + candlestick backdrop, on its own layer
            // so its frames don't repaint the form.
            Positioned.fill(
              child: RepaintBoundary(child: AuthBackdrop(ambient: _ambient)),
            ),
            // A tap outside the fields puts the keyboard away.
            GestureDetector(
              behavior: HitTestBehavior.translucent,
              onTap: () => FocusManager.instance.primaryFocus?.unfocus(),
              child: SafeArea(
                child: Center(
                  child: SingleChildScrollView(
                    keyboardDismissBehavior:
                        ScrollViewKeyboardDismissBehavior.onDrag,
                    padding: const EdgeInsets.fromLTRB(20, 20, 20, 24),
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 440),
                      child: RepaintBoundary(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            for (var i = 0; i < pieces.length; i++)
                              _reveal(i, pieces[i]),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  static const _logoPop = Interval(0.0, 0.5, curve: Curves.easeOutBack);

  /// The ways in: Google, email, phone; and the way to a new account.
  Widget _choose(
    ThemeData theme,
    Color muted,
    bool busy,
    bool showPhone,
    String? last,
  ) {
    String? lastUsed(String method) => last == method ? 'Last used' : null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          last == null ? 'Welcome' : 'Welcome back',
          style: theme.textTheme.titleLarge?.copyWith(
            fontWeight: FontWeight.w800,
          ),
        ),
        const SizedBox(height: 2),
        Text(
          last == null
              ? 'Sign in or create your account.'
              : 'Sign in the way you did before.',
          style: theme.textTheme.bodyMedium?.copyWith(color: muted),
        ),
        const SizedBox(height: 18),
        AuthPrimaryButton(
          icon: Icons.account_circle_outlined,
          label: 'Continue with Google',
          loading: _googleBusy,
          badge: lastUsed('google'),
          onPressed: busy ? null : _signInWithGoogle,
        ),
        const SizedBox(height: 12),
        AuthOptionButton(
          icon: Icons.mail_outline_rounded,
          label: 'Continue with email',
          badge: lastUsed('email'),
          onPressed: busy ? null : () => _go(_Stage.signIn),
        ),
        if (showPhone) ...[
          const SizedBox(height: 12),
          AuthOptionButton(
            icon: Icons.phone_iphone_rounded,
            label: 'Continue with phone number',
            badge: lastUsed('phone'),
            onPressed: busy ? null : _goToPhone,
          ),
        ],
        _errorArea(),
        const SizedBox(height: 10),
        _SwitchLine(
          question: 'Don’t have an account?',
          action: 'Sign up',
          onTap: busy ? null : () => _go(_Stage.signUp),
        ),
      ],
    );
  }

  /// The email form: signing in, or creating an account.
  Widget _emailForm(ThemeData theme, Color muted, bool busy) {
    final signUp = _signingUp;
    // The agreement's own messages show by the box, not up here.
    final consentError =
        _error != null && (_error == _consentMessage || _error == _refusal);

    final emailField = TextField(
      controller: _email,
      focusNode: _emailFocus,
      keyboardType: TextInputType.emailAddress,
      autofillHints: const [AutofillHints.email],
      autocorrect: false,
      textInputAction: TextInputAction.next,
      enabled: !busy,
      onChanged: (_) {
        if (_emailError != null || _emailFix != null) {
          setState(() {
            _emailError = null;
            _emailFix = null;
          });
        }
      },
      onSubmitted: (_) => _passwordFocus.requestFocus(),
      decoration: InputDecoration(
        labelText: 'Email',
        prefixIcon: const Icon(Icons.mail_outline_rounded),
        errorText: _emailError,
      ),
    );

    final passwordField = TextField(
      controller: _password,
      focusNode: _passwordFocus,
      obscureText: _obscure,
      autofillHints: [
        signUp ? AutofillHints.newPassword : AutofillHints.password,
      ],
      textInputAction: TextInputAction.done,
      enabled: !busy,
      // Also redraws the strength meter.
      onChanged: (_) => setState(() => _passwordError = null),
      onSubmitted: (_) => busy ? null : _submitEmail(),
      decoration: InputDecoration(
        labelText: 'Password',
        prefixIcon: const Icon(Icons.lock_outline_rounded),
        errorText: _passwordError,
        suffixIcon: IconButton(
          tooltip: _obscure ? 'Show password' : 'Hide password',
          icon: Icon(
            _obscure
                ? Icons.visibility_off_outlined
                : Icons.visibility_outlined,
          ),
          onPressed: () => setState(() => _obscure = !_obscure),
        ),
      ),
    );

    final fix = _emailFix;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _FormHeader(
          title: signUp ? 'Create your account' : 'Sign in with email',
          onBack: busy ? null : () => _go(_Stage.choose),
        ),
        const SizedBox(height: 14),
        AutofillGroup(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              emailField,
              if (fix != null)
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton.icon(
                    onPressed: busy ? null : _useEmailFix,
                    icon: const Icon(Icons.auto_fix_high_rounded, size: 18),
                    label: Text.rich(
                      TextSpan(
                        children: [
                          const TextSpan(text: 'Did you mean '),
                          TextSpan(
                            text: fix,
                            style: const TextStyle(fontWeight: FontWeight.w800),
                          ),
                          const TextSpan(text: '?'),
                        ],
                      ),
                    ),
                  ),
                ),
              const SizedBox(height: 12),
              passwordField,
            ],
          ),
        ),
        if (signUp) ...[
          const SizedBox(height: 10),
          PasswordStrengthMeter(password: _password.text),
          const SizedBox(height: 4),
          _referralPart(busy),
        ] else
          Align(
            alignment: Alignment.centerRight,
            child: TextButton(
              onPressed: busy ? null : _goToForgotPassword,
              child: const Text('Forgot password?'),
            ),
          ),
        if (!consentError) _errorArea(),
        if (signUp) ...[
          const SizedBox(height: 12),
          KeyedSubtree(
            key: _consentKey,
            child: _ConsentPanel(
              error: consentError ? _error : null,
              agreement: ConsentBox(
                value: _consent,
                onChanged: _setConsent,
                enabled: !busy,
                highlight: _consentNudge,
              ),
              optional: AnalyticsConsentBox(
                value: _analyticsConsent,
                onChanged: _setAnalyticsConsent,
                enabled: !busy,
              ),
            ),
          ),
          const SizedBox(height: 14),
        ] else
          const SizedBox(height: 4),
        AuthPrimaryButton(
          label: signUp ? 'Create account' : 'Sign in',
          loading: _busy,
          onPressed: busy ? null : _submitEmail,
        ),
        const SizedBox(height: 10),
        signUp
            ? _SwitchLine(
                question: 'Already have an account?',
                action: 'Sign in',
                onTap: busy ? null : () => _go(_Stage.signIn),
              )
            : _SwitchLine(
                question: 'Don’t have an account?',
                action: 'Sign up',
                onTap: busy ? null : () => _go(_Stage.signUp),
              ),
      ],
    );
  }

  /// Referral code: creating an account only; redeemed after the account
  /// exists (carried through to the complete-profile step).
  Widget _referralPart(bool busy) {
    if (!_showReferral && _referral.text.isEmpty) {
      return Align(
        alignment: Alignment.centerLeft,
        child: TextButton.icon(
          onPressed: busy ? null : _openReferral,
          icon: const Icon(Icons.card_giftcard_outlined, size: 18),
          label: const Text('Have a referral code?'),
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: TextField(
        controller: _referral,
        focusNode: _referralFocus,
        enabled: !busy,
        textCapitalization: TextCapitalization.characters,
        textInputAction: TextInputAction.done,
        onSubmitted: (_) => busy ? null : _submitEmail(),
        inputFormatters: [
          FilteringTextInputFormatter.allow(RegExp(r'[A-Za-z0-9\-]')),
          _UpperCaseFormatter(),
        ],
        decoration: const InputDecoration(
          labelText: 'Referral code (optional)',
          hintText: 'SV-XXXXXX',
          prefixIcon: Icon(Icons.card_giftcard_outlined),
          helperText: 'Got a friend’s code? Add it for a bonus.',
        ),
      ),
    );
  }

  Widget _errorArea() {
    final error = _error;
    return AnimatedSize(
      duration: const Duration(milliseconds: 220),
      curve: Curves.easeOut,
      alignment: Alignment.topCenter,
      child: error == null
          ? const SizedBox(width: double.infinity)
          : Padding(
              padding: const EdgeInsets.only(top: 12, bottom: 4),
              child: AuthErrorNote(message: error),
            ),
    );
  }
}

/// The email form's title, with the way back to the other ways in.
class _FormHeader extends StatelessWidget {
  const _FormHeader({required this.title, required this.onBack});
  final String title;
  final VoidCallback? onBack;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Row(
      children: [
        IconButton(
          onPressed: onBack,
          tooltip: 'Other ways to sign in',
          visualDensity: VisualDensity.compact,
          icon: const Icon(Icons.arrow_back_rounded),
        ),
        const SizedBox(width: 2),
        Expanded(
          child: Text(
            title,
            style: theme.textTheme.titleLarge?.copyWith(
              fontWeight: FontWeight.w800,
            ),
          ),
        ),
      ],
    );
  }
}

/// "Don't have an account? Sign up", and the other way round.
class _SwitchLine extends StatelessWidget {
  const _SwitchLine({
    required this.question,
    required this.action,
    required this.onTap,
  });
  final String question;
  final String action;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Wrap(
      alignment: WrapAlignment.center,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        Text(
          question,
          style: theme.textTheme.bodyMedium?.copyWith(
            color: theme.colorScheme.onSurface.withValues(alpha: 0.7),
          ),
        ),
        TextButton(
          onPressed: onTap,
          style: TextButton.styleFrom(
            padding: const EdgeInsets.symmetric(horizontal: 8),
            textStyle: theme.textTheme.labelLarge?.copyWith(
              fontWeight: FontWeight.w800,
            ),
          ),
          child: Text(action),
        ),
      ],
    );
  }
}

/// What's inside, a word or two each: under the tagline on roomy screens
/// (the tagline already says the money is virtual).
class _Highlights extends StatelessWidget {
  const _Highlights();

  @override
  Widget build(BuildContext context) {
    return const Wrap(
      alignment: WrapAlignment.center,
      spacing: 8,
      runSpacing: 8,
      children: [
        _Chip(icon: Icons.show_chart_rounded, label: 'Live prices'),
        _Chip(icon: Icons.emoji_events_outlined, label: 'Leaderboards'),
        _Chip(icon: Icons.school_outlined, label: 'Lessons'),
      ],
    );
  }
}

class _Chip extends StatelessWidget {
  const _Chip({required this.icon, required this.label});
  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final dark = theme.brightness == Brightness.dark;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest.withValues(
          alpha: dark ? 0.45 : 0.75,
        ),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: scheme.primary.withValues(alpha: 0.18)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 14, color: scheme.primary),
          const SizedBox(width: 6),
          Text(
            label,
            style: theme.textTheme.labelMedium?.copyWith(
              fontWeight: FontWeight.w600,
              color: scheme.onSurface.withValues(alpha: 0.8),
            ),
          ),
        ],
      ),
    );
  }
}

/// The agreement and the optional analytics box on a soft panel. The
/// agreement's own message shows right under it, above the optional box.
class _ConsentPanel extends StatelessWidget {
  const _ConsentPanel({
    required this.agreement,
    required this.optional,
    this.error,
  });
  final Widget agreement;
  final Widget optional;
  final String? error;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final dark = theme.brightness == Brightness.dark;
    return Container(
      padding: const EdgeInsets.fromLTRB(4, 6, 6, 6),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest.withValues(
          alpha: dark ? 0.28 : 0.5,
        ),
        borderRadius: BorderRadius.circular(16),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          agreement,
          AnimatedSize(
            duration: const Duration(milliseconds: 200),
            alignment: Alignment.topCenter,
            child: error == null
                ? const SizedBox(width: double.infinity)
                : Padding(
                    padding: const EdgeInsets.fromLTRB(8, 4, 2, 4),
                    child: AuthErrorNote(message: error!),
                  ),
          ),
          optional,
        ],
      ),
    );
  }
}

/// Under the card: what kind of app this is, and the papers.
class _Footer extends StatelessWidget {
  const _Footer();

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurface.withValues(alpha: 0.55);
    final link = TextButton.styleFrom(
      foregroundColor: muted,
      visualDensity: VisualDensity.compact,
      padding: const EdgeInsets.symmetric(horizontal: 6),
      textStyle: theme.textTheme.labelMedium?.copyWith(
        fontWeight: FontWeight.w600,
      ),
    );
    return Padding(
      padding: const EdgeInsets.only(top: 16),
      child: Column(
        children: [
          // The icon rides in the text, so it stays by the first word when
          // the line wraps.
          Text.rich(
            TextSpan(
              children: [
                WidgetSpan(
                  alignment: PlaceholderAlignment.middle,
                  child: Padding(
                    padding: const EdgeInsets.only(right: 6),
                    child: Icon(
                      Icons.verified_user_outlined,
                      size: 14,
                      color: muted,
                    ),
                  ),
                ),
                const TextSpan(
                  text: 'Practice only: orders are never sent to an exchange.',
                ),
              ],
            ),
            textAlign: TextAlign.center,
            style: theme.textTheme.bodySmall?.copyWith(color: muted),
          ),
          const SizedBox(height: 4),
          Wrap(
            alignment: WrapAlignment.center,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              TextButton(
                style: link,
                onPressed: () => openWebPage(context, privacyNoticeUrl),
                child: const Text('Privacy notice'),
              ),
              Text('·', style: TextStyle(color: muted)),
              TextButton(
                style: link,
                onPressed: () => openWebPage(context, termsUrl),
                child: const Text('Terms of use'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class _UpperCaseFormatter extends TextInputFormatter {
  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) => newValue.copyWith(text: newValue.text.toUpperCase());
}
