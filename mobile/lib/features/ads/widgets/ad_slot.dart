import 'dart:math' as math;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';
import 'package:material_ui/material_ui.dart';

import '../../../core/design/tokens.dart';
import '../ads_config.dart';
import '../ads_providers.dart';
import '../ads_sdk.dart';

/// Inline banners are adaptive: as wide as the list, as tall as Google
/// finds best for that width (fixed 320×50 banners filled poorly on
/// tablets and paid little, 14 Dec 2026), but no taller than this, about a
/// small native ad's card: an ad never takes over a list.
const _inlineBannerMaxHeight = 100;

/// A slot narrower than this shows no banner.
const _minBannerWidth = 320;

/// An ad inside a screen's scrolling content, in the format the admin picked
/// for [place]: a banner, a native ad, or nothing. It takes no space until an
/// ad has loaded, then grows smoothly (no sudden jump under a finger), and
/// is labelled "Advertisement" so it never passes for the app's content.
class AdSlot extends ConsumerWidget {
  const AdSlot({
    super.key,
    required this.place,
    this.padding = const EdgeInsets.symmetric(vertical: AppSpace.sm),
    this.largeNative = false,
  });

  final String place;

  /// Space around the ad once it shows.
  final EdgeInsetsGeometry padding;

  /// A native ad uses the medium template (with a picture) rather than the
  /// small one.
  final bool largeNative;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final format = ref.watch(adsProvider.select((s) => s.formatFor(place)));
    final Widget ad = switch (format) {
      AdFormat.banner => _InlineBanner(
        key: ValueKey('banner:$place'),
        padding: padding,
      ),
      AdFormat.native => _NativeAdCard(
        key: ValueKey('native:$place:$largeNative'),
        padding: padding,
        medium: largeNative,
      ),
      AdFormat.off => const SizedBox.shrink(),
    };
    // The notifier has the page paint its cards where they are now: pushed
    // down by an ad, their boxes stayed behind until the next scroll.
    return SizeChangedLayoutNotifier(
      child: AnimatedSize(
        duration: AppMotion.medium,
        curve: AppMotion.emphasized,
        alignment: Alignment.topCenter,
        child: ad,
      ),
    );
  }
}

/// The small "Advertisement" caption over an inline ad.
class _AdLabel extends StatelessWidget {
  const _AdLabel();

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(
      context,
    ).colorScheme.onSurface.withValues(alpha: 0.5);
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpace.xxs),
      child: Text(
        'Advertisement',
        style: TextStyle(
          fontSize: 10.5,
          fontWeight: FontWeight.w600,
          letterSpacing: 0.4,
          color: muted,
        ),
      ),
    );
  }
}

class _InlineBanner extends ConsumerStatefulWidget {
  const _InlineBanner({super.key, required this.padding});
  final EdgeInsetsGeometry padding;

  @override
  ConsumerState<_InlineBanner> createState() => _InlineBannerState();
}

class _InlineBannerState extends ConsumerState<_InlineBanner>
    with AutomaticKeepAliveClientMixin {
  BannerAd? _ad;
  bool _loaded = false;

  /// The loaded banner's size, as Google picked it.
  AdSize? _size;

  /// The width the banner was asked for: a new one is asked for when the
  /// list's width changes (the screen turned).
  int? _width;

  // Scrolled out of a list and back is the same ad, not a new request.
  @override
  bool get wantKeepAlive => true;

  void _load(int width) {
    final ads = ref.read(adsProvider);
    final unit = ads.unitFor(AdUnitKind.banner);
    if (unit == null) return;
    late final BannerAd banner;
    banner = BannerAd(
      adUnitId: unit,
      size: AdSize.getInlineAdaptiveBannerAdSize(width, _inlineBannerMaxHeight),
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

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = constraints.maxWidth.isFinite
            ? constraints.maxWidth.truncate()
            : 0;
        if (width >= _minBannerWidth && width != _width) {
          // The first banner, or one for the list's new width.
          final old = _ad;
          _ad = null;
          _loaded = false;
          _size = null;
          _width = width;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            disposeAd(old);
            if (mounted && _width == width) _load(width);
          });
        }
        final ad = _ad;
        if (ad == null || !_loaded) return const SizedBox.shrink();
        final size = _size;
        final h = size?.height ?? 0;
        return Padding(
          padding: widget.padding,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const _AdLabel(),
              ClipRect(
                child: SizedBox(
                  width: math.min(size?.width ?? width, width).toDouble(),
                  height: (h > 0 && h < _inlineBannerMaxHeight
                          ? h
                          : _inlineBannerMaxHeight)
                      .toDouble(),
                  child: AdWidget(ad: ad),
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

class _NativeAdCard extends ConsumerStatefulWidget {
  const _NativeAdCard({super.key, required this.padding, required this.medium});
  final EdgeInsetsGeometry padding;
  final bool medium;

  @override
  ConsumerState<_NativeAdCard> createState() => _NativeAdCardState();
}

class _NativeAdCardState extends ConsumerState<_NativeAdCard>
    with AutomaticKeepAliveClientMixin {
  NativeAd? _ad;
  bool _loaded = false;
  Brightness? _brightness;

  @override
  bool get wantKeepAlive => true;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    // The template's colours are set when it loads: a theme switch loads
    // one in the new colours.
    final theme = Theme.of(context);
    if (_brightness == theme.brightness) return;
    _brightness = theme.brightness;
    disposeAd(_ad);
    _ad = null;
    _loaded = false;
    _load(theme);
  }

  void _load(ThemeData theme) {
    final ads = ref.read(adsProvider);
    final unit = ads.unitFor(AdUnitKind.native);
    if (unit == null) return;
    final scheme = theme.colorScheme;
    // Opaque: the ad is drawn by the platform, which can't blend with the
    // app's translucent card colours.
    final card = Color.alphaBlend(
      scheme.surfaceContainerHighest.withValues(alpha: 0.4),
      theme.scaffoldBackgroundColor,
    );
    late final NativeAd native;
    native = NativeAd(
      adUnitId: unit,
      request: ads.request(),
      listener: NativeAdListener(
        onAdLoaded: (_) {
          if (mounted && identical(_ad, native)) {
            setState(() => _loaded = true);
          }
        },
        onAdFailedToLoad: (ad, _) {
          disposeAd(ad);
          if (mounted && identical(_ad, native)) {
            setState(() => _ad = null);
          }
        },
      ),
      nativeTemplateStyle: NativeTemplateStyle(
        templateType: widget.medium ? TemplateType.medium : TemplateType.small,
        mainBackgroundColor: card,
        cornerRadius: AppRadius.sm,
        callToActionTextStyle: NativeTemplateTextStyle(
          textColor: scheme.onPrimary,
          backgroundColor: scheme.primary,
          style: NativeTemplateFontStyle.bold,
          size: 14,
        ),
        primaryTextStyle: NativeTemplateTextStyle(
          textColor: scheme.onSurface,
          backgroundColor: card,
          style: NativeTemplateFontStyle.bold,
          size: 15,
        ),
        secondaryTextStyle: NativeTemplateTextStyle(
          textColor: scheme.onSurface.withValues(alpha: 0.75),
          backgroundColor: card,
          size: 13,
        ),
        tertiaryTextStyle: NativeTemplateTextStyle(
          textColor: scheme.onSurface.withValues(alpha: 0.6),
          backgroundColor: card,
          size: 12,
        ),
      ),
    );
    _ad = native;
    loadAd(native.load(), () {
      disposeAd(native);
      if (mounted && identical(_ad, native)) setState(() => _ad = null);
    });
  }

  @override
  void dispose() {
    disposeAd(_ad);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    final ad = _ad;
    if (ad == null || !_loaded) return const SizedBox.shrink();
    return Padding(
      padding: widget.padding,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          const _AdLabel(),
          Center(
            child: ConstrainedBox(
              // Google's templates are laid out for 320–400 wide.
              constraints: const BoxConstraints(maxWidth: 400),
              child: SizedBox(
                height: widget.medium ? 350 : 112,
                child: AdWidget(ad: ad),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
