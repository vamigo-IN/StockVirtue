import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/error_mapper.dart';
import '../challenge_repository.dart';

/// The switch for the challenge's notifications, in the Quiz tab and in
/// Settings. Saved on the account (the server sends them), so it holds on
/// every phone the person is signed in on.
class ChallengeNotifyTile extends ConsumerWidget {
  const ChallengeNotifyTile({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = ref.watch(challengeProvider).value;
    Future<void> save(bool on) async {
      try {
        await ref.read(challengeProvider.notifier).setNotify(on);
      } catch (e) {
        if (context.mounted) {
          ScaffoldMessenger.of(context)
            ..hideCurrentSnackBar()
            ..showSnackBar(SnackBar(content: Text(friendlyError(e))));
        }
      }
    }

    return SwitchListTile.adaptive(
      key: const Key('challenge-notify'),
      value: c?.notify ?? false,
      onChanged: c == null ? null : save,
      title: const Text(
        'Reminder and result',
        style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13.5),
      ),
      subtitle: Text(
        'A last call at 8:45\u00a0am if you haven’t answered, and your '
        'result at 9:15\u00a0am, when the market opens.',
        style: TextStyle(
          fontSize: 11.5,
          color: Theme.of(context).colorScheme.onSurface.withValues(alpha: 0.6),
        ),
      ),
      contentPadding: const EdgeInsets.symmetric(horizontal: 14),
      dense: true,
    );
  }
}
