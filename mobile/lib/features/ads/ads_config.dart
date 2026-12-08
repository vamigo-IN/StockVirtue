import 'package:flutter/foundation.dart';

/// What a place shows.
enum AdFormat { banner, native, off }

/// The kinds of ad unit the app uses.
enum AdUnitKind { banner, native, rewarded }

/// One platform's AdMob ad unit ids ('' when the owner hasn't set one).
@immutable
class AdUnitIds {
  const AdUnitIds({this.banner = '', this.native = '', this.rewarded = ''});

  factory AdUnitIds.fromJson(Object? raw) {
    final j = raw is Map ? raw : const {};
    String id(String k) => j[k] is String ? (j[k] as String).trim() : '';
    return AdUnitIds(
      banner: id('banner'),
      native: id('native'),
      rewarded: id('rewarded'),
    );
  }

  final String banner;
  final String native;
  final String rewarded;

  String of(AdUnitKind kind) => switch (kind) {
    AdUnitKind.banner => banner,
    AdUnitKind.native => native,
    AdUnitKind.rewarded => rewarded,
  };
}

/// The Trading Academy's lesson bonus, as the admin set it.
@immutable
class LessonBonusRules {
  const LessonBonusRules({
    this.lessonBonus = 0,
    this.needsAd = false,
    this.verify = 'app',
    this.noAdFallback = true,
    this.retryWithAd = false,
  });

  factory LessonBonusRules.fromJson(Object? raw) {
    final j = raw is Map ? raw : const {};
    return LessonBonusRules(
      lessonBonus: j['lessonBonus'] is num
          ? (j['lessonBonus'] as num).toInt()
          : 0,
      needsAd: j['needsAd'] == true,
      verify: j['verify'] == 'ssv' ? 'ssv' : 'app',
      noAdFallback: j['noAdFallback'] != false,
      retryWithAd: j['retryWithAd'] == true,
    );
  }

  /// Rupees for passing a lesson's quiz; 0 when there's no bonus.
  final int lessonBonus;

  /// Claiming needs a rewarded ad.
  final bool needsAd;

  /// 'ssv': AdMob's server-side callback confirms the ad; 'app': the app.
  final String verify;

  /// No ad to show: the bonus is paid anyway.
  final bool noAdFallback;

  /// A failed quiz can be retried at once after a rewarded ad.
  final bool retryWithAd;
}

/// The app's ad settings, from GET /app/ads (the admin's App ads page).
/// Anything missing or malformed reads as "no ad", so an older or newer
/// server never makes the app show an ad the admin didn't ask for.
@immutable
class AdsConfig {
  const AdsConfig({
    this.enabled = false,
    this.testMode = true,
    this.personalised = false,
    this.maxRating = 'PG',
    this.android = const AdUnitIds(),
    this.ios = const AdUnitIds(),
    this.places = const {},
    this.newsAfter = 3,
    this.ordersAfter = 4,
    this.storyEvery = 3,
    this.storyMax = 3,
    this.newsListEvery = 5,
    this.rewards = const LessonBonusRules(),
  });

  /// No ads anywhere: before the server has answered, signed out, or on a
  /// server without ad settings.
  static const off = AdsConfig();

  factory AdsConfig.fromJson(Map<String, dynamic> j) {
    final units = j['units'] is Map ? j['units'] as Map : const {};
    final rawPlaces = j['places'] is Map ? j['places'] as Map : const {};
    final places = <String, AdFormat>{
      for (final e in rawPlaces.entries)
        if (e.key is String) e.key as String: _format(e.value),
    };
    const ratings = {'G', 'PG', 'T', 'MA'};
    return AdsConfig(
      enabled: j['enabled'] == true,
      testMode: j['testMode'] != false,
      personalised: j['personalised'] == true,
      maxRating: ratings.contains(j['maxRating'])
          ? j['maxRating'] as String
          : 'PG',
      android: AdUnitIds.fromJson(units['android']),
      ios: AdUnitIds.fromJson(units['ios']),
      places: places,
      newsAfter: _count(j['newsAfter'], 3),
      ordersAfter: _count(j['ordersAfter'], 4),
      storyEvery: _count(j['storyEvery'], 3),
      storyMax: _count(j['storyMax'], 3),
      newsListEvery: _count(j['newsListEvery'], 5),
      rewards: LessonBonusRules.fromJson(j['rewards']),
    );
  }

  /// Master switch: no ad shows anywhere while off.
  final bool enabled;

  /// Google's demo ads instead of the real ad units.
  final bool testMode;

  /// Personalised ads; off asks for non-personalised ads only.
  final bool personalised;

  /// The highest content rating an ad may have: G, PG, T or MA.
  final String maxRating;
  final AdUnitIds android;
  final AdUnitIds ios;
  final Map<String, AdFormat> places;

  /// Home: the news banner goes after this many stories.
  final int newsAfter;

  /// Orders: the list's ad goes after this many orders.
  final int ordersAfter;

  /// News story: an in-story ad after every this many paragraphs…
  final int storyEvery;

  /// …and at most this many in one story.
  final int storyMax;

  /// All news: an ad between the stories after every this many.
  final int newsListEvery;
  final LessonBonusRules rewards;

  /// What [place] shows: off unless ads are on and the admin picked a format.
  AdFormat formatFor(String place) =>
      enabled ? (places[place] ?? AdFormat.off) : AdFormat.off;

  static AdFormat _format(Object? v) => switch (v) {
    'banner' => AdFormat.banner,
    'native' => AdFormat.native,
    _ => AdFormat.off,
  };

  static int _count(Object? v, int fallback) =>
      v is num && v >= 1 && v <= 50 ? v.toInt() : fallback;
}
