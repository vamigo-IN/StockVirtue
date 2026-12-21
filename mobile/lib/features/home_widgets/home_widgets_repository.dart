import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/api_client.dart';

/// The pass this phone's home-screen widgets fetch with.
typedef WidgetPass = ({String token, DateTime expiresAt});

class HomeWidgetsRepository {
  HomeWidgetsRepository(this._dio);

  final Dio _dio;

  /// A new pass (POST /home-widgets/token). It opens the widgets' prices and
  /// nothing else, and lasts 90 days. Null from a server without widgets.
  Future<WidgetPass?> takePass() async {
    try {
      final res = await _dio.post<Map<String, dynamic>>('/home-widgets/token');
      final data = res.data;
      final token = data?['token'];
      final expires = DateTime.tryParse(data?['expiresAt'] as String? ?? '');
      if (token is! String || token.isEmpty || expires == null) return null;
      return (token: token, expiresAt: expires);
    } on DioException catch (e) {
      if (e.response?.statusCode == 404) return null;
      rethrow;
    }
  }
}

final homeWidgetsRepositoryProvider = Provider<HomeWidgetsRepository>(
  (ref) => HomeWidgetsRepository(ref.watch(apiClientProvider).dio),
);
