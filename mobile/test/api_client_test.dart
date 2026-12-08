import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/data/api_client.dart';
import 'package:stockvirtue/data/auth_storage.dart';
import 'package:stockvirtue/data/models/tokens.dart';

/// An access token (unsigned; only `exp` matters to the app) expiring [in_].
String _jwt(Duration in_) {
  String part(Map<String, Object> m) =>
      base64Url.encode(utf8.encode(jsonEncode(m))).replaceAll('=', '');
  final exp = DateTime.now().add(in_).millisecondsSinceEpoch ~/ 1000;
  return '${part({'alg': 'HS256'})}.${part({'sub': 'u1', 'type': 'access', 'exp': exp})}.sig';
}

AuthTokens _tokens(String access, String refresh) => AuthTokens(
      accessToken: access,
      refreshToken: refresh,
      accessTokenExpiresIn: 900,
      refreshTokenExpiresIn: 2592000,
    );

class _MemoryStorage extends AuthStorage {
  _MemoryStorage(this.tokens) : super(const FlutterSecureStorage());
  AuthTokens? tokens;
  int clears = 0;

  @override
  Future<AuthTokens?> read() async => tokens;
  @override
  Future<void> write(AuthTokens t) async => tokens = t;
  @override
  Future<void> clear() async {
    clears++;
    tokens = null;
  }
}

/// A fake API: /auth/refresh swaps single-use refresh tokens; /private wants
/// the current access token; /public answers anyone; /flaky fails on retry.
class _Server implements HttpClientAdapter {
  _Server(this.access, this.refresh);
  String access;
  String refresh;
  int refreshCalls = 0;
  bool refreshBroken = false;
  final seen = <String, List<String?>>{};

  ResponseBody _json(int status, Object body) => ResponseBody.fromString(
        jsonEncode(body),
        status,
        headers: {
          Headers.contentTypeHeader: [Headers.jsonContentType],
        },
      );

  @override
  Future<ResponseBody> fetch(
    RequestOptions o,
    Stream<Uint8List>? body,
    Future<void>? cancel,
  ) async {
    final auth = o.headers['Authorization'] as String?;
    seen.putIfAbsent(o.path, () => []).add(auth);
    switch (o.path) {
      case '/auth/refresh':
        refreshCalls++;
        await Future<void>.delayed(const Duration(milliseconds: 20));
        final sent = (o.data as Map)['refreshToken'];
        if (refreshBroken || sent != refresh) {
          return _json(401, {'message': 'Refresh token revoked'});
        }
        access = _jwt(const Duration(minutes: 15));
        refresh = 'r${refreshCalls + 1}';
        return _json(200, {
          'accessToken': access,
          'refreshToken': refresh,
          'accessTokenExpiresIn': 900,
          'refreshTokenExpiresIn': 2592000,
        });
      case '/private':
        return auth == 'Bearer $access'
            ? _json(200, {'ok': true})
            : _json(401, {'message': 'Unauthorized'});
      case '/flaky':
        if (auth != 'Bearer $access') return _json(401, {'message': 'x'});
        return _json(500, {'message': 'boom'});
      default:
        return _json(200, {'ok': true});
    }
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  late _MemoryStorage storage;
  late _Server server;
  late Dio dio;

  void boot({required Duration accessLeft}) {
    final access = _jwt(accessLeft);
    storage = _MemoryStorage(_tokens(access, 'r1'));
    server = _Server(access, 'r1');
    final container = ProviderContainer(
      overrides: [authStorageProvider.overrideWithValue(storage)],
    );
    addTearDown(container.dispose);
    dio = container.read(apiClientProvider).dio..httpClientAdapter = server;
  }

  test('refreshes an expiring token before a public call', () async {
    boot(accessLeft: const Duration(seconds: 20));
    await dio.get<Object>('/public');
    expect(server.refreshCalls, 1);
    expect(server.seen['/public']!.single, 'Bearer ${server.access}');
    expect(storage.tokens!.refreshToken, 'r2');
  });

  test('leaves a fresh token alone', () async {
    boot(accessLeft: const Duration(minutes: 10));
    await dio.get<Object>('/public');
    expect(server.refreshCalls, 0);
  });

  test('requests that need a refresh at once share one', () async {
    boot(accessLeft: const Duration(seconds: -5));
    // The server's view: the old access token is no longer accepted.
    await Future.wait([
      dio.get<Object>('/private'),
      dio.get<Object>('/private'),
      dio.get<Object>('/public'),
    ]);
    expect(server.refreshCalls, 1);
    expect(storage.clears, 0);
    expect(storage.tokens!.refreshToken, 'r2');
  });

  test('a 401 refreshes once and retries; a failing retry keeps the session', () async {
    boot(accessLeft: const Duration(minutes: 10));
    // The server rotated keys: the stored token is refused.
    server.access = _jwt(const Duration(minutes: 15));
    final ok = await dio.get<Map<String, dynamic>>('/private');
    expect(ok.data, {'ok': true});
    expect(server.refreshCalls, 1);

    server.access = _jwt(const Duration(minutes: 15));
    await expectLater(
      dio.get<Object>('/flaky'),
      throwsA(isA<DioException>().having(
        (e) => e.response?.statusCode,
        'status',
        500,
      )),
    );
    expect(storage.clears, 0, reason: 'a server error is not a sign-out');
    expect(storage.tokens, isNotNull);
  });

  test('a refused refresh signs out', () async {
    boot(accessLeft: const Duration(minutes: 10));
    server.access = 'rotated';
    server.refreshBroken = true;
    await expectLater(dio.get<Object>('/private'), throwsA(isA<DioException>()));
    expect(storage.clears, 1);
    expect(storage.tokens, isNull);
  });
}
