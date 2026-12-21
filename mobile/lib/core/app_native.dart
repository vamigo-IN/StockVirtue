import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// The app's own Android code (MainActivity.kt), for what Flutter has no
/// call for.
const _channel = MethodChannel('stockvirtue/app');

/// The answer to [method]; null anywhere but Android, and when it fails.
Future<T?> _call<T>(String method, [Map<String, Object?>? arguments]) async {
  if (kIsWeb || defaultTargetPlatform != TargetPlatform.android) return null;
  try {
    return await _channel.invokeMethod<T>(method, arguments);
  } on PlatformException catch (e) {
    debugPrint('Native $method failed: $e');
    return null;
  } on MissingPluginException {
    return null;
  }
}

/// Closes the app for real: nothing of it runs on, and it leaves the recent
/// apps. Notifications still come: Android starts what they need. Flutter's
/// own way out (SystemNavigator.pop) does what the back button does, and
/// since Android 12 that only puts the app behind the home screen, still
/// running.
Future<void> closeApp() async {
  if (await _call<bool>('close') != true) await SystemNavigator.pop();
}

/// The version on this phone, e.g. "1.5.8".
Future<String?> installedVersion() => _call<String>('version');

/// Whether the app may put a picture in this phone's gallery without
/// asking for a permission: Android 10 and later.
Future<bool> canSavePicture() async =>
    await _call<bool>('canSavePicture') == true;

/// Puts a PNG in the phone's gallery, under Pictures › StockVirtue.
Future<bool> savePicture(Uint8List png, String name) async =>
    await _call<bool>('savePicture', {'png': png, 'name': name}) == true;

/// A newer version on Google Play: its build number (the 22 in 1.5.8+22),
/// and whether this app already began to update to it.
typedef PlayUpdate = ({int build, bool started});

/// The newer version Google Play has for this phone. Null when this is the
/// latest, or when Play can't say (the app didn't come from Play, or there's
/// no network).
Future<PlayUpdate?> findPlayUpdate() async {
  final found = await _call<Map<Object?, Object?>>('findUpdate');
  final build = found?['build'];
  if (build is! int) return null;
  return (build: build, started: found?['started'] == true);
}

/// Shows Google Play's update screen over the app: it downloads the newer
/// version, installs it and starts the app again. False when Play can't.
Future<bool> startPlayUpdate() async =>
    await _call<bool>('startUpdate') == true;
