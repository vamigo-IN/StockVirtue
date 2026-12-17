import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:socket_io_client/socket_io_client.dart' as io;

import '../../data/models/tick.dart';

class TickSubscription {
  final String symbol;
  final String exchange;
  const TickSubscription({required this.symbol, required this.exchange});

  Map<String, String> toJson() => {'symbol': symbol, 'exchange': exchange};
}

/// Returns a currently-valid access token (refreshing it first if needed).
/// Null when there is none to give now.
typedef AccessTokenProvider = Future<String?> Function();

class TicksService {
  /// The most symbols the server takes in one subscribe or unsubscribe
  /// message (its SubscribeDto allows 100). A bigger message is refused
  /// whole, which is how a whole option chain (hundreds of contracts) and
  /// every replay after a reconnect used to go without live prices.
  static const maxPerMessage = 100;

  io.Socket? _socket;
  final _ticks = StreamController<Tick>.broadcast();
  final _connectionState = StreamController<bool>.broadcast();
  // Server-pushed notifications (order fills, alerts, reminders, admin
  // broadcasts) delivered over the same authenticated socket.
  final _notifications =
      StreamController<Map<String, dynamic>>.broadcast();

  // Client-side refcount of every desired subscription, keyed by
  // "exchange:symbol". Two jobs:
  //   1. Overlapping screens share a subscription — one screen unsubscribing
  //      on dispose must NOT kill a symbol another screen still wants.
  //   2. The server forgets a socket's subscriptions the moment it drops, so
  //      after an auto-reconnect we replay this set (see _resubscribeAll).
  // Without this, live prices freeze a while after launch (the first network
  // blip silently strands every subscription).
  final Map<String, int> _refs = {};
  final Map<String, TickSubscription> _subByKey = {};

  /// Counts the sign-ins asked for: only the newest one's token is sent.
  int _signIns = 0;

  /// Waits to connect again after the server turned the connection away.
  Timer? _reconnect;
  int _refusals = 0;
  DateTime? _connectedAt;

  /// Waits to subscribe again after the server couldn't take it yet.
  Timer? _resubscribe;
  int _notYet = 0;

  Stream<Tick> get ticks => _ticks.stream;
  Stream<bool> get connectionState => _connectionState.stream;
  Stream<Map<String, dynamic>> get notifications => _notifications.stream;
  bool get isConnected => _socket?.connected ?? false;

  String _keyOf(TickSubscription s) => '${s.exchange}:${s.symbol}';

  /// Opens the connection, unless there is one. From then on it looks after
  /// itself (a dropped one comes back by itself) until [suspend] or
  /// [disconnect]. [token] is asked each time it connects: a connection
  /// outlives the 15-minute token it began with, and one that came back
  /// with that old token was refused, so prices stood still until the app
  /// was restarted.
  void connect(String apiBaseUrl, AccessTokenProvider token) {
    if (_socket != null) return;
    final origin = apiBaseUrl.replaceFirst(RegExp(r'/api/?$'), '');

    late final io.Socket socket;
    socket = io.io(
      origin,
      io.OptionBuilder()
          .setTransports(['websocket'])
          .setAuthFn((send) => unawaited(_signIn(socket, token, send)))
          // Its own connection every time. The library otherwise hands back
          // the last one, with the token it was made with: after signing
          // out and in as someone else, the first person's.
          .enableForceNew()
          .disableAutoConnect()
          .enableReconnection()
          .setReconnectionDelay(1000)
          .build(),
    );
    _socket = socket;

    socket
      ..on('connect', (_) {
        _connectedAt = DateTime.now();
        _connectionState.add(true);
        // Replay every desired subscription. Fires on the first connect AND
        // on every silent auto-reconnect — the server starts each socket with
        // an empty subscription set, so without this the feed goes quiet after
        // the first dropped connection.
        _resubscribeAll();
      })
      ..on('disconnect', (reason) {
        _connectionState.add(false);
        // A lost network comes back by itself; being turned away by the
        // server doesn't.
        if (reason == 'io server disconnect') _connectLater(socket);
      })
      ..on('connect_error', (err) {
        if (kDebugMode) debugPrint('[TicksService] connect_error $err');
      })
      ..on('tick', (data) {
        if (data is Map) {
          try {
            _ticks.add(Tick.fromJson(Map<String, dynamic>.from(data)));
          } catch (e) {
            if (kDebugMode) debugPrint('[TicksService] bad tick: $e');
          }
        }
      })
      ..on('notification', (data) {
        if (data is Map) {
          _notifications.add(Map<String, dynamic>.from(data));
        }
      })
      ..connect();
  }

  /// Signs the connection in: runs every time it opens.
  Future<void> _signIn(
    io.Socket socket,
    AccessTokenProvider token,
    void Function(Map auth) send,
  ) async {
    final turn = ++_signIns;
    String? value;
    try {
      value = await token();
    } catch (_) {}
    // Closed, or dropped and opened again, while the token was on its way.
    if (turn != _signIns || !identical(socket, _socket)) return;
    if (socket.io.readyState != 'open') return;
    if (value != null) {
      send({'token': value});
    } else {
      socket.disconnect();
      _connectLater(socket);
    }
  }

  /// Tries again after the server turned the connection away (an account
  /// that's blocked or has a privacy notice to accept, or a token it doesn't
  /// know), or there was no token to give: in 5 seconds, then less and less
  /// often, up to every 5 minutes.
  void _connectLater(io.Socket socket) {
    if (!identical(socket, _socket)) return;
    final since = _connectedAt;
    if (since != null &&
        DateTime.now().difference(since) > const Duration(minutes: 1)) {
      _refusals = 0; // It had been working.
    }
    final wait = Duration(seconds: math.min(300, 5 << _refusals));
    _refusals = math.min(_refusals + 1, 6);
    _reconnect?.cancel();
    _reconnect = Timer(wait, () {
      if (identical(socket, _socket)) socket.connect();
    });
  }

  void subscribe(List<TickSubscription> symbols) {
    if (symbols.isEmpty) return;
    // Only the symbols crossing 0 -> 1 are new to the server.
    final fresh = <TickSubscription>[];
    for (final s in symbols) {
      final k = _keyOf(s);
      final n = (_refs[k] ?? 0) + 1;
      _refs[k] = n;
      if (n == 1) {
        _subByKey[k] = s;
        fresh.add(s);
      }
    }
    _send('subscribe', fresh);
  }

  void unsubscribe(List<TickSubscription> symbols) {
    if (symbols.isEmpty) return;
    // Only the symbols dropping to 0 (no screen still wants them) leave.
    final gone = <TickSubscription>[];
    for (final s in symbols) {
      final k = _keyOf(s);
      final n = (_refs[k] ?? 0) - 1;
      if (n <= 0) {
        _refs.remove(k);
        final removed = _subByKey.remove(k);
        if (removed != null) gone.add(removed);
      } else {
        _refs[k] = n;
      }
    }
    _send('unsubscribe', gone);
  }

  void _resubscribeAll() => _send('subscribe', _subByKey.values.toList());

  /// [event] for [symbols], [maxPerMessage] at a time. While there's no
  /// connection there's nobody to tell: connecting asks for everything that
  /// is wanted by then.
  void _send(String event, List<TickSubscription> symbols) {
    final socket = _socket;
    if (socket == null || !socket.connected) return;
    for (var i = 0; i < symbols.length; i += maxPerMessage) {
      final part = symbols.skip(i).take(maxPerMessage);
      socket.emitWithAck(
        event,
        {'symbols': part.map((s) => s.toJson()).toList()},
        ack: ([dynamic answer]) {
          if (event == 'subscribe') _onAnswer(socket, answer);
        },
      );
    }
  }

  /// The server refuses a subscribe whole while it's still checking who this
  /// is, or still loading its list of instruments after a restart. Unasked
  /// again, those symbols stood still until the next reconnect.
  void _onAnswer(io.Socket socket, dynamic answer) {
    if (!identical(socket, _socket)) return;
    if (answer is! Map || answer['ok'] != false) {
      _notYet = 0;
      return;
    }
    if (_resubscribe?.isActive ?? false) return;
    final wait = Duration(seconds: math.min(60, 1 << _notYet));
    _notYet = math.min(_notYet + 1, 6);
    // What it already has, the server skips.
    _resubscribe = Timer(wait, _resubscribeAll);
  }

  /// Closes the connection and keeps what the screens want: the next
  /// [connect] asks for it all again. For an app that's off the screen.
  void suspend() {
    _reconnect?.cancel();
    _resubscribe?.cancel();
    _refusals = 0;
    _notYet = 0;
    _connectedAt = null;
    final socket = _socket;
    if (socket == null) return;
    _socket = null;
    socket.dispose();
    _connectionState.add(false);
  }

  /// Closes the connection for good (signed out): the next person's must
  /// not replay this one's subscriptions.
  void disconnect() {
    suspend();
    _refs.clear();
    _subByKey.clear();
  }

  void dispose() {
    disconnect();
    _ticks.close();
    _connectionState.close();
    _notifications.close();
  }
}
