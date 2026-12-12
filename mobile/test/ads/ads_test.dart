import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/features/ads/ad_places.dart';
import 'package:stockvirtue/features/ads/ads_config.dart';
import 'package:stockvirtue/features/ads/ads_providers.dart';
import 'package:stockvirtue/features/ads/ads_sdk.dart';
import 'package:stockvirtue/features/ads/rewarded_ads.dart';
import 'package:stockvirtue/features/ads/widgets/ad_slot.dart';
import 'package:stockvirtue/features/ads/widgets/bottom_ad_banner.dart';

/// What GET /api/app/ads sends (backend appView), with real-looking units.
Map<String, dynamic> serverView({bool enabled = true, bool testMode = false}) =>
    {
      'enabled': enabled,
      'testMode': testMode,
      'personalised': false,
      'maxRating': 'T',
      'units': {
        'android': {
          'banner': 'ca-app-pub-1111111111111111/1111111111',
          'native': 'ca-app-pub-1111111111111111/2222222222',
          'rewarded': '',
        },
        'ios': {'banner': '', 'native': '', 'rewarded': ''},
      },
      'places': {
        'home_news': 'banner',
        'orders_list': 'native',
        'news': 'banner',
        'rooms': 'off',
      },
      'newsAfter': 5,
      'ordersAfter': 2,
      'rewards': {
        'lessonBonus': 10000,
        'needsAd': true,
        'verify': 'ssv',
        'noAdFallback': false,
        'retryWithAd': true,
      },
    };

void main() {
  group('AdsConfig', () {
    test('reads the server view', () {
      final c = AdsConfig.fromJson(serverView());
      expect(c.enabled, isTrue);
      expect(c.testMode, isFalse);
      expect(c.maxRating, 'T');
      expect(c.android.banner, 'ca-app-pub-1111111111111111/1111111111');
      expect(c.android.rewarded, '');
      expect(c.newsAfter, 5);
      expect(c.ordersAfter, 2);
      expect(c.formatFor(AdPlaces.homeNews), AdFormat.banner);
      expect(c.formatFor(AdPlaces.ordersList), AdFormat.native);
      expect(c.formatFor(AdPlaces.rooms), AdFormat.off);
      // A place the server didn't mention shows nothing.
      expect(c.formatFor(AdPlaces.profile), AdFormat.off);
      expect(c.rewards.lessonBonus, 10000);
      expect(c.rewards.needsAd, isTrue);
      expect(c.rewards.verify, 'ssv');
      expect(c.rewards.noAdFallback, isFalse);
      expect(c.rewards.retryWithAd, isTrue);
    });

    test('ads off means no place shows one', () {
      final c = AdsConfig.fromJson(serverView(enabled: false));
      expect(c.formatFor(AdPlaces.homeNews), AdFormat.off);
      expect(c.formatFor(AdPlaces.news), AdFormat.off);
    });

    test('anything malformed reads as no ad', () {
      final c = AdsConfig.fromJson({
        'enabled': 'yes',
        'testMode': 0,
        'maxRating': 'X',
        'units': 'nope',
        'places': {'home_news': 'popup', 'news': 3},
        'newsAfter': -2,
        'ordersAfter': 9999,
        'rewards': {'lessonBonus': 'lots', 'verify': 'magic'},
      });
      expect(c.enabled, isFalse);
      // Only an explicit false turns test mode off.
      expect(c.testMode, isTrue);
      expect(c.maxRating, 'PG');
      expect(c.android.banner, '');
      expect(c.places['home_news'], AdFormat.off);
      expect(c.places['news'], AdFormat.off);
      expect(c.newsAfter, 3);
      expect(c.ordersAfter, 4);
      expect(c.rewards.lessonBonus, 0);
      expect(c.rewards.verify, 'app');
      expect(AdsConfig.fromJson(const {}).enabled, isFalse);
    });
  });

  group('ad units', () {
    tearDown(() => debugDefaultTargetPlatformOverride = null);

    test('debug builds always get Google demo units', () {
      final c = AdsConfig.fromJson(serverView());
      debugDefaultTargetPlatformOverride = TargetPlatform.android;
      // Tests run as a debug build: never the real unit.
      expect(kDebugMode, isTrue);
      expect(
        adUnitFor(c, AdUnitKind.banner),
        'ca-app-pub-3940256099942544/9214589741',
      );
      expect(
        adUnitFor(c, AdUnitKind.rewarded),
        'ca-app-pub-3940256099942544/5224354917',
      );
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      expect(
        adUnitFor(c, AdUnitKind.native),
        'ca-app-pub-3940256099942544/3986624511',
      );
    });

    test('no ads on desktop', () {
      debugDefaultTargetPlatformOverride = TargetPlatform.windows;
      expect(
        adUnitFor(AdsConfig.fromJson(serverView()), AdUnitKind.banner),
        isNull,
      );
      expect(adsSupported, isFalse);
    });
  });

  group('AdsState', () {
    test('nothing shows until the SDK is ready', () {
      final config = AdsConfig.fromJson(serverView());
      final waiting = AdsState(config: config);
      expect(waiting.formatFor(AdPlaces.homeNews), AdFormat.off);
      expect(waiting.unitFor(AdUnitKind.banner), isNull);
      final ready = AdsState(config: config, ready: true);
      expect(ready.formatFor(AdPlaces.homeNews), AdFormat.banner);
    });

    test('personalised only when the admin offers it and the person '
        'allows it', () {
      final config = AdsConfig.fromJson(serverView());
      expect(AdsState(config: config).request().nonPersonalizedAds, isTrue);
      expect(
        AdsState(config: config, personAllows: true).personalised,
        isFalse,
      );
      final personal = AdsConfig.fromJson({
        ...serverView(),
        'personalised': true,
      });
      // The person's choice not read yet: non-personalised.
      expect(AdsState(config: personal).request().nonPersonalizedAds, isTrue);
      final allowed = AdsState(config: personal, personAllows: true);
      expect(allowed.personalised, isTrue);
      expect(allowed.request().nonPersonalizedAds, isFalse);
      expect(allowed.copyWith(personAllows: false).personalised, isFalse);
    });

    test('a rewarded ad is unavailable while ads are not ready', () async {
      final outcome = await showRewardedAd(
        AdsState(config: AdsConfig.fromJson(serverView())),
        ticket: 'ab' * 16,
      );
      expect(outcome, RewardedOutcome.unavailable);
    });
  });

  group('widgets with ads off', () {
    testWidgets('an AdSlot takes no space', (tester) async {
      await tester.pumpWidget(
        ProviderScope(
          child: MaterialApp(
            theme: buildDarkTheme(),
            home: const Scaffold(
              body: Column(
                children: [
                  Text('above'),
                  AdSlot(place: AdPlaces.homeNews),
                  Text('below'),
                ],
              ),
            ),
          ),
        ),
      );
      expect(tester.getSize(find.byType(AdSlot)).height, 0);
      expect(find.text('Advertisement'), findsNothing);
    });

    testWidgets('a BottomAdBanner leaves the screen as it was, and keeps '
        'its state when ads turn on', (tester) async {
      final container = ProviderContainer();
      addTearDown(container.dispose);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: container,
          child: MaterialApp(
            theme: buildDarkTheme(),
            home: const MediaQuery(
              data: MediaQueryData(
                size: Size(400, 800),
                padding: EdgeInsets.only(bottom: 24),
              ),
              child: BottomAdBanner(
                place: AdPlaces.news,
                child: Scaffold(body: _Counter()),
              ),
            ),
          ),
        ),
      );
      expect(find.byType(Scaffold), findsOneWidget);
      // The screen keeps the system bar's inset while there's no banner.
      expect(
        MediaQuery.paddingOf(tester.element(find.byType(_Counter))).bottom,
        24,
      );
      await tester.tap(find.byType(_Counter));
      await tester.pump();
      expect(find.text('taps: 1'), findsOneWidget);

      // Ads come on (the SDK isn't there in tests, so no banner loads): the
      // screen's state survives.
      container.read(adsProvider.notifier).state = AdsState(
        config: AdsConfig.fromJson(serverView()),
        ready: true,
      );
      await tester.pump();
      await tester.pump();
      expect(find.text('taps: 1'), findsOneWidget);
    });
  });
}

class _Counter extends StatefulWidget {
  const _Counter();

  @override
  State<_Counter> createState() => _CounterState();
}

class _CounterState extends State<_Counter> {
  int _taps = 0;

  @override
  Widget build(BuildContext context) => GestureDetector(
    onTap: () => setState(() => _taps++),
    child: Text('taps: $_taps'),
  );
}
