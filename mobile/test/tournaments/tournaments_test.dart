import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/trading_account.dart';
import 'package:stockvirtue/data/api_client.dart';
import 'package:stockvirtue/data/auth_storage.dart';
import 'package:stockvirtue/data/models/tokens.dart';
import 'package:stockvirtue/data/models/tournament.dart';

const _id = '11111111-2222-3333-4444-555555555555';

Map<String, dynamic> _summaryJson({Map<String, dynamic>? me}) => {
  'id': _id,
  'code': 'TPL2026',
  'name': 'Trading Premier League',
  'description': null,
  'organizer': {
    'name': 'FINesse Club',
    'type': 'club',
    'city': 'Nagpur',
    'website': null,
  },
  'isPublic': false,
  'capital': 1000000,
  'startsAt': '2026-12-10T03:45:00.000Z',
  'endsAt': '2026-12-20T10:00:00.000Z',
  'joinUntil': '2026-12-12T03:45:00.000Z',
  'phase': 'live',
  'joinOpen': true,
  'participants': 40,
  'maxParticipants': 40,
  'segments': ['EQUITY', 'FNO'],
  'segmentLabels': ['Stocks (NSE, BSE)', 'Futures & options'],
  'minTrades': 3,
  'prizes': 'Certificates for the top 3',
  'cancelReason': null,
  'joined': true,
  'me': ?me,
};

class _Storage extends AuthStorage {
  _Storage() : super(const FlutterSecureStorage());

  @override
  Future<AuthTokens?> read() async => null;
}

/// Records the account header of each call; /orders answers [status].
class _Server implements HttpClientAdapter {
  final seen = <String, String?>{};
  int status = 200;
  Object body = const <Object>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions o,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    seen[o.path] = o.headers[tradingAccountHeader] as String?;
    return ResponseBody.fromString(
      jsonEncode(o.path.startsWith('/orders') ? body : const <Object>[]),
      o.path.startsWith('/orders') ? status : 200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  group('tournament models', () {
    test('reads a tournament from the list', () {
      final t = TournamentSummary.fromJson(
        _summaryJson(
          me: {
            'status': 'ACTIVE',
            'removedReason': null,
            'rank': 2,
            'returnPct': 4.25,
            'equity': 1042500,
            'trades': 5,
            'qualified': true,
            'tradesNeeded': 0,
          },
        ),
      );
      expect(t.name, 'Trading Premier League');
      expect(t.organizer.subtitle, 'Student club · Nagpur');
      expect(t.phase, TournamentPhase.live);
      expect(t.capital, 1000000);
      expect(t.isFull, isTrue);
      expect(t.inIt, isTrue);
      expect(t.me!.rank, 2);
      expect(t.me!.returnPct, 4.25);
      expect(t.startsAt.isUtc, isFalse);
    });

    test('a participant who left is not in it', () {
      final t = TournamentSummary.fromJson(
        _summaryJson(me: {'status': 'LEFT', 'returnPct': 0}),
      );
      expect(t.joined, isTrue);
      expect(t.inIt, isFalse);
    });

    test('reads the detail with its leaderboard, and a preview', () {
      final d = TournamentDetail.fromJson({
        ..._summaryJson(),
        'rules': 'Trade fairly.',
        'joinQuestion': 'Your roll number',
        'frozen': false,
        'ranked': 2,
        'leaderboard': [
          {
            'rank': 1,
            'name': 'Asha',
            'returnPct': 6.1,
            'equity': 1061000,
            'trades': 9,
            'qualified': true,
            'isYou': false,
          },
          {
            'rank': null,
            'name': 'You',
            'returnPct': -1.5,
            'equity': 985000,
            'trades': 1,
            'qualified': false,
            'isYou': true,
          },
        ],
      });
      expect(d.rules, 'Trade fairly.');
      expect(d.joinQuestion, 'Your roll number');
      expect(d.leaderboard, hasLength(2));
      expect(d.leaderboard.last.rank, isNull);
      expect(d.leaderboard.last.isYou, isTrue);
      expect(d.preview, isFalse);

      final p = TournamentDetail.fromJson(_summaryJson(), preview: true);
      expect(p.preview, isTrue);
      expect(p.leaderboard, isEmpty);
    });

    test('finds the tournament a notification is about', () {
      expect(tournamentIdOf({'tournamentId': _id}), _id);
      expect(tournamentIdOf({'kind': 'order-filled'}), isNull);
      expect(tournamentIdOf(null), isNull);
    });
  });

  group('trading account', () {
    test('only orders, portfolio and wallet calls are trading calls', () {
      expect(isTradingPath('/orders'), isTrue);
      expect(isTradingPath('/orders/abc/cancel'), isTrue);
      expect(isTradingPath('/portfolio/history'), isTrue);
      expect(isTradingPath('/wallet'), isTrue);
      expect(isTradingPath('/ordersx'), isFalse);
      expect(isTradingPath('/rooms'), isFalse);
      expect(isTradingPath('/tournaments/mine'), isFalse);
      expect(accountCacheSuffix(null), '');
      expect(accountCacheSuffix(_id), '@$_id');
    });

    late ProviderContainer container;
    late Dio dio;
    late _Server server;

    setUp(() {
      server = _Server();
      container = ProviderContainer(
        overrides: [authStorageProvider.overrideWithValue(_Storage())],
      );
      dio = container.read(apiClientProvider).dio..httpClientAdapter = server;
    });

    tearDown(() => container.dispose());

    TournamentAccount account() => TournamentAccount(
      tournamentId: _id,
      name: 'TPL',
      capital: 1000000,
      startsAt: DateTime(2026, 12, 10, 9, 15),
      endsAt: DateTime(2026, 12, 20, 15, 30),
    );

    test('sends no account header on the person’s own account', () async {
      await dio.get<Object>('/orders');
      expect(server.seen['/orders'], isNull);
    });

    test('sends the tournament on trading calls only', () async {
      container.read(tradingAccountProvider.notifier).enter(account());
      await dio.get<Object>('/orders');
      await dio.get<Object>('/portfolio');
      await dio.get<Object>('/rooms/mine');
      expect(server.seen['/orders'], _id);
      expect(server.seen['/portfolio'], _id);
      expect(server.seen['/rooms/mine'], isNull);
      expect(container.read(tradingAccountIdProvider), _id);
    });

    test('keeps a header the caller set', () async {
      container.read(tradingAccountProvider.notifier).enter(account());
      await dio.get<Object>(
        '/orders/export',
        options: Options(headers: {tradingAccountHeader: 'main'}),
      );
      expect(server.seen['/orders/export'], 'main');
    });

    test(
      'goes back to the own account when the server says it is gone',
      () async {
        container.read(tradingAccountProvider.notifier).enter(account());
        server
          ..status = 403
          ..body = {
            'statusCode': 403,
            'message': {
              'message': 'You’re not in this tournament any more.',
              'code': tournamentAccountGone,
            },
          };
        await expectLater(
          dio.get<Object>('/orders'),
          throwsA(isA<DioException>()),
        );
        expect(container.read(tradingAccountProvider), isNull);
      },
    );

    test('stays in the account when only trading is closed', () async {
      container.read(tradingAccountProvider.notifier).enter(account());
      server
        ..status = 403
        ..body = {
          'statusCode': 403,
          'message': {
            'message': 'TPL has ended. Your result is final.',
            'code': tournamentTradingClosed,
          },
        };
      await expectLater(
        dio.post<Object>('/orders', data: const <String, Object>{}),
        throwsA(isA<DioException>()),
      );
      expect(container.read(tradingAccountProvider)?.tournamentId, _id);
    });
  });
}
