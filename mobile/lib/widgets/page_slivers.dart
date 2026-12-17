import 'package:flutter/foundation.dart' show precisionErrorTolerance;
import 'package:flutter/rendering.dart';
import 'package:material_ui/material_ui.dart';

// Pieces for a long page whose sections load on their own (the symbol
// screen), as slivers of one CustomScrollView.
//
// A ListView throws away a child that has scrolled off and builds it again
// from nothing on the way back. A section that loads its own content then
// comes back empty, and once its answer arrives it grows above what the
// reader is looking at: the page jumps (17 Dec 2026: up from the news, the
// index screen landed in the constituents). These keep a section once it's
// built, and keep the reader's place when a section above changes height.

/// One section of a page: a box with [padding] around it.
class SliverSection extends StatelessWidget {
  const SliverSection({
    super.key,
    this.padding = EdgeInsets.zero,
    required this.child,
  });

  final EdgeInsetsGeometry padding;
  final Widget child;

  @override
  Widget build(BuildContext context) => SteadySliver(
    sliver: SliverPadding(
      padding: padding,
      // Its own layer, as a ListView gives each child: a price moving here
      // doesn't repaint the rest of the page. And its own Material: cards
      // drawn with Ink are painted on the nearest one, and on the page's
      // they stayed where they first were when the section was pushed down
      // (grey boxes behind the constituents, "Recently viewed" without any).
      sliver: SliverToBoxAdapter(
        child: RepaintBoundary(
          child: Material(type: MaterialType.transparency, child: child),
        ),
      ),
    ),
  );
}

/// A ListView's child that isn't thrown away when it scrolls off: what it
/// loaded, and what was picked or opened in it, is there on the way back.
class KeptSection extends StatefulWidget {
  const KeptSection({super.key, required this.child});

  final Widget child;

  @override
  State<KeptSection> createState() => _KeptSectionState();
}

class _KeptSectionState extends State<KeptSection>
    with AutomaticKeepAliveClientMixin {
  @override
  bool get wantKeepAlive => true;

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return widget.child;
  }
}

/// Keeps the reader's place when [sliver], already scrolled past, gets
/// longer or shorter: an ad or an answer that came late.
///
/// Its length must be exact, not an estimate: a box, or a list whose rows
/// all have one height.
class SteadySliver extends SingleChildRenderObjectWidget {
  const SteadySliver({super.key, required Widget sliver})
    : super(child: sliver);

  @override
  RenderSteadySliver createRenderObject(BuildContext context) =>
      RenderSteadySliver();
}

class RenderSteadySliver extends RenderProxySliver {
  double? _length;

  @override
  void performLayout() {
    super.performLayout();
    final now = geometry!;
    if (now.scrollOffsetCorrection != null) return;
    final before = _length;
    _length = now.scrollExtent;
    // Only what lies wholly above the screen: a section in view may grow
    // under the reader's eyes.
    if (before == null ||
        constraints.scrollOffset <= 0 ||
        constraints.scrollOffset < before) {
      return;
    }
    final grown = now.scrollExtent - before;
    if (grown.abs() > precisionErrorTolerance) {
      geometry = SliverGeometry(scrollOffsetCorrection: grown);
    }
  }
}

/// Builds [sliver] when the reader first comes near it and keeps it from
/// then on: what it loads isn't asked for by someone who never gets that
/// far, nor asked for again on the way back.
class LazySliver extends StatefulWidget {
  const LazySliver({super.key, required this.sliver});

  final Widget sliver;

  @override
  State<LazySliver> createState() => _LazySliverState();
}

class _LazySliverState extends State<LazySliver> {
  bool _near = false;

  @override
  Widget build(BuildContext context) => SliverLayoutBuilder(
    builder: (context, constraints) {
      _near = _near || constraints.remainingCacheExtent > 0;
      return _near ? widget.sliver : const SliverToBoxAdapter();
    },
  );
}
