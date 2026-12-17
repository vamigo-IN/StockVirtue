import 'dart:async';

import 'package:flutter/widgets.dart';

/// True while the app is on the screen, under a dialog or the notification
/// shade included; false once another app or the home screen covers it.
bool get appInFront => _onScreen(WidgetsBinding.instance.lifecycleState);

bool _onScreen(AppLifecycleState? state) => switch (state) {
  AppLifecycleState.hidden ||
  AppLifecycleState.paused ||
  AppLifecycleState.detached => false,
  // Null until the phone first says: the app is just starting.
  _ => true,
};

/// Calls [onChange] each time the app leaves the screen (false) or comes
/// back to it (true). Dispose the listener when done.
AppLifecycleListener watchAppFront(void Function(bool inFront) onChange) {
  var was = appInFront;
  return AppLifecycleListener(
    onStateChange: (state) {
      final now = _onScreen(state);
      if (now == was) return;
      was = now;
      onChange(now);
    },
  );
}

/// A repeating timer that runs only while the app is on the screen. Off it,
/// the timer stops altogether, so nothing wakes the phone; on coming back it
/// ticks at once if a tick was missed, then carries on.
class FrontTimer {
  FrontTimer(this.every, this.onTick) {
    _lifecycle = watchAppFront((inFront) => inFront ? _start() : _stop());
    if (appInFront) _start();
  }

  final Duration every;
  final void Function() onTick;
  late final AppLifecycleListener _lifecycle;
  Timer? _timer;
  DateTime _last = DateTime.now();

  void _start() {
    _timer ??= Timer.periodic(every, (_) => _tick());
    if (DateTime.now().difference(_last) >= every) _tick();
  }

  void _tick() {
    _last = DateTime.now();
    onTick();
  }

  void _stop() {
    _timer?.cancel();
    _timer = null;
  }

  void cancel() {
    _lifecycle.dispose();
    _stop();
  }
}
