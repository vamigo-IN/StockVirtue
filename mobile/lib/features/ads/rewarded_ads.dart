import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';

import 'ads_config.dart';
import 'ads_providers.dart';
import 'ads_sdk.dart';

/// How long the app waits for a rewarded ad before it gives up on it.
const _loadTimeout = Duration(seconds: 15);

/// While waiting for the preloader's ad, how often to look again.
const _pollGap = Duration(seconds: 1);

enum RewardedOutcome {
  /// Watched to the end: the reward is earned.
  rewarded,

  /// Closed before the reward.
  closedEarly,

  /// No ad could be loaded or shown (no fill, offline, ads off).
  unavailable,
}

/// A rewarded ad may be offered soon on this screen (to claim a bonus, or
/// to retry a quiz at once): have one ready by the time it's asked for.
/// Nothing is shown; see [RewardedAds].
void warmRewardedAd(AdsState ads) => unawaited(RewardedAds.instance.warm(ads));

/// Shows a rewarded ad, which the person chose to watch for a stated reward
/// (AdMob requires rewarded ads to be opt-in). [ticket] goes to AdMob's
/// server-side verification callback as its custom data, so the server can
/// match the ad to the claim; nothing else about the person is sent with it.
Future<RewardedOutcome> showRewardedAd(AdsState ads, {String? ticket}) =>
    RewardedAds.instance.show(ads, ticket: ticket);

/// Keeps a running preloader in step with the ad settings (a new rewarded
/// unit, ads switched off, the person's personalised-ads choice). Watched
/// once from the app, beside the ads lifecycle.
final rewardedPreloadProvider = Provider<void>((ref) {
  ref.listen<AdsState>(
    adsProvider,
    (_, next) => unawaited(RewardedAds.instance.refit(next)),
  );
});

/// Rewarded ads through Google's own preloader (Google Mobile Ads SDK):
/// it keeps one ad ready, loads the next as soon as one is shown, and swaps
/// a waiting ad for a fresh one before it expires (about an hour), so the
/// ad opens at once instead of after a load.
///
/// It starts only when a screen that can offer a rewarded ad opens
/// ([warmRewardedAd]), so nobody who never takes a quiz downloads video
/// ads, and it starts again whenever the ad unit, the content rating, the
/// person's personalised-ads choice or their Google consent changes: an ad
/// is only ever shown under the settings it was asked for. Where the
/// preloader isn't available, the ad is loaded when it's asked for.
class RewardedAds {
  RewardedAds._();
  static final instance = RewardedAds._();

  /// One ad waiting: nobody watches two back to back, and each is a video
  /// held in memory.
  static const _bufferSize = 1;

  /// The running preloader: its id and the settings it was started with.
  String? _id;
  String? _key;
  int _generation = 0;

  /// The preloader isn't there (or refused to start): ads load on demand.
  bool _unsupported = false;

  /// Starts and stops run one at a time.
  Future<bool> _queue = Future.value(false);

  final _preloaded = StreamController<void>.broadcast();

  /// What an ad must have been asked for with to be shown now; null when
  /// no rewarded ad may show.
  String? _keyFor(AdsState ads) {
    final unit = ads.unitFor(AdUnitKind.rewarded);
    if (unit == null) return null;
    return [
      unit,
      ads.personalised,
      ads.config.maxRating,
      AdsSdk.instance.consentVersion,
    ].join('|');
  }

  /// Starts the preloader (or brings it up to date with [ads]).
  Future<bool> warm(AdsState ads) => _fit(ads, start: true);

  /// Brings a running preloader up to date with [ads], or stops it when no
  /// rewarded ad may show; starts none.
  Future<bool> refit(AdsState ads) => _fit(ads, start: false);

  Future<bool> _fit(AdsState ads, {required bool start}) {
    final run = _queue.then((_) => _apply(ads, start: start));
    _queue = run.catchError((Object _) => false);
    return _queue;
  }

  /// True when a preloader runs for [ads] once this is done.
  Future<bool> _apply(AdsState ads, {required bool start}) async {
    if (_unsupported || !adsSupported) return false;
    final key = _keyFor(ads);
    if (key != null && key == _key) return true;
    final old = _id;
    if (old == null && !start) return false;
    try {
      if (old != null) {
        _id = null;
        _key = null;
        await RewardedAdPreloader.destroy(old);
      }
      final unit = ads.unitFor(AdUnitKind.rewarded);
      if (key == null || unit == null) return false;
      final id = 'sv-rewarded-${++_generation}';
      await RewardedAdPreloader.start(
        preloadId: id,
        preloadConfiguration: PreloadConfiguration(
          adUnitId: unit,
          request: ads.request(),
          bufferSize: _bufferSize,
        ),
        callback: PreloadCallback(
          onAdPreloaded: (_, _) => _preloaded.add(null),
          onAdFailedToPreload: (_, e) =>
              debugPrint('Rewarded ad not preloaded: ${e.message}'),
        ),
      );
      _id = id;
      _key = key;
      return true;
    } catch (e) {
      debugPrint('Rewarded ads load on demand: $e');
      _unsupported = true;
      _id = null;
      _key = null;
      return false;
    }
  }

  Future<RewardedOutcome> show(AdsState ads, {String? ticket}) async {
    final unit = ads.unitFor(AdUnitKind.rewarded);
    if (unit == null) return RewardedOutcome.unavailable;
    final ad = await warm(ads) ? await _take() : await _load(unit, ads);
    if (ad == null) return RewardedOutcome.unavailable;
    return _present(ad, ticket);
  }

  /// The waiting ad, or the next one the preloader brings in time. Taking
  /// it makes the preloader load the one after.
  Future<RewardedAd?> _take() async {
    final deadline = DateTime.now().add(_loadTimeout);
    while (true) {
      final id = _id;
      if (id == null) return null;
      try {
        final ad = await RewardedAdPreloader.pollAd(id);
        if (ad != null) return ad;
      } catch (e) {
        debugPrint('Rewarded ad not taken: $e');
        return null;
      }
      final left = deadline.difference(DateTime.now());
      if (left <= Duration.zero) return null;
      await _nextAd(left < _pollGap ? left : _pollGap);
    }
  }

  /// Completes when the preloader brings an ad, or after [max].
  Future<void> _nextAd(Duration max) {
    final done = Completer<void>();
    final sub = _preloaded.stream.listen((_) {
      if (!done.isCompleted) done.complete();
    });
    final timer = Timer(max, () {
      if (!done.isCompleted) done.complete();
    });
    return done.future.whenComplete(() {
      timer.cancel();
      unawaited(sub.cancel());
    });
  }

  Future<RewardedOutcome> _present(RewardedAd ad, String? ticket) async {
    final done = Completer<RewardedOutcome>();
    var earned = false;
    ad.fullScreenContentCallback = FullScreenContentCallback(
      onAdDismissedFullScreenContent: (ad) {
        disposeAd(ad);
        if (!done.isCompleted) {
          done.complete(
            earned ? RewardedOutcome.rewarded : RewardedOutcome.closedEarly,
          );
        }
      },
      onAdFailedToShowFullScreenContent: (ad, _) {
        disposeAd(ad);
        if (!done.isCompleted) done.complete(RewardedOutcome.unavailable);
      },
    );
    try {
      if (ticket != null) {
        await ad.setServerSideOptions(
          ServerSideVerificationOptions(customData: ticket),
        );
      }
      await ad.show(onUserEarnedReward: (_, _) => earned = true);
    } catch (e) {
      debugPrint('Rewarded ad not shown: $e');
      disposeAd(ad);
      return RewardedOutcome.unavailable;
    }
    return done.future;
  }

  /// Loads one ad now: where the preloader isn't available.
  Future<RewardedAd?> _load(String unit, AdsState ads) {
    final loaded = Completer<RewardedAd?>();
    final timer = Timer(_loadTimeout, () {
      if (!loaded.isCompleted) loaded.complete(null);
    });
    void fail(Object e) {
      timer.cancel();
      debugPrint('Rewarded ad not loaded: $e');
      if (!loaded.isCompleted) loaded.complete(null);
    }

    try {
      unawaited(
        RewardedAd.load(
          adUnitId: unit,
          request: ads.request(),
          rewardedAdLoadCallback: RewardedAdLoadCallback(
            onAdLoaded: (ad) {
              timer.cancel();
              // Too late: the person was already told there's no ad.
              if (loaded.isCompleted) {
                disposeAd(ad);
              } else {
                loaded.complete(ad);
              }
            },
            onAdFailedToLoad: (e) => fail(e.message),
          ),
        ).catchError(fail),
      );
    } catch (e) {
      fail(e);
    }
    return loaded.future;
  }
}
