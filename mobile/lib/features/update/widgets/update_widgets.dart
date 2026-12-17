import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../../../widgets/ui/market_widgets.dart';
import '../../announcements/announcements_repository.dart';
import '../app_update.dart';

Future<void> _update(BuildContext context, WidgetRef ref) async {
  final messenger = ScaffoldMessenger.of(context);
  if (await ref.read(appUpdateProvider.notifier).start()) return;
  messenger.showSnackBar(
    const SnackBar(content: Text("Couldn't open the Play Store.")),
  );
}

/// The Update button, the same wherever it shows.
class _UpdateButton extends ConsumerWidget {
  const _UpdateButton();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return FilledButton(
      onPressed: () => unawaited(_update(context, ref)),
      style: FilledButton.styleFrom(
        minimumSize: const Size(0, 40),
        padding: const EdgeInsets.symmetric(horizontal: 16),
      ),
      child: const Text('Update'),
    );
  }
}

class _UpdateIcon extends StatelessWidget {
  const _UpdateIcon(this.icon);
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final color = Theme.of(context).colorScheme.primary;
    return Container(
      width: 36,
      height: 36,
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.15),
        borderRadius: BorderRadius.circular(AppRadius.sm),
      ),
      child: Icon(icon, color: color, size: 20),
    );
  }
}

/// On Home, while Google Play has a newer version: the Update button.
/// Closed, it comes back after [kUpdateCardRest] (Profile always has it).
class UpdateCard extends ConsumerWidget {
  const UpdateCard({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final newer = ref.watch(appUpdateProvider);
    final closed = ref.watch(dismissedBannersProvider).value;
    final show =
        newer != null &&
        closed != null &&
        !updateCardResting(closed, newer.build, DateTime.now());
    return AnimatedSize(
      duration: AppMotion.medium,
      curve: Curves.easeOutCubic,
      alignment: Alignment.topCenter,
      child: show
          ? _Card(
              onClose: () => unawaited(
                ref
                    .read(dismissedBannersProvider.notifier)
                    .dismiss(updateCardKey(newer.build, DateTime.now())),
              ),
            )
          : const SizedBox(width: double.infinity),
    );
  }
}

class _Card extends StatelessWidget {
  const _Card({required this.onClose});
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        AppSpace.md,
        AppSpace.md,
        AppSpace.md,
        0,
      ),
      child: AppCard(
        radius: AppRadius.md,
        padding: const EdgeInsets.fromLTRB(14, 8, 0, 8),
        borderColor: scheme.primary.withValues(alpha: 0.35),
        child: Row(
          children: [
            const _UpdateIcon(Icons.system_update_rounded),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    'Update available',
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    'Get the newest StockVirtue',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: scheme.onSurface.withValues(alpha: 0.7),
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            const _UpdateButton(),
            IconButton(
              onPressed: onClose,
              icon: const Icon(Icons.close_rounded, size: 18),
              tooltip: 'Close',
              color: scheme.onSurface.withValues(alpha: 0.6),
            ),
          ],
        ),
      ),
    );
  }
}

/// On Profile: this phone's version, with the Update button while Google
/// Play has a newer one.
class AppVersionTile extends ConsumerWidget {
  const AppVersionTile({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final version = ref.watch(installedVersionProvider).value;
    final newer = ref.watch(appUpdateProvider) != null;
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest.withValues(alpha: 0.4),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: scheme.outlineVariant.withValues(alpha: 0.3)),
      ),
      child: Row(
        children: [
          _UpdateIcon(
            newer ? Icons.system_update_rounded : Icons.info_outline_rounded,
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'App version',
                  style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14),
                ),
                const SizedBox(height: 2),
                Text(
                  switch ((version, newer)) {
                    (final v?, true) => '$v. A newer one is on Google Play.',
                    (final v?, false) => v,
                    (null, true) => 'A newer one is on Google Play.',
                    (null, false) => '—',
                  },
                  style: const TextStyle(fontSize: 11.5),
                ),
              ],
            ),
          ),
          if (newer) ...[const SizedBox(width: 8), const _UpdateButton()],
        ],
      ),
    );
  }
}
