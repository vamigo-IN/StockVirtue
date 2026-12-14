import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';

import 'ads_config.dart';

/// Ads run only in the Android and iOS apps.
bool get adsSupported =>
    !kIsWeb &&
    (defaultTargetPlatform == TargetPlatform.android ||
        defaultTargetPlatform == TargetPlatform.iOS);

/// Google's demo ad units: debug builds and the admin's test mode use them,
/// so nobody taps a real ad while testing (AdMob counts that as invalid
/// traffic).
const _demoUnits = {
  TargetPlatform.android: AdUnitIds(
    banner: 'ca-app-pub-3940256099942544/9214589741',
    native: 'ca-app-pub-3940256099942544/2247696110',
    rewarded: 'ca-app-pub-3940256099942544/5224354917',
  ),
  TargetPlatform.iOS: AdUnitIds(
    banner: 'ca-app-pub-3940256099942544/2435281174',
    native: 'ca-app-pub-3940256099942544/3986624511',
    rewarded: 'ca-app-pub-3940256099942544/1712485313',
  ),
};

/// The ad unit for [kind] on this phone: a demo unit in test mode and in
/// debug builds, else the admin's; null when there's none.
String? adUnitFor(AdsConfig config, AdUnitKind kind) {
  final platform = defaultTargetPlatform;
  final ids = switch (platform) {
    TargetPlatform.android => config.android,
    TargetPlatform.iOS => config.ios,
    _ => null,
  };
  if (ids == null) return null;
  if (config.testMode || kDebugMode) return _demoUnits[platform]!.of(kind);
  final id = ids.of(kind);
  return id.isEmpty ? null : id;
}

/// Disposes [ad]; a platform error on the way has nothing left to break.
void disposeAd(Ad? ad) {
  if (ad == null) return;
  unawaited(
    ad.dispose().catchError((Object e) => debugPrint('Ad not disposed: $e')),
  );
}

/// Starts loading an ad; [onError] runs if the platform refuses (the ad
/// then never loads).
void loadAd(Future<void> load, void Function() onError) {
  unawaited(
    load.catchError((Object e) {
      debugPrint('Ad not loaded: $e');
      onError();
    }),
  );
}

/// Starts the Google Mobile Ads SDK, once, after asking for consent where
/// the law needs it.
class AdsSdk {
  AdsSdk._();
  static final instance = AdsSdk._();

  Future<bool>? _start;

  /// True once ads may be requested. Google's consent form (UMP) shows first
  /// where consent is needed (the EEA, the UK and Switzerland, for now); in
  /// India it never does. A start that failed (no network, or no consent
  /// yet) is tried again on the next call.
  Future<bool> start() {
    final run = _start ??= _run();
    unawaited(
      run.then((ok) {
        if (!ok && identical(_start, run)) _start = null;
      }),
    );
    return run;
  }

  Future<bool> _run() async {
    if (!adsSupported) return false;
    try {
      await _gatherConsent();
      if (!await ConsentInformation.instance.canRequestAds()) return false;
      await MobileAds.instance.initialize();
      return true;
    } catch (e) {
      debugPrint('Ads did not start: $e');
      return false;
    }
  }

  Future<void> _gatherConsent() async {
    final updated = Completer<bool>();
    ConsentInformation.instance.requestConsentInfoUpdate(
      ConsentRequestParameters(),
      () {
        if (!updated.isCompleted) updated.complete(true);
      },
      (_) {
        if (!updated.isCompleted) updated.complete(false);
      },
    );
    final ok = await updated.future.timeout(
      const Duration(seconds: 20),
      onTimeout: () => false,
    );
    // Couldn't check: canRequestAds() still answers from the last check.
    if (!ok) return;
    final closed = Completer<void>();
    try {
      await ConsentForm.loadAndShowConsentFormIfRequired((_) {
        if (!closed.isCompleted) closed.complete();
      });
    } catch (_) {
      if (!closed.isCompleted) closed.complete();
    }
    await closed.future;
  }

  /// Applies the admin's content rating to every ad request.
  Future<void> configure(AdsConfig config) async {
    try {
      await MobileAds.instance.updateRequestConfiguration(
        RequestConfiguration(maxAdContentRating: config.maxRating),
      );
    } catch (e) {
      debugPrint('Ad settings not applied: $e');
    }
  }

  /// Whether this person may change their ad consent (Google's privacy
  /// options form): true where the consent form applies.
  Future<bool> privacyOptionsRequired() async {
    if (!adsSupported || _start == null) return false;
    try {
      return await ConsentInformation.instance
              .getPrivacyOptionsRequirementStatus() ==
          PrivacyOptionsRequirementStatus.required;
    } catch (_) {
      return false;
    }
  }

  /// Goes up each time Google's privacy options form closes (the person may
  /// have changed their ad consent): an ad loaded before then isn't shown
  /// after it (rewarded_ads.dart).
  int get consentVersion => _consentVersion;
  int _consentVersion = 0;

  /// Shows Google's privacy options form, to change ad consent.
  Future<void> showPrivacyOptions() async {
    final closed = Completer<void>();
    try {
      await ConsentForm.showPrivacyOptionsForm((_) {
        if (!closed.isCompleted) closed.complete();
      });
    } catch (_) {
      if (!closed.isCompleted) closed.complete();
    }
    await closed.future;
    _consentVersion++;
  }
}
