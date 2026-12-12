import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stockvirtue/core/theme.dart';
import 'package:stockvirtue/features/academy/academy_bonus_tag.dart';
import 'package:stockvirtue/features/academy/learn_models.dart';
import 'package:stockvirtue/features/ads/ads_config.dart';
import 'package:stockvirtue/features/news/reader/doc_view.dart';

Map<String, dynamic> p(String text) => {
  'type': 'paragraph',
  'content': [
    {'type': 'text', 'text': text},
  ],
};

Map<String, dynamic> h(String text) => {
  'type': 'heading',
  'attrs': {'level': 2},
  'content': [
    {'type': 'text', 'text': text},
  ],
};

const Map<String, dynamic> pic = {
  'type': 'image',
  'attrs': {'src': 'https://example.com/a.webp'},
};

const Map<String, dynamic> blank = {'type': 'paragraph'};

Map<String, dynamic> doc(List<Map<String, dynamic>> blocks) => {
  'type': 'doc',
  'content': blocks,
};

Map<String, dynamic> paras(int n) => doc([for (var i = 0; i < n; i++) p('P$i')]);

void main() {
  group('in-story ads', () {
    test('one after every n paragraphs, and never last', () {
      expect(storyAdBreaks(paras(10), every: 3, max: 3), [2, 5, 8]);
      // The 9th paragraph ends the story: no ad after it.
      expect(storyAdBreaks(paras(9), every: 3, max: 3), [2, 5]);
      expect(storyAdBreaks(paras(7), every: 3, max: 3), [2, 5]);
      expect(storyAdBreaks(paras(6), every: 3, max: 3), [2]);
      expect(storyAdBreaks(paras(4), every: 3, max: 3), [2]);
      expect(storyAdBreaks(paras(3), every: 3, max: 3), isEmpty);
      expect(storyAdBreaks(paras(0), every: 3, max: 3), isEmpty);
      expect(storyAdBreaks({'type': 'doc'}, every: 3, max: 3), isEmpty);
    });

    test('stops at the most the admin allows', () {
      expect(storyAdBreaks(paras(40), every: 3, max: 3), [2, 5, 8]);
      expect(storyAdBreaks(paras(40), every: 2, max: 1), [1]);
      expect(storyAdBreaks(paras(40), every: 10, max: 3), [9, 19, 29]);
    });

    test('sits only between text: a picture passes the ad on', () {
      // The 3rd paragraph is followed by a picture: the ad goes after the
      // 4th instead, and the count starts again from there.
      final d = doc([p('a'), p('b'), p('c'), pic, p('d'), p('e'), p('f')]);
      expect(storyAdBreaks(d, every: 3, max: 3), [4]);
      // Nor straight after a picture.
      final after = doc([p('a'), p('b'), pic, p('c'), p('d')]);
      expect(storyAdBreaks(after, every: 3, max: 3), [3]);
    });

    test('may come before a heading, if a paragraph follows somewhere', () {
      expect(
        storyAdBreaks(doc([p('a'), p('b'), p('c'), h('H'), p('d')]),
            every: 3, max: 3),
        [2],
      );
      // Only a heading and a picture after it: nothing to read follows.
      expect(
        storyAdBreaks(doc([p('a'), p('b'), p('c'), h('H'), pic]),
            every: 3, max: 3),
        isEmpty,
      );
    });

    test('empty paragraphs (spacers) are not counted', () {
      final d = doc([p('a'), blank, p('b'), blank, p('c'), p('d')]);
      expect(storyAdBreaks(d, every: 3, max: 3), [4]);
    });

    testWidgets('a story part draws only its blocks', (tester) async {
      final d = paras(6);
      await tester.pumpWidget(
        ProviderScope(
          child: MaterialApp(
            theme: buildDarkTheme(),
            home: Scaffold(
              body: SingleChildScrollView(
                child: Column(
                  children: [
                    StoryDocView(doc: d, articleUrl: 'u', to: 3),
                    const Text('AD'),
                    StoryDocView(doc: d, articleUrl: 'u', from: 3),
                  ],
                ),
              ),
            ),
          ),
        ),
      );
      for (var i = 0; i < 6; i++) {
        expect(find.textContaining('P$i', findRichText: true), findsOneWidget);
      }
      final ad = tester.getTopLeft(find.text('AD')).dy;
      expect(
        tester.getTopLeft(find.textContaining('P2', findRichText: true)).dy,
        lessThan(ad),
      );
      expect(
        tester.getTopLeft(find.textContaining('P3', findRichText: true)).dy,
        greaterThan(ad),
      );
    });

    test('the app reads the spacing, with defaults for an older server', () {
      final c = AdsConfig.fromJson({
        'enabled': true,
        'places': {'story_inline': 'native'},
        'storyEvery': 5,
        'storyMax': 2,
      });
      expect(c.formatFor('story_inline'), AdFormat.native);
      expect(c.storyEvery, 5);
      expect(c.storyMax, 2);
      final old = AdsConfig.fromJson({'enabled': true, 'places': {}});
      expect(old.formatFor('story_inline'), AdFormat.off);
      expect(old.storyEvery, 3);
      expect(old.storyMax, 3);
      final bad = AdsConfig.fromJson({'storyEvery': 0, 'storyMax': 'x'});
      expect(bad.storyEvery, 3);
      expect(bad.storyMax, 3);
    });
  });

  group('Academy bonus tag', () {
    const lessons = ['l1', 'l2'];

    test('on offer while some lesson has not earned its bonus', () {
      expect(academyBonusWaiting(const AcademyBonuses(offer: 10000), lessons),
          isTrue);
      expect(
        academyBonusWaiting(
          const AcademyBonuses(
            offer: 10000,
            earned: {'l1': (amount: 10000, claimed: true)},
          ),
          lessons,
        ),
        isTrue,
      );
    });

    test('gone once every lesson has earned and claimed it', () {
      expect(
        academyBonusWaiting(
          const AcademyBonuses(
            offer: 10000,
            earned: {
              'l1': (amount: 10000, claimed: true),
              'l2': (amount: 10000, claimed: true),
            },
          ),
          lessons,
        ),
        isFalse,
      );
    });

    test('bonuses off: only one left to claim shows it', () {
      expect(academyBonusWaiting(const AcademyBonuses(), lessons), isFalse);
      expect(
        academyBonusWaiting(
          const AcademyBonuses(
            earned: {'l2': (amount: 5000, claimed: false)},
          ),
          lessons,
        ),
        isTrue,
      );
    });
  });
}
