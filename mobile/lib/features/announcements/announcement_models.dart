import 'package:flutter/foundation.dart';

import '../academy/bonus_quiz_models.dart' show clockOffset;

/// The look the admin picked for an announcement.
enum AnnouncementTone { info, success, warning, promo }

AnnouncementTone _tone(Object? v) => switch (v) {
  'success' => AnnouncementTone.success,
  'warning' => AnnouncementTone.warning,
  'promo' => AnnouncementTone.promo,
  _ => AnnouncementTone.info,
};

/// The in-app screens an announcement's button can open, by the server's
/// ids (the admin console's list: announcements.config.ts APP_SCREENS).
const kAnnouncementScreens = {
  'academy',
  'ipo',
  'leaderboard',
  'rooms',
  'news',
  'notifications',
  'achievements',
  'search',
};

/// An announcement's button: an in-app [screen] or an https [url].
@immutable
class AnnouncementButton {
  const AnnouncementButton({required this.label, this.screen, this.url});

  final String label;

  /// One of [kAnnouncementScreens]; null when [url] is set.
  final String? screen;

  /// https only.
  final Uri? url;

  /// Null for no button, and for a screen this version of the app doesn't
  /// have (sent by a newer server): better no button than a dead one.
  static AnnouncementButton? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final label = raw['label'];
    if (label is! String || label.trim().isEmpty) return null;
    final screen = raw['screen'];
    if (screen is String && kAnnouncementScreens.contains(screen)) {
      return AnnouncementButton(label: label.trim(), screen: screen);
    }
    final link = raw['url'];
    final url = link is String ? Uri.tryParse(link) : null;
    if (url != null && url.scheme == 'https' && url.host.isNotEmpty) {
      return AnnouncementButton(label: label.trim(), url: url);
    }
    return null;
  }
}

/// A public announcement for the Home banner (the admin console's
/// Announcements page).
@immutable
class Announcement {
  const Announcement({
    required this.id,
    required this.version,
    required this.title,
    this.body = '',
    this.tone = AnnouncementTone.info,
    this.button,
    this.dismissible = true,
    this.endsAt,
  });

  static Announcement? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final id = raw['id'];
    final title = raw['title'];
    if (id is! String || id.isEmpty) return null;
    if (title is! String || title.trim().isEmpty) return null;
    final version = raw['version'];
    final body = raw['body'];
    final ends = raw['endsAt'];
    return Announcement(
      id: id,
      version: version is num ? version.toInt() : 1,
      title: title.trim(),
      body: body is String ? body.trim() : '',
      tone: _tone(raw['tone']),
      button: AnnouncementButton.fromJson(raw['button']),
      dismissible: raw['dismissible'] != false,
      endsAt: ends is String ? DateTime.tryParse(ends) : null,
    );
  }

  final String id;

  /// Raised when the admin asks to show a change again.
  final int version;
  final String title;

  /// May be empty: a one-line announcement.
  final String body;
  final AnnouncementTone tone;
  final AnnouncementButton? button;

  /// False: no close button (for what everyone must see).
  final bool dismissible;

  /// By the server's clock; null: until the admin takes it down.
  final DateTime? endsAt;

  /// What closing it remembers: a new version shows again.
  String get dismissKey => 'a:$id:$version';
}

/// GET /app/announcements: the live announcements, in order, and whether
/// the banner shows the current bonus quiz.
@immutable
class HomeAnnouncements {
  const HomeAnnouncements({
    this.items = const [],
    this.showBonusQuiz = true,
    this.offset = Duration.zero,
  });

  factory HomeAnnouncements.fromJson(Map<dynamic, dynamic> j) =>
      HomeAnnouncements(
        items: [
          for (final raw in (j['announcements'] as List? ?? const []))
            ?Announcement.fromJson(raw),
        ],
        showBonusQuiz: j['showBonusQuiz'] != false,
        offset: clockOffset(j['serverNow']),
      );

  /// A server from before announcements: none, and the quiz as usual.
  static const none = HomeAnnouncements();

  final List<Announcement> items;
  final bool showBonusQuiz;

  /// How far the server's clock is ahead of this phone's (clockOffset).
  final Duration offset;
}
