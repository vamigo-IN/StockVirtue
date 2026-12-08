// W7-M (M7.7): the harness API's real answers (saved by
// checks/W7/m77/live/run.sh against :3999, gate off), parsed with the app's
// own models. Skips when the saved answers aren't there. Local only: never
// staged or committed.
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stockvirtue/core/error_mapper.dart';
import 'package:stockvirtue/core/notice_events.dart';
import 'package:stockvirtue/data/models/tokens.dart';
import 'package:stockvirtue/data/models/user.dart';
import 'package:stockvirtue/features/auth/auth_controller.dart';
import 'package:stockvirtue/features/privacy/privacy_repository.dart';
import 'package:stockvirtue/features/privacy/screens/privacy_notice_screen.dart';

const _live =
    'C:/Users/t20in/AppData/Local/Temp/claude/73a54db374b10e14/ad19e199-2259-45e9-a5ff-71dec2734645/scratchpad/redesign/checks/W7/m77/live/';

Map<String, dynamic> _json(String name) =>
    jsonDecode(File('$_live$name.json').readAsStringSync())
        as Map<String, dynamic>;

int _status(String name) =>
    int.parse(File('$_live$name.status').readAsStringSync().trim());

DioException _error(String name) {
  final o = RequestOptions(path: '/v1/privacy/me/consent');
  return DioException(
    requestOptions: o,
    type: DioExceptionType.badResponse,
    response: Response<Object>(
      requestOptions: o,
      statusCode: _status(name),
      data: _json(name),
    ),
  );
}

void main() {
  final skip = !File('${_live}current.txt').existsSync();
  final current = skip ? '' : File('${_live}current.txt').readAsStringSync().trim();

  test('GET /v1/privacy: the version, the date, no summary for the seed',
      skip: skip, () {
    final info = PrivacyInfo.fromJson(_json('public'));
    expect(info.noticeVersion, current);
    expect(info.noticeUpdatedAt, isNotNull);
    expect(info.noticeChangeSummary, isNull);
  });

  test('a never-accepted account: first-time mode, box unticked, no prefill',
      skip: skip, () {
    final user = AppUser.fromJson(_json('me-a-never'));
    expect(user.needsPrivacyNotice, isTrue);
    expect(user.acceptedNoticeVersion, isNull);
    expect(user.currentNoticeVersion, current);
    expect(user.analyticsReask, isTrue);
    final setup = NoticeSetup.of(user);
    expect(setup.mode, NoticeMode.firstTime);
    expect(setup.version, current);
    expect(setup.prefilled, isFalse);
    expect(setup.analyticsStart, isFalse);

    final status = PrivacyStatus.fromJson(_json('privacy-me-a-never'));
    expect(status.needsNotice, isTrue);
    expect(status.notice.currentVersion, current);
    expect(status.notice.analyticsReask, isTrue);
    expect(status.info.noticeVersion, current);
  });

  test('both 409s are notice_outdated, shown in the server\'s words',
      skip: skip, () {
    for (final name in ['consent-a-prefilled-reask', 'consent-a-old']) {
      final e = _error(name);
      expect(isNoticeOutdated(e), isTrue, reason: name);
      expect(apiErrorCode(e), 'notice_outdated');
      expect(
        friendlyError(e),
        'Our privacy notice has just changed. Please read the new one and accept it again.',
      );
      expect(noticeRequiredIn(_status(name), _json(name)), isNull);
    }
  });

  test('the consent answers follow the analytics rule', skip: skip, () {
    bool analytics(String name) {
      expect(_status(name), 200, reason: name);
      final s = PrivacyStatus.fromJson(_json(name));
      expect(s.needsNotice, isFalse, reason: name);
      expect(s.notice.acceptedVersion, current, reason: name);
      expect(s.notice.analyticsReask, isFalse, reason: name);
      return s.analytics;
    }

    expect(analytics('consent-a-first'), isTrue, reason: 'ticked: a grant');
    expect(analytics('consent-a-140'), isTrue,
        reason: "1.4.0's unticked box decides nothing");
    expect(analytics('consent-a-kept'), isTrue, reason: 'left as shown');
    expect(analytics('consent-a-withdraw'), isFalse,
        reason: 'unticked by the person: a withdrawal');
    expect(PrivacyStatus.fromJson(_json('privacy-me-a-after')).analytics, isFalse);
  });

  test('after accepting: no gate, and the choice now carries over', skip: skip,
      () {
    final user = AppUser.fromJson(_json('me-a-accepted'));
    expect(user.needsPrivacyNotice, isFalse);
    expect(user.acceptedNoticeVersion, current);
    expect(user.analyticsReask, isFalse);
    expect(user.analyticsConsent, isTrue);
  });

  test('the sign-in answers carry the same privacy block', skip: skip, () {
    final login = _json('login-a');
    expect(AuthTokens.fromJson(login).accessToken, isNotEmpty);
    final user = AppUser.fromJson(login['user'] as Map<String, dynamic>);
    expect(user.needsPrivacyNotice, isFalse);
    expect(user.analyticsConsent, isFalse);
    expect(user.analyticsReask, isFalse);

    final signedUp =
        AppUser.fromJson(_json('verify-b')['user'] as Map<String, dynamic>);
    expect(signedUp.needsPrivacyNotice, isFalse,
        reason: "1.4.1's sign-up agreement recorded the current version");
    expect(signedUp.acceptedNoticeVersion, current);
  });
}
