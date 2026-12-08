// W7-M (M7.7): tolerant parsing of the new privacy fields, and the
// notice_required body. Local only.
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/notice_events.dart';
import 'package:stockvirtue/data/models/user.dart';
import 'package:stockvirtue/features/privacy/privacy_repository.dart';

import 'fakes.dart';

void main() {
  group('AppUser.fromJson', () {
    test('a server with no privacy block: nothing to ask, analytics asked afresh',
        () {
      final u = AppUser.fromJson(userJson(null));
      expect(u.needsPrivacyNotice, isFalse);
      expect(u.analyticsConsent, isFalse);
      expect(u.acceptedNoticeVersion, isNull);
      expect(u.currentNoticeVersion, isNull);
      expect(u.noticeUpdatedAt, isNull);
      expect(u.noticeChangeSummary, isNull);
      expect(u.analyticsReask, isTrue);
    });

    test('a 1.4.0-era privacy block (no W7 fields): analyticsReask defaults to true',
        () {
      final u = AppUser.fromJson(userJson({
        'noticeVersion': '2026-11',
        'currentNoticeVersion': '2026-12',
        'noticeAcceptedAt': '2026-11-03T05:00:00.000Z',
        'needsNotice': true,
        'adultConfirmed': true,
        'analytics': true,
      }));
      expect(u.needsPrivacyNotice, isTrue);
      expect(u.analyticsConsent, isTrue);
      expect(u.acceptedNoticeVersion, '2026-11');
      expect(u.currentNoticeVersion, '2026-12');
      expect(u.noticeUpdatedAt, isNull);
      expect(u.noticeChangeSummary, isNull);
      expect(u.analyticsReask, isTrue);
    });

    test('the W7 block, as the harness sends it after a material change', () {
      final u = AppUser.fromJson(userJson(privacyBlock(analytics: true)));
      expect(u.needsPrivacyNotice, isTrue);
      expect(u.analyticsConsent, isTrue);
      expect(u.acceptedNoticeVersion, '2026-11');
      expect(u.currentNoticeVersion, '2026-11-05');
      expect(u.noticeUpdatedAt, DateTime.utc(2026, 11, 5, 7, 27, 16, 483));
      expect(u.noticeChangeSummary?.en, enSummary);
      expect(u.noticeChangeSummary?.hi, hiSummary);
      expect(u.analyticsReask, isFalse);
    });

    test('the seed notice (never announced): summary null, never accepted', () {
      // GET /auth/me for an account that never accepted (harness, 5 Nov).
      final u = AppUser.fromJson(userJson({
        'noticeVersion': null,
        'currentNoticeVersion': '2026-11',
        'noticeAcceptedAt': null,
        'needsNotice': true,
        'adultConfirmed': false,
        'analytics': false,
        'noticeUpdatedAt': '2026-11-02T18:30:00.000Z',
        'noticeChangeSummary': null,
        'analyticsReask': true,
      }));
      expect(u.needsPrivacyNotice, isTrue);
      expect(u.acceptedNoticeVersion, isNull);
      expect(u.currentNoticeVersion, '2026-11');
      expect(u.noticeChangeSummary, isNull);
      expect(u.analyticsReask, isTrue);
    });

    test('wrong types are ignored, never thrown', () {
      final u = AppUser.fromJson(userJson({
        'noticeVersion': 42,
        'currentNoticeVersion': '',
        'needsNotice': 'yes',
        'analytics': 1,
        'noticeUpdatedAt': 'not a date',
        'noticeChangeSummary': 'changed',
        'analyticsReask': 'no',
      }));
      expect(u.acceptedNoticeVersion, isNull);
      expect(u.currentNoticeVersion, isNull);
      expect(u.needsPrivacyNotice, isFalse);
      expect(u.analyticsConsent, isFalse);
      expect(u.noticeUpdatedAt, isNull);
      expect(u.noticeChangeSummary, isNull);
      expect(u.analyticsReask, isTrue);
      expect(
        NoticeChangeSummary.fromJson({'en': '  ', 'hi': null}),
        isNull,
      );
    });

    test('withNotice replaces every notice field, nulls included; copyWith keeps them',
        () {
      final u = AppUser.fromJson(userJson(privacyBlock(analytics: true)));
      final kept = u.copyWith(displayName: 'New name');
      expect(kept.currentNoticeVersion, '2026-11-05');
      expect(kept.noticeChangeSummary?.en, enSummary);
      expect(kept.analyticsReask, isFalse);

      final accepted = u.withNotice(NoticeState.fromJson({
        'noticeVersion': '2026-11-05',
        'currentNoticeVersion': '2026-11-05',
        'needsNotice': false,
        'analytics': true,
        'noticeChangeSummary': null,
        'analyticsReask': false,
      }));
      expect(accepted.needsPrivacyNotice, isFalse);
      expect(accepted.acceptedNoticeVersion, '2026-11-05');
      expect(accepted.noticeChangeSummary, isNull);
      expect(accepted.noticeUpdatedAt, isNull);
      expect(accepted.displayName, u.displayName);
      expect(accepted.id, u.id);
    });
  });

  group('PrivacyInfo / PrivacyStatus', () {
    test('GET /v1/privacy with the W7 fields', () {
      final info = PrivacyInfo.fromJson(publicPrivacy(
        version: '2026-11-05',
        updatedAt: '2026-11-05T07:27:16.483Z',
        summary: {'en': enSummary, 'hi': hiSummary},
      ));
      expect(info.noticeVersion, '2026-11-05');
      expect(info.noticeUpdatedAt, DateTime.utc(2026, 11, 5, 7, 27, 16, 483));
      expect(info.noticeChangeSummary?.hi, hiSummary);
      expect(info.officerName, 'Ravi Menon');
    });

    test('an older GET /v1/privacy: no version means none (never a constant)',
        () {
      final info = PrivacyInfo.fromJson({'legalName': 'Vamigo Media (OPC) Pvt. Ltd.'});
      expect(info.noticeVersion, isNull);
      expect(info.noticeUpdatedAt, isNull);
      expect(info.noticeChangeSummary, isNull);
      expect(info.officerEmail, 'support@stockvirtue.com');
    });

    test('the consent answer carries the whole notice state', () {
      final s = PrivacyStatus.fromJson(privacyMe(privacyBlock(
        accepted: '2026-11-05',
        current: '2026-11-05',
        analytics: true,
      )));
      expect(s.needsNotice, isFalse);
      expect(s.analytics, isTrue);
      expect(s.notice.acceptedVersion, '2026-11-05');
      expect(s.notice.currentVersion, '2026-11-05');
      expect(s.notice.analyticsReask, isFalse);
      expect(s.info.responseDays, 30);
    });
  });

  group('notice_required', () {
    test('the AllExceptionsFilter body (message.code)', () {
      final r = noticeRequiredIn(403, noticeRequired('2026-11-05'));
      expect(r, isNotNull);
      expect(r!.currentNoticeVersion, '2026-11-05');
      expect(errorBodyCode(noticeRequired('x')), 'notice_required');
    });

    test('a bare {code}, and the body as text', () {
      expect(noticeRequiredIn(403, {'code': 'notice_required'}), isNotNull);
      expect(
        noticeRequiredIn(
          403,
          '{"statusCode":403,"message":{"code":"notice_required","currentNoticeVersion":"2027-03"}}',
        )?.currentNoticeVersion,
        '2027-03',
      );
    });

    test('anything else is not it', () {
      expect(noticeRequiredIn(401, noticeRequired('x')), isNull);
      expect(noticeRequiredIn(403, {'message': 'Forbidden'}), isNull);
      expect(
        noticeRequiredIn(403, errorBody(403, 'No', 'not_allowed')),
        isNull,
      );
      expect(noticeRequiredIn(403, null), isNull);
      expect(noticeRequiredIn(403, 'Forbidden'), isNull);
      expect(errorBodyCode(outdated('2026-11-05')), 'notice_outdated');
    });
  });
}
