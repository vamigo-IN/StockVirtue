import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';

import 'ads_config.dart';
import 'ads_providers.dart';
import 'ads_sdk.dart';

/// How long a rewarded ad may take to load before the app gives up on it.
const _loadTimeout = Duration(seconds: 15);

enum RewardedOutcome {
  /// Watched to the end: the reward is earned.
  rewarded,

  /// Closed before the reward.
  closedEarly,

  /// No ad could be loaded or shown (no fill, offline, ads off).
  unavailable,
}

/// Loads and shows a rewarded ad, which the person chose to watch for a
/// stated reward (AdMob requires rewarded ads to be opt-in). [ticket] goes
/// to AdMob's server-side verification callback as its custom data, so the
/// server can match the ad to the claim; nothing else about the person is
/// sent with it.
Future<RewardedOutcome> showRewardedAd(AdsState ads, {String? ticket}) async {
  final unit = ads.unitFor(AdUnitKind.rewarded);
  if (unit == null) return RewardedOutcome.unavailable;
  final ad = await _load(unit, ads.request());
  if (ad == null) return RewardedOutcome.unavailable;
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

Future<RewardedAd?> _load(String unit, AdRequest request) {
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
        request: request,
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
