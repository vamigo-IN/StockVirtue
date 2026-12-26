/// Live blogs as the app reads them from /api/v1/news/live: running
/// coverage of one subject (Gold & Silver, the markets) told in short
/// updates, newest first, under a headline, a summary and key points that
/// the newsroom keeps current. Parsing is lenient, like news_models.dart: a
/// missing or unexpected field becomes null or empty rather than an
/// exception, so a newer backend never breaks an older app.
library;

import '../../../core/config.dart';
import '../news_models.dart';

/// The `kind` of a live blog's push (its data: slug, liveBlogId, campaignId).
const liveBlogKind = 'live_blog';

/// A live blog's page on the website; with [updateId], that update's place
/// on it (for sharing).
String liveBlogUrl(String slug, [String? updateId]) =>
    '$kWebsiteUrl/news/live/$slug${updateId == null ? '' : '#update-$updateId'}';

String? _str(Object? v) => v is String && v.trim().isNotEmpty ? v : null;
int? _int(Object? v) => v is num ? v.toInt() : null;
DateTime? _date(Object? v) => v is String ? DateTime.tryParse(v) : null;
List<Map<String, dynamic>> _maps(Object? v) => v is List
    ? v.whereType<Map>().map((m) => m.cast<String, dynamic>()).toList()
    : const [];
List<String> _texts(Object? v) => v is List
    ? [
        for (final s in v)
          if (s is String && s.trim().isNotEmpty) s.trim(),
      ]
    : const [];

/// A live blog in a list (the "Live now" strips), and the head of a whole
/// one.
class LiveCard {
  const LiveCard({
    required this.id,
    required this.slug,
    required this.title,
    this.summary = '',
    this.keyPoints = const [],
    this.isLive = false,
    this.isFeatured = false,
    this.startsAt,
    this.endsAt,
    this.lastUpdateAt,
    this.revision = 0,
    this.category,
    this.image,
    this.updateCount,
    this.latest,
    this.latestAt,
  });

  final String id;
  final String slug;
  final String title;
  final String summary;

  /// The newsroom's summary of where things stand, at the very top.
  final List<String> keyPoints;

  /// Running when it was fetched: published and not past its end.
  final bool isLive;

  /// Staff put it in the News screen's "Live now" strip.
  final bool isFeatured;
  final DateTime? startsAt;

  /// While it runs, when it is due to end (null: no end set); once it is
  /// over, when it ended.
  final DateTime? endsAt;

  /// Its newest update (its start before the first one).
  final DateTime? lastUpdateAt;

  /// Goes up with every change readers can see.
  final int revision;
  final NewsCategoryRef? category;
  final NewsImage? image;

  /// Updates readers can see (in lists only).
  final int? updateCount;

  /// The newest written update's headline or first words (in lists only).
  final String? latest;
  final DateTime? latestAt;

  /// Running right now: a list fetched a while ago may hold a live blog that
  /// has reached its end since.
  bool get isRunning =>
      isLive && (endsAt == null || endsAt!.isAfter(DateTime.now()));

  static LiveCard? fromJson(Object? json) {
    if (json is! Map) return null;
    final id = _str(json['id']);
    final slug = _str(json['slug']);
    final title = _str(json['title']);
    if (id == null || slug == null || title == null) return null;
    final latest = json['latest'];
    return LiveCard(
      id: id,
      slug: slug,
      title: title,
      summary: _str(json['summary']) ?? '',
      keyPoints: _texts(json['keyPoints']),
      isLive: json['isLive'] == true,
      isFeatured: json['isFeatured'] == true,
      startsAt: _date(json['startsAt']),
      endsAt: _date(json['endsAt']),
      lastUpdateAt: _date(json['lastUpdateAt']),
      revision: _int(json['revision']) ?? 0,
      category: NewsCategoryRef.fromJson(json['category']),
      image: NewsImage.fromJson(json['image']),
      updateCount: _int(json['updateCount']),
      latest: latest is Map ? _str(latest['text']) : null,
      latestAt: latest is Map ? _date(latest['publishedAt']) : null,
    );
  }

  static List<LiveCard> listFrom(Object? json) => [
    for (final m in _maps(json)) ?LiveCard.fromJson(m),
  ];
}

enum LiveUpdateKind {
  /// Written in the live blog: text, pictures, charts, prices.
  post,

  /// One of the newsroom's stories, added to the live blog.
  story,
}

/// One update of a live blog.
class LiveUpdate {
  const LiveUpdate({
    required this.id,
    required this.kind,
    this.title,
    this.isPinned = false,
    this.publishedAt,
    this.editedAt,
    this.doc,
    this.docVersion = 1,
    this.story,
  });

  final String id;
  final LiveUpdateKind kind;

  /// A written update's own headline (optional).
  final String? title;

  /// Kept at the top, above the timeline.
  final bool isPinned;
  final DateTime? publishedAt;

  /// When it was changed noticeably after it went out; else null.
  final DateTime? editedAt;

  /// A written update's text, as a story's document (null if the server
  /// couldn't build it).
  final Map<String, dynamic>? doc;
  final int docVersion;

  /// The story a story update brings in.
  final NewsCard? story;

  static LiveUpdate? fromJson(Object? json) {
    if (json is! Map) return null;
    final id = _str(json['id']);
    if (id == null) return null;
    final story = NewsCard.fromJson(json['story']);
    final isStory = json['kind'] == 'STORY';
    // A story update whose story can't be read is left out.
    if (isStory && story == null) return null;
    final doc = json['doc'];
    return LiveUpdate(
      id: id,
      kind: isStory ? LiveUpdateKind.story : LiveUpdateKind.post,
      title: _str(json['title']),
      isPinned: json['isPinned'] == true,
      publishedAt: _date(json['publishedAt']),
      editedAt: _date(json['editedAt']),
      doc: doc is Map ? doc.cast<String, dynamic>() : null,
      docVersion: _int(json['docVersion']) ?? 1,
      story: isStory ? story : null,
    );
  }

  static List<LiveUpdate> listFrom(Object? json) => [
    for (final m in _maps(json)) ?LiveUpdate.fromJson(m),
  ];
}

/// A whole live blog: its head and its newest updates (the pinned ones
/// apart), or, asked with `before`, the next older page of updates.
class LiveBlog {
  const LiveBlog({
    required this.card,
    this.parentCategory,
    this.author,
    this.updateCount,
    this.pinned = const [],
    this.updates = const [],
    this.hasMore = false,
    this.nextBefore,
  });

  final LiveCard card;

  /// The section above its category, if any (Markets › Gold & Silver).
  final NewsCategoryRef? parentCategory;

  /// The byline; null for the newsroom.
  final NewsAuthorRef? author;

  /// Every update readers can see (null on an older page).
  final int? updateCount;
  final List<LiveUpdate> pinned;
  final List<LiveUpdate> updates;

  /// Older updates remain beyond [updates].
  final bool hasMore;

  /// Sent as `before` for the next older page.
  final String? nextBefore;

  static LiveBlog fromJson(Map<String, dynamic> json) {
    final card = LiveCard.fromJson(json);
    if (card == null) throw const FormatException('Not a live blog');
    final category = json['category'];
    return LiveBlog(
      card: card,
      parentCategory: category is Map
          ? NewsCategoryRef.fromJson(category['parent'])
          : null,
      author: NewsAuthorRef.fromJson(json['author']),
      updateCount: _int(json['updateCount']),
      pinned: LiveUpdate.listFrom(json['pinned']),
      updates: LiveUpdate.listFrom(json['updates']),
      hasMore: json['hasMore'] == true,
      nextBefore: _str(json['nextBefore']),
    );
  }
}

/// What an open live blog asks every half minute: has anything changed,
/// and is it still running.
class LiveRevision {
  const LiveRevision({required this.revision, required this.isLive});

  final int revision;
  final bool isLive;

  static LiveRevision fromJson(Map<String, dynamic> json) => LiveRevision(
    revision: _int(json['revision']) ?? 0,
    isLive: json['isLive'] == true,
  );
}
