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
# R8 broke, or a call Play's checks must see, never for a whole package.

# Flutter deferred components / Play Core: referenced, not bundled.
-dontwarn com.google.android.play.core.**

# Flutter finds the plugin registrant by name (cheap insurance: one class).
-keep class io.flutter.plugins.GeneratedPluginRegistrant { *; }

# Play's "Edge-to-edge may not display for all users" looks for a call to
# androidx.activity's EdgeToEdge.enable (enableEdgeToEdge() in Kotlin).
# MainActivity makes it, but R8 inlined it into MainActivity.onCreate, so
# 1.5.1 shipped without the method and Play kept the warning (9 Dec 2026).
# Kept, the call stays as written; edge to edge works the same either way.
-keep class androidx.activity.EdgeToEdge {
    public static void enable*(...);
}

# The ads SDK (play-services-ads-api) brings WorkManager 2.7.0 and Room
# 2.2.5, which create two kinds of class by reflection through their
# no-argument constructor: Room's generated database (WorkDatabase_Impl,
# at every launch) and WorkManager's input mergers (for every background
# job). Their own rules keep those classes but not the constructors, and
# R8's full mode (AGP's default) keeps no constructor it isn't told to.
# Without these two rules the release app crashed at launch (8 Dec 2026:
# "Failed to create an instance of androidx.work.impl.WorkDatabase").
-keep class * extends androidx.room.RoomDatabase { <init>(); }
-keep class * extends androidx.work.InputMerger { public <init>(); }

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
