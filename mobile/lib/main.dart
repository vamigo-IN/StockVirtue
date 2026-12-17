import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'app.dart';
import 'core/analytics.dart';
import 'core/company_names.dart';
import 'core/firebase_init.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Edge to edge on every Android version, as Android 15+ draws it anyway.
  // MainActivity turns it on natively; this keeps the engine from undoing
  // it. Screens keep clear of the system bars with their insets, and
  // systemBarsStyle (core/theme.dart) keeps the bars clear.
  if (!kIsWeb && defaultTargetPlatform == TargetPlatform.android) {
    await SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
  }
  // No FCM background handler: Android shows the server's pushes by itself.
  // Registering one (even empty) made every push that came while the app was
  // closed start a second copy of it, unseen, to run that handler. The
  // manifest turns it off for phones that still remember the old one.
  await initFirebase();
  // Enable Firebase Analytics (no-ops when Firebase isn't configured).
  await Analytics.instance.init();
  // Company names (KOTAKBANK → "Kotak Mahindra Bank") must be ready before
  // the first frame so lists never flash bare tickers. ~100 KB, ~20 ms.
  await CompanyDirectory.instance.loadBundled();
  // Bundled Inter font is SIL OFL 1.1 — surface its licence in the
  // in-app licences page alongside the package licences.
  LicenseRegistry.addLicense(() async* {
    final ofl = await rootBundle.loadString('assets/fonts/OFL.txt');
    yield LicenseEntryWithLineBreaks(const ['Inter font'], ofl);
  });
  runApp(const ProviderScope(child: StockVirtueApp()));
}
