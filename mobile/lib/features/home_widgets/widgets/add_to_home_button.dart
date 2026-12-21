import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:material_ui/material_ui.dart';

import '../home_widgets.dart';
import '../home_widgets_actions.dart';
import '../home_widgets_native.dart';

/// "Add to home screen" in an app bar: on a stock or index page, and on a
/// watchlist. Nothing anywhere but Android.
class AddToHomeScreenButton extends ConsumerWidget {
  const AddToHomeScreenButton({
    super.key,
    required this.kind,
    required this.place,
  });

  final HomeWidgetKind kind;

  /// Asks the phone to place the widget (see [HomeWidgetsController]).
  final Future<bool> Function(HomeWidgetsController widgets) place;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!HomeWidgetsNative.supported) return const SizedBox.shrink();
    return IconButton(
      icon: const Icon(Icons.add_to_home_screen_rounded),
      tooltip: 'Add to home screen',
      onPressed: () {
        final widgets = ref.read(homeWidgetsControllerProvider);
        placeHomeWidget(context, widgets, kind, () => place(widgets));
      },
    );
  }
}
