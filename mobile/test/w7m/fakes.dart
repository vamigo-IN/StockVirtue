// W7-M (M7.7, app 1.4.1): shared fakes for the local tests in test/w7m/.
// Local only: never staged or committed. The JSON shapes are copied from the
// harness API's real answers (M7.3 checks, 5 Nov 2026).
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:stockvirtue/data/auth_storage.dart';
import 'package:stockvirtue/data/models/tokens.dart';
import 'package:stockvirtue/features/notifications/notifications_repository.dart';
import 'package:stockvirtue/features/notifications/push_service.dart';
import 'package:stockvirtue/features/ticks/ticks_service.dart';

/// An unsigned access token whose `exp` is [left] away (only `exp` matters
/// to the app).
String fakeJwt([Duration left = const Duration(minutes: 15)]) {
  String part(Map<String, Object> m) =>
      base64Url.encode(utf8.encode(jsonEncode(m))).replaceAll('=', '');
  final exp = DateTime.now().add(left).millisecondsSinceEpoch ~/ 1000;
  return '${part({'alg': 'HS256'})}.${part({'sub': 'u1', 'type': 'access', 'exp': exp})}.sig';
}

AuthTokens fakeTokens() => AuthTokens(
      accessToken: fakeJwt(),
      refreshToken: 'r1',
      accessTokenExpiresIn: 900,
      refreshTokenExpiresIn: 2592000,
    );

class MemoryStorage extends AuthStorage {
  MemoryStorage([this.tokens]) : super(const FlutterSecureStorage());
  AuthTokens? tokens;

  @override
  Future<AuthTokens?> read() async => tokens;
  @override
  Future<void> write(AuthTokens t) async => tokens = t;
  @override
  Future<void> clear() async => tokens = null;
}

/// One request the fake API saw.
class Seen {
  Seen(this.method, this.path, this.data);
  final String method;
  final String path;
  final Object? data;

  Map<String, dynamic> get body =>
      (data as Map?)?.cast<String, dynamic>() ?? const {};

  @override
  String toString() => '$method $path ${jsonEncode(data)}';
}

typedef Answer = FutureOr<(int, Object?)> Function(Seen request);

/// A fake API for Dio: routes by "METHOD /path", records every request, and
/// answers 404 for anything unrouted.
class FakeApi implements HttpClientAdapter {
  final seen = <Seen>[];
  final _routes = <String, Answer>{};

  void on(String method, String path, Answer answer) =>
      _routes['$method $path'] = answer;

  /// Answers [status] with [body] for every request to [method] [path].
  void reply(String method, String path, int status, Object? body) =>
      on(method, path, (_) => (status, body));

  int count(String method, String path) =>
      seen.where((s) => s.method == method && s.path == path).length;

  List<Seen> to(String method, String path) =>
      seen.where((s) => s.method == method && s.path == path).toList();

  @override
  Future<ResponseBody> fetch(
    RequestOptions o,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final request = Seen(o.method, o.path, o.data);
    seen.add(request);
    final answer = _routes['${o.method} ${o.path}'];
    if (answer == null) {
      return _json(404, {'statusCode': 404, 'message': 'Not found'});
    }
    final (status, body) = await answer(request);
    return _json(status, body);
  }

  ResponseBody _json(int status, Object? body) => ResponseBody.fromString(
        jsonEncode(body),
        status,
        headers: {
          Headers.contentTypeHeader: [Headers.jsonContentType],
        },
      );

  @override
  void close({bool force = false}) {}
}

/// A connection failure, as Dio reports one.
Never offline(RequestOptions o) => throw DioException(
      requestOptions: o,
      type: DioExceptionType.connectionError,
      error: 'offline',
    );

// ── Real answer shapes ─────────────────────────────────────────────────

const enSummary = 'We now use a new analytics service on the website.';
const hiSummary =
    'अब हम वेबसाइट पर एक नई एनालिटिक्स सेवा का इस्तेमाल करते हैं।';

/// `user.privacy` / GET /v1/privacy/me as the W7 API sends it.
Map<String, dynamic> privacyBlock({
  String? accepted = '2026-11',
  String current = '2026-11-05',
  bool? needsNotice,
  bool analytics = false,
  bool analyticsReask = false,
  String updatedAt = '2026-11-05T07:27:16.483Z',
  Map<String, String>? summary = const {'en': enSummary, 'hi': hiSummary},
}) =>
    {
      'noticeVersion': accepted,
      'currentNoticeVersion': current,
      'noticeAcceptedAt': accepted == null ? null : '2026-11-05T07:27:13.193Z',
      'needsNotice': needsNotice ?? accepted != current,
      'adultConfirmed': accepted != null,
      'analytics': analytics,
      'noticeUpdatedAt': updatedAt,
      'noticeChangeSummary': summary,
      'analyticsReask': analyticsReask,
    };

/// GET /v1/privacy/me (and the consent answer): the privacy block plus the
/// account's privacy settings.
Map<String, dynamic> privacyMe(Map<String, dynamic> block) => {
      ...block,
      'nominee': null,
      'openRequests': 0,
      'contact': publicPrivacy(),
    };

/// GET /v1/privacy, as the harness serves it (the seed notice).
Map<String, dynamic> publicPrivacy({
  String version = '2026-11',
  String updatedAt = '2026-11-02T18:30:00.000Z',
  Map<String, String>? summary,
}) =>
    {
      'noticeVersion': version,
      'noticeUpdatedAt': updatedAt,
      'noticeChangeSummary': summary,
      'legalName': 'Vamigo Media (OPC) Pvt. Ltd.',
      'postalAddress': 'Pune, Maharashtra',
      'grievanceOfficer': {
        'name': 'Ravi Menon',
        'email': 'grievance@stockvirtue.test',
        'phone': '+91 98765 43210',
      },
      'responseDays': 30,
      'links': {
        'notice': 'https://stockvirtue.com/privacy',
        'noticeHindi': 'https://stockvirtue.com/privacy/hi',
        'requests': 'https://stockvirtue.com/privacy/requests',
        'terms': 'https://stockvirtue.com/terms',
      },
    };

/// /auth/me for a test account (created long ago, profile complete).
Map<String, dynamic> userJson(Map<String, dynamic>? privacy, {String id = 'u1'}) => {
      'id': id,
      'phone': null,
      'email': 'w7m@sv.test',
      'displayName': 'W7M Tester',
      'avatarUrl': null,
      'tradeEmailsOptIn': false,
      'status': 'ACTIVE',
      'profileComplete': true,
      'authProvider': 'email',
      'createdAt': '2026-06-01T10:00:00.000Z',
      'lastLoginAt': '2026-11-05T07:00:00.000Z',
      'referralCode': 'SV-W7M001',
      'referredById': null,
      'privacy': ?privacy,
    };

Map<String, dynamic> errorBody(int status, String message, String code,
        [Map<String, Object?> extra = const {}]) =>
    {
      'statusCode': status,
      'message': {'message': message, 'code': code, ...extra},
      'timestamp': '2026-11-05T07:27:18.570Z',
    };

const outdatedMessage =
    'Our privacy notice has just changed. Please read the new one and accept it again.';
const noticeRequiredMessage =
    "To keep using StockVirtue, read and accept our privacy notice: close the app and open it again. If you don't see the notice, update the app from Google Play. To get your data or delete your account instead, go to stockvirtue.com/privacy/requests.";
const consentRequiredMessage =
    'Please read and accept our privacy notice, and confirm you are 18 or older, to create an account. Update the app if you don’t see it.';

Map<String, dynamic> outdated(String current) =>
    errorBody(409, outdatedMessage, 'notice_outdated',
        {'currentNoticeVersion': current});

Map<String, dynamic> noticeRequired(String current) =>
    errorBody(403, noticeRequiredMessage, 'notice_required',
        {'currentNoticeVersion': current, 'minAppVersion': '1.4.0'});

/// The 428 as the API nests it (statusCode inside message too).
Map<String, dynamic> consentRequired() => {
      'statusCode': 428,
      'message': {
        'statusCode': 428,
        'message': consentRequiredMessage,
        'code': 'consent_required',
      },
      'timestamp': '2026-11-05T07:27:21.483Z',
    };

// ── Socket and push ────────────────────────────────────────────────────

/// Records connects and disconnects; "connects" at once when [autoConnect].
class FakeTicks extends TicksService {
  FakeTicks({this.autoConnect = true});
  final bool autoConnect;
  int connects = 0;
  int disconnects = 0;
  bool _connected = false;

  @override
  bool get isConnected => _connected;

  @override
  void connect(
    String apiBaseUrl,
    String accessToken, {
    AccessTokenProvider? tokenProvider,
  }) {
    connects++;
    if (autoConnect) _connected = true;
  }

  /// The pending connect is answered (the socket connected).
  void answer() => _connected = true;

  @override
  void disconnect() {
    disconnects++;
    _connected = false;
  }
}

/// No Firebase: hands out one FCM token and records what was asked.
class FakePush extends PushService {
  int prepares = 0;
  int tokenRequests = 0;

  @override
  Future<void> prepare() async => prepares++;

  @override
  Future<String?> requestAndGetToken() async {
    tokenRequests++;
    return 'fcm-token-1';
  }

  @override
  Future<NewsTap?> launchedFromNews() async => null;
}

class FakeNotificationsRepo extends NotificationsRepository {
  FakeNotificationsRepo() : super(Dio());
  final registered = <String>[];

  @override
  Future<void> registerDevice(String token, String platform) async =>
      registered.add(token);

  @override
  Future<void> unregisterDevice(String token) async {}
}
