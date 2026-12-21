import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// The three home-screen widgets (the app's Android code draws them:
/// android/app/src/main/kotlin/com/vamigo/stockvirtue/widgets/).
enum HomeWidgetKind {
  stock('stock'),
  list('list'),
  market('market');

  const HomeWidgetKind(this.id);

  final String id;

  static HomeWidgetKind? of(String? id) {
    for (final kind in values) {
      if (kind.id == id) return kind;
    }
    return null;
  }
}

/// A widget on the phone's home screen, with what it was set to show.
class PlacedWidget {
  const PlacedWidget({required this.id, required this.kind, this.config});

  final int id;
  final HomeWidgetKind kind;

  /// Null until it's set ("Tap to choose").
  final Map<String, dynamic>? config;

  /// A stock widget's listing (see [widgetListing]).
  Map<String, dynamic>? get listing {
    final value = config?['listing'];
    return value is Map ? Map<String, dynamic>.from(value) : null;
  }

  /// A list widget's watchlist, by id.
  String? get listId {
    final value = config?['listId'];
    return value is String && value.isNotEmpty ? value : null;
  }

  /// A market widget hiding the person's amounts.
  bool get hides => config?['hide'] == true;
}

/// What the Android side knows: the widgets placed, and whose pass they
/// fetch with.
class HomeWidgetsState {
  const HomeWidgetsState({
    required this.canPin,
    required this.widgets,
    this.user,
    this.since,
    this.refused = false,
  });

  /// The launcher can place a widget the app asks for (Android 8 and later,
  /// most launchers). Otherwise people add them from the home screen.
  final bool canPin;
  final List<PlacedWidget> widgets;

  /// The account the widgets' pass belongs to, and when it was taken.
  final String? user;
  final DateTime? since;

  /// The server turned the pass away: the app should take a new one.
  final bool refused;

  bool has(HomeWidgetKind kind) => widgets.any((w) => w.kind == kind);
}

/// Calls to the widgets' Android code (WidgetCalls.kt), over its channel.
/// Every call is a no-op (null, false) anywhere but Android.
class HomeWidgetsNative {
  HomeWidgetsNative([MethodChannel? channel])
    : _channel = channel ?? const MethodChannel('stockvirtue/widgets');

  final MethodChannel _channel;

  /// Home-screen widgets exist here: Android only.
  static bool get supported =>
      !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  /// A widget was tapped while the app was open: [payload] is what it
  /// opens. Return true once it's opened, false to leave it for [launched].
  Future<bool> Function(String payload)? onOpen;

  /// A widget came, went or changed.
  void Function()? onChanged;

  bool _listening = false;

  void listen() {
    if (_listening || !supported) return;
    _listening = true;
    _channel.setMethodCallHandler((call) async {
      switch (call.method) {
        case 'open':
          final payload = call.arguments;
          if (payload is! String) return false;
          return await onOpen?.call(payload) ?? false;
        case 'changed':
          onChanged?.call();
          return null;
      }
      return null;
    });
  }

  Future<T?> _call<T>(String method, [Map<String, Object?>? arguments]) async {
    if (!supported) return null;
    try {
      return await _channel.invokeMethod<T>(method, arguments);
    } on PlatformException catch (e) {
      debugPrint('Widgets: $method failed: $e');
      return null;
    } on MissingPluginException {
      return null;
    }
  }

  Future<HomeWidgetsState?> state() async {
    final raw = await _call<Map<Object?, Object?>>('state');
    if (raw == null) return null;
    final widgets = <PlacedWidget>[];
    for (final item in (raw['widgets'] as List?) ?? const []) {
      if (item is! Map) continue;
      final kind = HomeWidgetKind.of(item['kind'] as String?);
      final id = item['id'];
      if (kind == null || id is! int) continue;
      final config = item['config'];
      Map<String, dynamic>? json;
      if (config is String) {
        try {
          final decoded = jsonDecode(config);
          if (decoded is Map) json = Map<String, dynamic>.from(decoded);
        } catch (_) {}
      }
      widgets.add(PlacedWidget(id: id, kind: kind, config: json));
    }
    final since = raw['since'];
    return HomeWidgetsState(
      canPin: raw['canPin'] == true,
      widgets: widgets,
      user: raw['user'] as String?,
      since: since is int ? DateTime.fromMillisecondsSinceEpoch(since) : null,
      refused: raw['refused'] == true,
    );
  }

  /// The pass the widgets fetch with, or null to sign them out.
  Future<void> setAccount({
    required String user,
    required String baseUrl,
    required String pass,
    required DateTime since,
  }) => _call<bool>('account', {
    'account': jsonEncode({
      'user': user,
      'base': baseUrl,
      'pass': pass,
      'since': since.millisecondsSinceEpoch,
    }),
  });

  /// Signed out: the widgets forget the person and ask them to open the app.
  Future<void> clearAccount() => _call<bool>('account', {'account': null});

  /// Every watchlist, so list widgets follow theirs.
  Future<void> setLists(Map<String, Map<String, Object?>> lists) =>
      _call<bool>('lists', {'lists': jsonEncode(lists)});

  /// Asks the launcher to place a widget. False when it can't: the person
  /// adds it from the home screen instead. [seed] is prices the app already
  /// has, in the server's shape, so the widget shows them at once.
  Future<bool> pin(
    Map<String, Object?> config, {
    List<Map<String, Object?>> seed = const [],
  }) async =>
      await _call<bool>('pin', {
        'config': jsonEncode(config),
        'seed': jsonEncode(seed),
      }) ==
      true;

  /// Sets what a placed widget shows.
  Future<bool> configure(
    int id,
    Map<String, Object?> config, {
    List<Map<String, Object?>> seed = const [],
  }) async =>
      await _call<bool>('configure', {
        'id': id,
        'config': jsonEncode(config),
        'seed': jsonEncode(seed),
      }) ==
      true;

  /// New prices on every widget now.
  Future<void> refresh() => _call<bool>('refresh');

  /// What a tapped widget opened the app for, once; null when it wasn't.
  Future<String?> launched() => _call<String>('launched');
}
