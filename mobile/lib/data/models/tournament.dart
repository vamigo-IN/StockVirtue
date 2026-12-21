/// Hosted tournaments: competitions an approved organizer (a college club,
/// a company) runs from stockvirtue.com/organizer. Each participant trades
/// in a separate account holding the tournament's capital; the leaderboard
/// ranks them by return.
library;

double _num(Object? v) => v is num ? v.toDouble() : 0;

int _int(Object? v) => v is num ? v.toInt() : 0;

int? _intOrNull(Object? v) => v is num ? v.toInt() : null;

String? _str(Object? v) => v is String && v.trim().isNotEmpty ? v : null;

DateTime _date(Object? v) =>
    (v is String ? DateTime.tryParse(v)?.toLocal() : null) ?? DateTime.now();

List<String> _strings(Object? v) =>
    v is List ? v.whereType<String>().toList() : const [];

/// The tournament a notification is about (its start or results, or a fill
/// in its account), from the notification's data.
String? tournamentIdOf(Map<String, dynamic>? data) {
  final id = data?['tournamentId'];
  return id is String && id.isNotEmpty ? id : null;
}

/// Where a tournament is in its life.
enum TournamentPhase { upcoming, live, ended, cancelled }

TournamentPhase _phase(Object? v) => switch (v) {
  'live' => TournamentPhase.live,
  'ended' => TournamentPhase.ended,
  'cancelled' => TournamentPhase.cancelled,
  _ => TournamentPhase.upcoming,
};

class TournamentOrganizer {
  const TournamentOrganizer({
    required this.name,
    this.type,
    this.city,
    this.website,
    this.logoUrl,
  });

  final String name;

  /// college, club, company, community or other.
  final String? type;
  final String? city;
  final String? website;

  /// Their logo, when they added one.
  final String? logoUrl;

  factory TournamentOrganizer.fromJson(Map<String, dynamic> j) =>
      TournamentOrganizer(
        name: _str(j['name']) ?? 'Organizer',
        type: _str(j['type']),
        city: _str(j['city']),
        website: _str(j['website']),
        logoUrl: j['logo'] is Map ? _str((j['logo'] as Map)['url']) : null,
      );

  /// "Student club · Nagpur".
  String get subtitle {
    final kind = switch (type) {
      'college' => 'College',
      'club' => 'Student club',
      'company' => 'Company',
      'community' => 'Trading community',
      _ => null,
    };
    return [kind, city].whereType<String>().join(' · ');
  }
}

/// Where the person stands in a tournament they joined.
class TournamentStanding {
  const TournamentStanding({
    required this.status,
    this.removedReason,
    this.rank,
    required this.returnPct,
    required this.equity,
    required this.trades,
    required this.qualified,
    required this.tradesNeeded,
  });

  /// ACTIVE, LEFT or REMOVED.
  final String status;
  final String? removedReason;

  /// Null until they qualify (made the minimum number of trades).
  final int? rank;
  final double returnPct;
  final double equity;
  final int trades;
  final bool qualified;
  final int tradesNeeded;

  bool get active => status == 'ACTIVE';

  static TournamentStanding? tryParse(Object? v) {
    if (v is! Map) return null;
    final j = Map<String, dynamic>.from(v);
    return TournamentStanding(
      status: _str(j['status']) ?? 'ACTIVE',
      removedReason: _str(j['removedReason']),
      rank: _intOrNull(j['rank']),
      returnPct: _num(j['returnPct']),
      equity: _num(j['equity']),
      trades: _int(j['trades']),
      qualified: j['qualified'] == true,
      tradesNeeded: _int(j['tradesNeeded']),
    );
  }
}

/// The person's certificate from a tournament that ended. Anyone with its
/// code can check it on the website, where its QR code leads.
class TournamentCertificate {
  const TournamentCertificate({
    required this.code,
    required this.url,
    this.name,
    required this.nameChangesLeft,
    required this.winner,
    this.rank,
    required this.ranked,
    required this.returnPct,
    required this.trades,
    required this.issuedAt,
  });

  /// "7K2M-9QXR-4TWA".
  final String code;

  /// Its page on the website.
  final String url;

  /// The name on it; null until the person gives one.
  final String? name;
  final int nameChangesLeft;

  /// One of the first three: the gold design.
  final bool winner;

  /// Null when they made too few trades to be ranked.
  final int? rank;

  /// How many were ranked.
  final int ranked;
  final double returnPct;
  final int trades;
  final DateTime issuedAt;

  static TournamentCertificate? tryParse(Object? v) {
    if (v is! Map) return null;
    final code = _str(v['code']);
    final url = _str(v['url']);
    if (code == null || url == null) return null;
    final rank = _intOrNull(v['rank']);
    return TournamentCertificate(
      code: code,
      url: url,
      name: _str(v['name']),
      nameChangesLeft: _int(v['nameChangesLeft']),
      winner: rank != null && _winners.contains(v['award']),
      rank: rank,
      ranked: _int(v['ranked']),
      returnPct: _num(v['returnPct']),
      trades: _int(v['trades']),
      issuedAt: _date(v['issuedAt']),
    );
  }

  static const _winners = {'first', 'second', 'third'};
}

/// A tournament as the lists show it.
class TournamentSummary {
  const TournamentSummary({
    required this.id,
    this.code,
    required this.name,
    this.description,
    required this.organizer,
    required this.isPublic,
    required this.capital,
    required this.startsAt,
    required this.endsAt,
    required this.joinUntil,
    required this.phase,
    required this.joinOpen,
    required this.participants,
    this.maxParticipants,
    this.segments = const [],
    this.segmentLabels = const [],
    this.minTrades = 0,
    this.prizes,
    this.showStandings = false,
    this.finalized = false,
    this.cancelReason,
    required this.joined,
    this.me,
  });

  final String id;

  /// The joining code, when the person may see it.
  final String? code;
  final String name;
  final String? description;
  final TournamentOrganizer organizer;
  final bool isPublic;

  /// The starting capital, in rupees.
  final double capital;
  final DateTime startsAt;
  final DateTime endsAt;
  final DateTime joinUntil;
  final TournamentPhase phase;
  final bool joinOpen;
  final int participants;

  /// 0 or null: no limit.
  final int? maxParticipants;
  final List<String> segments;
  final List<String> segmentLabels;
  final int minTrades;
  final String? prizes;

  /// The organizer shows the standings on the website.
  final bool showStandings;

  /// It ended and the results are in, with everyone's certificate.
  final bool finalized;
  final String? cancelReason;
  final bool joined;

  /// Where the person stands (the "mine" list and the detail).
  final TournamentStanding? me;

  /// Joined and still in it (not left or removed).
  bool get inIt => joined && (me == null || me!.active);

  /// The person has a certificate from it.
  bool get hasCertificate => finalized && inIt;

  bool get isFull =>
      (maxParticipants ?? 0) > 0 && participants >= maxParticipants!;

  factory TournamentSummary.fromJson(Map<String, dynamic> j) =>
      TournamentSummary(
        id: j['id'] as String,
        code: _str(j['code']),
        name: _str(j['name']) ?? 'Tournament',
        description: _str(j['description']),
        organizer: j['organizer'] is Map
            ? TournamentOrganizer.fromJson(
                Map<String, dynamic>.from(j['organizer'] as Map),
              )
            : const TournamentOrganizer(name: 'Organizer'),
        isPublic: j['isPublic'] == true,
        capital: _num(j['capital']),
        startsAt: _date(j['startsAt']),
        endsAt: _date(j['endsAt']),
        joinUntil: _date(j['joinUntil']),
        phase: _phase(j['phase']),
        joinOpen: j['joinOpen'] == true,
        participants: _int(j['participants']),
        maxParticipants: _intOrNull(j['maxParticipants']),
        segments: _strings(j['segments']),
        segmentLabels: _strings(j['segmentLabels']),
        minTrades: _int(j['minTrades']),
        prizes: _str(j['prizes']),
        showStandings: j['showStandings'] == true,
        finalized: j['finalized'] == true,
        cancelReason: _str(j['cancelReason']),
        joined: j['joined'] == true,
        me: TournamentStanding.tryParse(j['me']),
      );
}

/// One row of a tournament's leaderboard.
class TournamentRow {
  const TournamentRow({
    this.rank,
    required this.name,
    required this.returnPct,
    required this.equity,
    required this.trades,
    required this.qualified,
    required this.isYou,
  });

  final int? rank;
  final String name;
  final double returnPct;
  final double equity;
  final int trades;
  final bool qualified;
  final bool isYou;

  factory TournamentRow.fromJson(Map<String, dynamic> j) => TournamentRow(
    rank: _intOrNull(j['rank']),
    name: _str(j['name']) ?? 'Trader',
    returnPct: _num(j['returnPct']),
    equity: _num(j['equity']),
    trades: _int(j['trades']),
    qualified: j['qualified'] == true,
    isYou: j['isYou'] == true,
  );
}

/// A tournament with its rules and leaderboard. A preview found by its code
/// has the rules but no leaderboard.
class TournamentDetail {
  const TournamentDetail({
    required this.summary,
    this.rules,
    this.joinQuestion,
    this.frozen = false,
    this.ranked = 0,
    this.leaderboard = const [],
    this.me,
    this.certificate,
    this.webUrl,
    this.preview = false,
  });

  final TournamentSummary summary;
  final String? rules;

  /// The organizer's question to answer when joining (a roll number, say).
  final String? joinQuestion;

  /// The final standings (the tournament ended and was settled).
  final bool frozen;

  /// How many participants have a rank.
  final int ranked;
  final List<TournamentRow> leaderboard;
  final TournamentStanding? me;

  /// The person's certificate, once the results are in.
  final TournamentCertificate? certificate;

  /// Its page on the website, while that shows the standings.
  final String? webUrl;

  /// Found by its code: no leaderboard yet.
  final bool preview;

  factory TournamentDetail.fromJson(
    Map<String, dynamic> j, {
    bool preview = false,
  }) => TournamentDetail(
    summary: TournamentSummary.fromJson(j),
    rules: _str(j['rules']),
    joinQuestion: _str(j['joinQuestion']),
    frozen: j['frozen'] == true,
    ranked: _int(j['ranked']),
    leaderboard: [
      for (final r in (j['leaderboard'] as List?) ?? const [])
        if (r is Map) TournamentRow.fromJson(Map<String, dynamic>.from(r)),
    ],
    me: TournamentStanding.tryParse(j['me']),
    certificate: TournamentCertificate.tryParse(j['certificate']),
    webUrl: _str(j['webUrl']),
    preview: preview,
  );
}
