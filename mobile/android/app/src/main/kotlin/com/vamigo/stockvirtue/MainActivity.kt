package com.vamigo.stockvirtue

import android.os.Bundle
import androidx.activity.enableEdgeToEdge
import io.flutter.embedding.android.FlutterFragmentActivity

// Edge to edge on every Android version. From Android 15 an app targeting
// SDK 35+ is drawn edge to edge anyway; enableEdgeToEdge() (what Play asks
// for) makes older versions match: the app draws behind the status and
// navigation bars, and Flutter hands it their insets (MediaQuery padding,
// SafeArea, Scaffold) to keep content clear of them. main.dart turns on
// Flutter's own edge-to-edge mode so the engine keeps it that way.
//
// enableEdgeToEdge() needs a ComponentActivity, hence FlutterFragmentActivity
// (a FragmentActivity) rather than FlutterActivity. proguard-rules.pro keeps
// the call from being inlined by R8: Play looks for it in the release build.
class MainActivity : FlutterFragmentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
    }
}
