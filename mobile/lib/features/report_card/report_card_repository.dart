import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/api_client.dart';
import '../../data/models/report_card.dart';

/// A week's report card by its Saturday ("2026-12-19"), or for null the week
/// the server picks: the last one that is over. Always of the person's own
/// account, even while they trade in a tournament's.
final reportCardProvider = FutureProvider.autoDispose
    .family<ReportCard, String?>((ref, week) async {
      final res = await ref
          .watch(apiClientProvider)
          .dio
          .get<Map<String, dynamic>>(
            '/report-card',
            queryParameters: {'week': ?week},
          );
      return ReportCard.fromJson(res.data!);
    });
