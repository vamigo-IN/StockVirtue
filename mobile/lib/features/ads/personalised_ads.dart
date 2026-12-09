import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../core/secure_storage.dart';

/// Where the person's ad choice is kept (a provider, so tests can swap it).
final adChoiceStorageProvider = Provider<FlutterSecureStorage>(
  (ref) => appSecureStorage,
);

/// Whether this person allows personalised ads on this phone (Profile ›
/// Privacy › Personalised ads): on unless they turn it off, and kept on the
/// phone, like the advertising ID it's about. The admin's App ads page
/// decides whether personalised ads are offered at all (AdsState).
///
/// Ads are non-personalised while the choice is being read, and if it
/// can't be read.
class PersonalisedAdsChoice extends AsyncNotifier<bool> {
  static const storageKey = 'stockvirtue.personalisedAds';

  @override
  Future<bool> build() async {
    try {
      final saved = await ref
          .read(adChoiceStorageProvider)
          .read(key: storageKey);
      return saved != 'off';
    } catch (e) {
      debugPrint('Ad choice not read: $e');
      return false;
    }
  }

  /// Applies to every ad requested from now on.
  Future<void> set(bool allowed) async {
    state = AsyncData(allowed);
    try {
      await ref
          .read(adChoiceStorageProvider)
          .write(key: storageKey, value: allowed ? 'on' : 'off');
    } catch (e) {
      debugPrint('Ad choice not saved: $e');
    }
  }
}

final personalisedAdsProvider =
    AsyncNotifierProvider<PersonalisedAdsChoice, bool>(
      PersonalisedAdsChoice.new,
    );
