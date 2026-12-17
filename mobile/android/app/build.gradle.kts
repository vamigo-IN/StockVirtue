import java.util.Properties
import java.io.FileInputStream

plugins {
    id("com.android.application")
    // AGP 9: no kotlin-android here (Flutter 3.50 template); with
    // android.builtInKotlin=false the Flutter Gradle Plugin applies Kotlin.
    // The Flutter Gradle Plugin must be applied after the Android plugin.
    id("dev.flutter.flutter-gradle-plugin")
    // Reads google-services.json and generates the Firebase config resources.
    id("com.google.gms.google-services")
}

// Release signing config is loaded from android/key.properties (git-ignored).
// When it's absent (e.g. CI without secrets, or a dev machine) release builds
// fall back to the debug keystore so `flutter run --release` still works.
val keystorePropertiesFile = rootProject.file("key.properties")
val keystoreProperties = Properties()
val hasReleaseKeystore = keystorePropertiesFile.exists()
if (hasReleaseKeystore) {
    keystoreProperties.load(FileInputStream(keystorePropertiesFile))
}

// The AdMob app id (ca-app-pub-…~…) from the AdMob console. Not a secret:
// it ships inside every copy of the app.
val sampleAdmobAppId = "ca-app-pub-3940256099942544~3347511713"
val admobAppId = (findProperty("ADMOB_APP_ID") as String?)?.trim()
    ?.takeIf { it.isNotEmpty() } ?: sampleAdmobAppId
if (admobAppId == sampleAdmobAppId) {
    logger.warn(
        "ADMOB_APP_ID isn't set (android/gradle.properties): this build " +
            "uses Google's sample AdMob app id and can show test ads only."
    )
}

android {
    namespace = "com.vamigo.stockvirtue"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        // Required by flutter_local_notifications (uses java.time on older APIs).
        isCoreLibraryDesugaringEnabled = true
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "com.vamigo.stockvirtue"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = 24
        targetSdk = flutter.targetSdkVersion
        versionCode = flutter.versionCode
        versionName = flutter.versionName
        // AdMob app id for the manifest: ADMOB_APP_ID in gradle.properties,
        // else Google's sample id (test ads only).
        manifestPlaceholders["admobAppId"] = admobAppId
    }

    signingConfigs {
        if (hasReleaseKeystore) {
            create("release") {
                keyAlias = keystoreProperties["keyAlias"] as String
                keyPassword = keystoreProperties["keyPassword"] as String
                storeFile = file(keystoreProperties["storeFile"] as String)
                storePassword = keystoreProperties["storePassword"] as String
            }
        }
    }

    buildTypes {
        release {
            // Real release signing when key.properties is present; otherwise
            // fall back to debug keys so `flutter run --release` still works.
            signingConfig = if (hasReleaseKeystore) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
            // R8: shrink + obfuscate + strip unused resources for a smaller,
            // harder-to-reverse release. Keep rules live in proguard-rules.pro.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }
}

// AGP 9: the Kotlin options moved out of android {} (Flutter 3.50 template).
kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    // Backports java.time etc. for flutter_local_notifications on older APIs.
    coreLibraryDesugaring("com.android.tools:desugar_jdk_libs:2.1.4")
    // Google Play's in-app updates: the Update button (MainActivity.kt).
    implementation("com.google.android.play:app-update:2.1.0")
    // The ads SDK brings this version already. Named here because
    // MainApplication.kt is built on it: without it the app can't start.
    implementation("androidx.work:work-runtime:2.7.0")
}
