import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../data/models/user.dart';
import '../../privacy/widgets/consent_box.dart';
import '../auth_controller.dart';
import '../auth_errors.dart';
import 'auth_ui.dart';

/// The new-account sheet: a Google or phone sign-in would create a new
/// account ([SignUpConsentNeeded]), so the person confirms they are 18 or
/// older and agrees to the notice (and chooses about analytics, once), and
/// the account is created. True when they're signed in. False when they
/// backed out: the held sign-in is dropped (signed out of Firebase and
/// Google). Opened by the screen on top only (see [listenForPhoneSignIn]),
/// and modal, so it is never up twice.
Future<bool> askToCreateAccount(BuildContext context, WidgetRef ref) async {
  final controller = ref.read(authControllerProvider.notifier);
  final created = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    // Closed by its buttons, a tap outside or Back, and never while the
    // account is being made (the PopScope inside). A drag would close it
    // even then.
    enableDrag: false,
    builder: (_) => const NewAccountSheet(),
  );
  if (created == true) return true;
  await controller.cancelSignUp();
  return false;
}

/// For the screens pushed above the sign-in screen (phone number, SMS
/// code), from their build. Once signed in, they close (the app shows what
/// comes next underneath them), and a new number held for the agreement
/// gets the new-account sheet: Android can finish a phone sign-in by itself
/// when it reads the SMS, with no call waiting to catch
/// [SignUpConsentNeeded]. Only the screen on top acts.
void listenForPhoneSignIn(BuildContext context, WidgetRef ref) {
  bool onTop() => context.mounted && (ModalRoute.isCurrentOf(context) ?? false);
  ref.listen<String?>(pendingSignUpProvider, (previous, next) async {
    if (previous != null || next == null || !onTop()) return;
    if (await askToCreateAccount(context, ref) && context.mounted) {
      closeSignInScreens(context);
    }
  });
  ref.listen<AsyncValue<AppUser?>>(authControllerProvider, (previous, next) {
    if (previous?.value == null && next.value != null && onTop()) {
      closeSignInScreens(context);
    }
  });
}

/// Back to the app's first screen, which shows what comes after signing in.
void closeSignInScreens(BuildContext context) =>
    Navigator.of(context).popUntil((route) => route.isFirst);

/// "Create your account": the agreement, the optional analytics choice and
/// the button. Pops true once the account exists.
class NewAccountSheet extends ConsumerStatefulWidget {
  const NewAccountSheet({super.key});

  @override
  ConsumerState<NewAccountSheet> createState() => _NewAccountSheetState();
}

class _NewAccountSheetState extends ConsumerState<NewAccountSheet> {
  bool _agree = false;
  bool _analytics = false;
  bool _nudge = false;
  bool _busy = false;
  String? _error;

  static const _tickFirst =
      'Tick the box to confirm you are 18 or older and agree to the privacy '
      'notice.';

  Future<void> _create() async {
    if (!_agree) {
      HapticFeedback.mediumImpact();
      setState(() {
        _nudge = true;
        _error = _tickFirst;
      });
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(authControllerProvider.notifier)
          .finishSignUp(analytics: _analytics);
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (!mounted) return;
      setState(() {
        _error = friendlyAuthError(e);
        // The notice changed meanwhile: they read it and tick again.
        if (isConsentRefusal(e)) {
          _agree = false;
          _nudge = true;
        }
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final muted = scheme.onSurface.withValues(alpha: 0.7);
    // Not closed while the account is being made: it would be made anyway.
    return PopScope(
      canPop: !_busy,
      child: Padding(
        // Clear of the keyboard, or else of the system navigation bar (the
        // app draws edge to edge).
        padding: EdgeInsets.only(
          bottom:
              MediaQuery.viewInsetsOf(context).bottom +
              MediaQuery.paddingOf(context).bottom,
        ),
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 24, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  const AuthLogo(size: 44),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Create your account',
                          style: theme.textTheme.titleLarge?.copyWith(
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          'You’re new to StockVirtue. One step and you’re in.',
                          style: theme.textTheme.bodyMedium?.copyWith(
                            color: muted,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 16),
              Container(
                padding: const EdgeInsets.fromLTRB(4, 6, 6, 6),
                decoration: BoxDecoration(
                  color: scheme.surfaceContainerHighest.withValues(
                    alpha: theme.brightness == Brightness.dark ? 0.28 : 0.5,
                  ),
                  borderRadius: BorderRadius.circular(16),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    ConsentBox(
                      value: _agree,
                      onChanged: (v) => setState(() {
                        _agree = v;
                        if (v) {
                          _nudge = false;
                          _error = null;
                        }
                      }),
                      enabled: !_busy,
                      highlight: _nudge,
                    ),
                    AnalyticsConsentBox(
                      value: _analytics,
                      onChanged: (v) => setState(() => _analytics = v),
                      enabled: !_busy,
                    ),
                  ],
                ),
              ),
              AnimatedSize(
                duration: const Duration(milliseconds: 200),
                alignment: Alignment.topCenter,
                child: _error == null
                    ? const SizedBox(width: double.infinity)
                    : Padding(
                        padding: const EdgeInsets.only(top: 10),
                        child: AuthErrorNote(message: _error!),
                      ),
              ),
              const SizedBox(height: 16),
              AuthPrimaryButton(
                label: 'Create account',
                loading: _busy,
                onPressed: _busy ? null : _create,
              ),
              const SizedBox(height: 4),
              TextButton(
                onPressed: _busy
                    ? null
                    : () => Navigator.of(context).pop(false),
                child: const Text('Cancel'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
