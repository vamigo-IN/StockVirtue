import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/company_names.dart';
import '../../data/api_client.dart';
import '../auth/auth_controller.dart';

/// Tops up the bundled company-name snapshot with the backend's daily NSE
/// list (new listings since the app was built), and picks up the logo CDN
/// template. Watched once from the app root; best-effort — on any failure
/// the bundled names and default logo source keep serving. Signed out (or
/// before the privacy notice is accepted) it asks the server nothing: no
/// screen shown then lists companies.
/// Resolves to the number of names known.
final companyDirectorySyncProvider = FutureProvider<int>((ref) async {
  final dir = CompanyDirectory.instance;
  if (!ref.watch(appInUseProvider)) return dir.size;
  final dio = ref.watch(apiClientProvider).dio;
  try {
    final res = await dio.get<Map<String, dynamic>>(
      '/market/company-names',
      queryParameters: {
        if (dir.serverStamp != null) 'since': dir.serverStamp,
      },
    );
    final data = res.data;
    if (data == null) return dir.size;
    final logos = data['logoUrlTemplate'];
    if (logos is String && logos.isNotEmpty) dir.logoTemplate = logos;
    if (data['unchanged'] == true) return dir.size;
    final names = data['names'];
    if (names is Map) dir.merge(names.cast<String, dynamic>());
    dir.serverStamp = '${data['updatedAt']}#${data['count']}';
  } catch (_) {
    // Offline / old backend — the bundled snapshot already covers ~all names.
  }
  return dir.size;
});
