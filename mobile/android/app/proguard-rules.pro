# StockVirtue release R8 rules.
#
# Every library here ships its own keep rules (consumer rules): Firebase and
# Google Play services, Tink (flutter_secure_storage), GSON (which
# flutter_local_notifications v19+ relies on), and AndroidX's @Keep, which
# the Flutter engine puts on the classes it calls from native code. The
# Flutter Gradle plugin adds Flutter's own rules. So this file only silences
# warnings for classes that are referenced but not shipped.
#
# It used to -keep whole libraries (Firebase, Google Play services, Tink,
# the Flutter embedding, every enum), which stopped R8 renaming three
# quarters of the app's classes: Play Console flagged "Low obfuscation rate
# (24%)" (Dec 2026). Add a -keep here only for a class a crash report shows
# R8 broke, never for a whole package.

# Flutter deferred components / Play Core: referenced, not bundled.
-dontwarn com.google.android.play.core.**

# Flutter finds the plugin registrant by name (cheap insurance: one class).
-keep class io.flutter.plugins.GeneratedPluginRegistrant { *; }

# Compile-only annotations referenced by Tink and Firebase.
-dontwarn com.google.errorprone.annotations.**
-dontwarn javax.annotation.**
-dontwarn org.checkerframework.**

# Optional dependencies referenced by these SDKs.
-dontwarn com.google.firebase.**
-dontwarn com.google.android.gms.**
-dontwarn com.google.crypto.tink.**
-dontwarn com.dexterous.**
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**

# Readable crash reports: Play de-obfuscates stack traces with the mapping
# file uploaded with each bundle; line numbers stay accurate.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
