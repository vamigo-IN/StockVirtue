import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/app_front.dart';
import '../../core/app_native.dart';
import '../../core/config.dart';

/// Google Play is asked this long after the app starts (the start belongs
/// to the screens), and again on coming back, at most every
/// [kUpdateCheckGap].
const kUpdateFirstCheck = Duration(seconds: 3);
const kUpdateCheckGap = Duration(hours: 6);

/// The newer version Google Play has for this phone; null while this one is
/// the latest, or Play can't say. Each Update button shows only for it.
class AppUpdateNotifier extends Notifier<PlayUpdate?> {
  DateTime? _checkedAt;
  bool _checking = false;
  bool _carriedOn = false;

  @override
  PlayUpdate? build() {
    final first = Timer(kUpdateFirstCheck, () => unawaited(check()));
    final front = watchAppFront((inFront) {
      final last = _checkedAt;
      if (!inFront || last == null) return;
      if (DateTime.now().difference(last) >= kUpdateCheckGap) {
        unawaited(check());
      }
    });
    ref.onDispose(() {
      first.cancel();
      front.dispose();
    });
    return null;
  }

  Future<void> check() async {
    if (_checking) return;
    _checking = true;
    try {
      final found = await findPlayUpdate();
      _checkedAt = DateTime.now();
      if (!ref.mounted) return;
      state = found;
      // Begun earlier and not finished (the app was closed meanwhile): Play
      // waits for the app to show its screen again. Once only, so nobody is
      // held there.
      if (found != null && found.started && !_carriedOn) {
        _carriedOn = true;
        await startPlayUpdate();
      }
    } finally {
      _checking = false;
    }
  }

  /// Google Play's update screen over the app, or where that can't show,
  /// the app's page on Google Play. False when neither opened.
  Future<bool> start() async {
    _carriedOn = true;
    if (await startPlayUpdate()) {
      unawaited(check());
      return true;
    }
    try {
      return await launchUrl(
        Uri.parse(kPlayStoreUrl),
        mode: LaunchMode.externalApplication,
      );
    } catch (e) {
      debugPrint('Google Play not opened: $e');
      return false;
    }
  }
}

final appUpdateProvider = NotifierProvider<AppUpdateNotifier, PlayUpdate?>(
  AppUpdateNotifier.new,
);

/// This phone's version, e.g. "1.5.8"; null where Android can't say.
final installedVersionProvider = FutureProvider<String?>(
  (ref) => installedVersion(),
);

/// Home's update card stays away this long after it's closed.
const kUpdateCardRest = Duration(days: 3);

/// What closing the card at [at] adds to this phone's closed banners
/// (dismissedBannersProvider).
String updateCardKey(int build, DateTime at) =>
    'update:$build:${at.toUtc().toIso8601String()}';

/// Whether the card for [build] was closed less than [kUpdateCardRest] ago.
bool updateCardResting(Iterable<String> closed, int build, DateTime now) {
  final prefix = 'update:$build:';
  for (final key in closed) {
    if (!key.startsWith(prefix)) continue;
    final at = DateTime.tryParse(key.substring(prefix.length));
    if (at != null && now.difference(at) < kUpdateCardRest) return true;
  }
  return false;
}
