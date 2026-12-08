import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:google_mobile_ads/google_mobile_ads.dart';

import '../../data/api_client.dart';
import '../auth/auth_controller.dart';
import 'ads_config.dart';
import 'ads_sdk.dart';

/// Ad settings are asked for again on coming back to the app, at most this
/// often (the admin changes them rarely).
const kAdsRefreshGap = Duration(minutes: 15);

class AdsRepository {
  AdsRepository(this._dio);
  final Dio _dio;

  /// GET /app/ads: the admin's ad settings.
  Future<AdsConfig> fetch() async {
    try {
      final res = await _dio.get<Map<String, dynamic>>('/app/ads');
      return AdsConfig.fromJson(res.data ?? const {});
    } on DioException catch (e) {
      // A server from before ads: none.
      if (e.response?.statusCode == 404) return AdsConfig.off;
      rethrow;
    }
  }
}

final adsRepositoryProvider = Provider<AdsRepository>((ref) {
  return AdsRepository(ref.watch(apiClientProvider).dio);
});

/// The admin's ad settings, and whether ads may show on this phone.
@immutable
class AdsState {
  const AdsState({this.config = AdsConfig.off, this.ready = false});

  final AdsConfig config;

  /// The ads SDK has started and consent (where it's needed) allows ads.
  final bool ready;

  /// What [place] shows now.
  AdFormat formatFor(String place) =>
      ready ? config.formatFor(place) : AdFormat.off;

  String? unitFor(AdUnitKind kind) => ready ? adUnitFor(config, kind) : null;

  /// Every ad request: non-personalised unless the admin allows otherwise.
  AdRequest request() => AdRequest(nonPersonalizedAds: !config.personalised);
}

class AdsController extends Notifier<AdsState> {
  DateTime? _fetchedAt;
  bool _loading = false;

  @override
  AdsState build() => const AdsState();

  /// Fetches the admin's settings and, when ads are on, starts the SDK.
  /// Failures keep what was there: ads never get in anyone's way.
  Future<void> refresh({Duration minGap = Duration.zero}) async {
    final last = _fetchedAt;
    if (_loading ||
        (last != null && DateTime.now().difference(last) < minGap)) {
      return;
    }
    _loading = true;
    try {
      final config = await ref.read(adsRepositoryProvider).fetch();
      _fetchedAt = DateTime.now();
      var ready = false;
      if (config.enabled && adsSupported) {
        ready = await AdsSdk.instance.start();
        if (ready) await AdsSdk.instance.configure(config);
      }
      if (ref.mounted) state = AdsState(config: config, ready: ready);
    } catch (e) {
      debugPrint('Ad settings not loaded: $e');
    } finally {
      _loading = false;
    }
  }
}

final adsProvider = NotifierProvider<AdsController, AdsState>(
  AdsController.new,
);

/// Keeps the ad settings current while the app is in use: fetched once
/// signed in (and past the privacy notice), then again on coming back to
/// the app. Signed out, it asks nothing: those screens show no ads. Watch
/// once from the widget tree, like the market calendar.
final adsLifecycleProvider = Provider<void>((ref) {
  if (!ref.watch(appInUseProvider)) return;
  final ads = ref.read(adsProvider.notifier);
  unawaited(ads.refresh());
  final lifecycle = AppLifecycleListener(
    onResume: () => unawaited(ads.refresh(minGap: kAdsRefreshGap)),
  );
  ref.onDispose(lifecycle.dispose);
});

/// Whether Google's ad consent can be changed in the app: where its consent
/// rules apply (the EEA, the UK, Switzerland) and ads are on.
final adPrivacyOptionsProvider = FutureProvider.autoDispose<bool>((ref) async {
  if (!ref.watch(adsProvider.select((s) => s.ready))) return false;
  return AdsSdk.instance.privacyOptionsRequired();
});
