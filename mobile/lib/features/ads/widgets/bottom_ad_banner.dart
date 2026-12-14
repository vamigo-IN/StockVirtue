import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';
import 'package:material_ui/material_ui.dart';

import '../ads_config.dart';
import '../ads_providers.dart';
import '../ads_sdk.dart';

/// The tallest the anchored banner may be, in dp.
const kAnchoredBannerMaxHeight = 60;

/// Narrower than this (a split screen), no banner is asked for.
const _minWidth = 320;

/// A banner anchored under a screen ([child], its Scaffold) when the admin
/// puts one on [place]: an adaptive banner across the full width, which
/// Google sizes for each phone and tablet (fixed 320×50 banners filled
/// poorly on tablets and paid little), but never taller than
/// [kAnchoredBannerMaxHeight] (the owner's 50–60 dp, 14 Dec 2026; Google's
/// large anchored size runs to 150 dp). Until a banner has loaded, with ads
/// off, and while the keyboard is up (no ad beside the keys), the screen is
/// laid out exactly as without it. With a banner, the screen ends above it
/// and the banner takes the system bar's inset below.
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
  bool _loaded = false;

  /// The width the banner was asked for; a new one is asked for when the
  /// screen's width changes (turned, resized).
  int? _width;

  /// The loaded banner's size, as Google picked it.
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
    _loaded = false;
    _loading = false;
    _size = null;
    if (old != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => disposeAd(old));
    }
  }

  void _load() {
    final ads = ref.read(adsProvider);
    final unit = ads.unitFor(AdUnitKind.banner);
    final width = _width;
    if (!mounted || !widget.on || !_loading || unit == null || width == null) {
      return;
    }
    if (MediaQuery.viewInsetsOf(context).bottom > 0) {
      // The keyboard came up meanwhile: load once it's down.
      _loading = false;
      return;
    }
    late final BannerAd banner;
    banner = BannerAd(
      adUnitId: unit,
      size: AdSize.getInlineAdaptiveBannerAdSize(
        width,
        kAnchoredBannerMaxHeight,
      ),
      request: ads.request(),
      listener: BannerAdListener(
        onAdLoaded: (_) async {
          // Google picks the height (up to the cap) for each ad it shows.
          AdSize? size;
          try {
            size = await banner.getPlatformAdSize();
          } catch (e) {
            debugPrint('Banner size not read: $e');
          }
          if (mounted && identical(_ad, banner)) {
            setState(() {
              _loaded = true;
              _size = size;
            });
          }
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

  /// The banner's height: Google's pick, or the cap until it's known.
  static int _heightOf(AdSize? size) {
    final h = size?.height ?? 0;
    return h > 0 && h < kAnchoredBannerMaxHeight ? h : kAnchoredBannerMaxHeight;
  }

  @override
  Widget build(BuildContext context) {
    final mq = MediaQuery.of(context);
    final keyboardUp = mq.viewInsets.bottom > 0;
    final width = (mq.size.width - mq.padding.left - mq.padding.right)
        .truncate();
    // A banner sized for another width (the screen turned) makes way for one
    // sized for this one.
    if (_ad != null && (keyboardUp || width != _width)) _drop();
    if (widget.on && !keyboardUp && !_loading && _ad == null) {
      // A screen narrower than a phone's shows none.
      if (width >= _minWidth) {
        _loading = true;
        _width = width;
        WidgetsBinding.instance.addPostFrameCallback((_) => _load());
      }
    }
    final ad = _ad;
    final showing = widget.on && !keyboardUp && ad != null && _loaded;
    final size = _size;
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
                    width: (size?.width ?? width).toDouble(),
                    height: _heightOf(size).toDouble(),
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
