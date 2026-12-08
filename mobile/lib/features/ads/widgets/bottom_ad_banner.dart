import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';
import 'package:material_ui/material_ui.dart';

import '../ads_config.dart';
import '../ads_providers.dart';
import '../ads_sdk.dart';

/// A banner anchored under a screen ([child], its Scaffold) when the admin
/// puts one on [place]. Until a banner has loaded, with ads off, and while
/// the keyboard is up (no ad beside the keys), the screen is laid out
/// exactly as without it. With a banner, the screen ends above it and the
/// banner takes the system bar's inset below.
class BottomAdBanner extends ConsumerWidget {
  const BottomAdBanner({super.key, required this.place, required this.child});

  final String place;
  final Widget child;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final on = ref.watch(
      adsProvider.select((s) => s.formatFor(place) == AdFormat.banner),
    );
    return _BannerFrame(on: on, child: child);
  }
}

class _BannerFrame extends ConsumerStatefulWidget {
  const _BannerFrame({required this.on, required this.child});
  final bool on;
  final Widget child;

  @override
  ConsumerState<_BannerFrame> createState() => _BannerFrameState();
}

class _BannerFrameState extends ConsumerState<_BannerFrame> {
  BannerAd? _ad;
  AdSize? _size;

  /// A load has started (and, if it failed, isn't retried until the banner
  /// is dropped and wanted again).
  bool _loading = false;

  @override
  void didUpdateWidget(covariant _BannerFrame old) {
    super.didUpdateWidget(old);
    if (old.on && !widget.on) _drop();
  }

  /// Takes the banner away; the ad is disposed once this frame has removed
  /// its view.
  void _drop() {
    final old = _ad;
    _ad = null;
    _size = null;
    _loading = false;
    if (old != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => disposeAd(old));
    }
  }

  Future<void> _load(int width) async {
    final ads = ref.read(adsProvider);
    final unit = ads.unitFor(AdUnitKind.banner);
    AdSize? size;
    try {
      size = await AdSize.getLargeAnchoredAdaptiveBannerAdSize(width);
    } catch (_) {
      size = null;
    }
    if (!mounted || !widget.on || !_loading || unit == null) return;
    if (MediaQuery.viewInsetsOf(context).bottom > 0) {
      // The keyboard came up meanwhile: load once it's down.
      _loading = false;
      return;
    }
    late final BannerAd banner;
    banner = BannerAd(
      adUnitId: unit,
      size: size ?? AdSize.banner,
      request: ads.request(),
      listener: BannerAdListener(
        onAdLoaded: (_) async {
          final shown = await banner.getPlatformAdSize();
          if (!mounted || !identical(_ad, banner)) return;
          setState(() => _size = shown ?? size ?? AdSize.banner);
        },
        onAdFailedToLoad: (ad, _) {
          disposeAd(ad);
          if (mounted && identical(_ad, banner)) setState(() => _ad = null);
        },
      ),
    );
    _ad = banner;
    loadAd(banner.load(), () {
      disposeAd(banner);
      if (mounted && identical(_ad, banner)) setState(() => _ad = null);
    });
  }

  @override
  void dispose() {
    disposeAd(_ad);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final mq = MediaQuery.of(context);
    final keyboardUp = mq.viewInsets.bottom > 0;
    if (keyboardUp && _ad != null) _drop();
    if (widget.on && !keyboardUp && !_loading && _ad == null) {
      final width = mq.size.width - mq.padding.left - mq.padding.right;
      if (width >= 50) {
        _loading = true;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted) unawaited(_load(width.truncate()));
        });
      }
    }
    final ad = _ad;
    final size = _size;
    final showing = widget.on && !keyboardUp && ad != null && size != null;
    final scheme = Theme.of(context).colorScheme;
    // The same tree with or without a banner, so the screen never loses its
    // state (scroll position, loaded data) when one appears.
    return Column(
      children: [
        Expanded(
          child: MediaQuery(
            data: showing ? mq.removePadding(removeBottom: true) : mq,
            child: widget.child,
          ),
        ),
        if (showing)
          Material(
            color: scheme.surface,
            child: SafeArea(
              top: false,
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Divider(
                    height: 1,
                    thickness: 1,
                    color: scheme.outlineVariant.withValues(alpha: 0.3),
                  ),
                  SizedBox(
                    width: size.width.toDouble(),
                    height: size.height.toDouble(),
                    child: AdWidget(ad: ad),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }
}
