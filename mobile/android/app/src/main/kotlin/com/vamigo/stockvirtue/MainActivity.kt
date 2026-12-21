package com.vamigo.stockvirtue

import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.provider.MediaStore
import androidx.activity.enableEdgeToEdge
import com.google.android.play.core.appupdate.AppUpdateManagerFactory
import com.google.android.play.core.appupdate.AppUpdateOptions
import com.google.android.play.core.install.model.AppUpdateType
import com.google.android.play.core.install.model.UpdateAvailability
import com.vamigo.stockvirtue.widgets.HomeWidgets
import com.vamigo.stockvirtue.widgets.WidgetCalls
import io.flutter.embedding.android.FlutterFragmentActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import kotlin.concurrent.thread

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
    private val updates by lazy { AppUpdateManagerFactory.create(applicationContext) }

    private var exiting = false

    // The home-screen widgets' side of the app (widgets/HomeWidgets.kt).
    private var widgets: WidgetCalls? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        // Brought back after Android closed the app: a widget's tap that
        // opened it then is long done.
        if (savedInstanceState != null) intent?.removeExtra(HomeWidgets.EXTRA_OPEN)
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        alive++
    }

    // A widget tapped while the app is open: what it opens.
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        widgets?.opened(intent)
    }

    // The widgets catch up with what was just seen in the app.
    override fun onStop() {
        super.onStop()
        HomeWidgets.appLeft(this, closing = exiting)
    }

    // After Exit the process goes too. Android keeps it otherwise, for a
    // quick return, with the ads SDK's work going on inside. Not when the app
    // was opened again meanwhile: that screen runs in the same process.
    override fun onDestroy() {
        super.onDestroy()
        alive--
        if (!exiting) return
        Handler(Looper.getMainLooper()).post {
            if (alive == 0) Process.killProcess(Process.myPid())
        }
    }

    private companion object {
        // How many of this screen the process holds.
        var alive = 0
    }

    // What lib/core/app_native.dart asks for.
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "stockvirtue/app")
            .setMethodCallHandler(::onAppCall)
        widgets = WidgetCalls(this, flutterEngine.dartExecutor.binaryMessenger)
    }

    override fun cleanUpFlutterEngine(flutterEngine: FlutterEngine) {
        widgets?.close()
        widgets = null
        super.cleanUpFlutterEngine(flutterEngine)
    }

    private fun onAppCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "close" -> {
                exiting = true
                result.success(true)
                finishAndRemoveTask()
            }
            "version" -> result.success(
                packageManager.getPackageInfo(packageName, 0).versionName
            )
            "canSavePicture" -> result.success(canSavePicture)
            "savePicture" -> savePicture(call, result)
            "findUpdate" -> findUpdate(result)
            "startUpdate" -> startUpdate(result)
            else -> result.notImplemented()
        }
    }

    // From Android 10 an app adds its own pictures to the gallery without
    // a permission. Older versions would ask for one, so there the app
    // offers sharing only.
    private val canSavePicture = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    // A PNG into Pictures/StockVirtue. Hidden from other apps (IS_PENDING)
    // until it's whole, and taken away again if it can't be written.
    private fun savePicture(call: MethodCall, result: MethodChannel.Result) {
        val png = call.argument<ByteArray>("png")
        val name = call.argument<String>("name")
        if (!canSavePicture || png == null || name == null) {
            result.success(false)
            return
        }
        val resolver = applicationContext.contentResolver
        thread(name = "save-picture") {
            var picture: Uri? = null
            val saved = try {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, name)
                    put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                    put(
                        MediaStore.Images.Media.RELATIVE_PATH,
                        Environment.DIRECTORY_PICTURES + "/StockVirtue",
                    )
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
                picture = resolver.insert(
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values
                )!!
                resolver.openOutputStream(picture)!!.use { it.write(png) }
                val done = ContentValues().apply {
                    put(MediaStore.Images.Media.IS_PENDING, 0)
                }
                resolver.update(picture, done, null, null) > 0
            } catch (_: Exception) {
                false
            }
            if (!saved) picture?.let { runCatching { resolver.delete(it, null, null) } }
            Handler(Looper.getMainLooper()).post { result.success(saved) }
        }
    }

    // Google Play's own answer for this phone and account, so staged
    // rollouts and phones a version doesn't support come out right.
    private fun findUpdate(result: MethodChannel.Result) {
        updates.appUpdateInfo
            .addOnSuccessListener { info ->
                val state = info.updateAvailability()
                val started =
                    state == UpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS
                val found = started || state == UpdateAvailability.UPDATE_AVAILABLE
                result.success(
                    if (found) {
                        mapOf("build" to info.availableVersionCode(), "started" to started)
                    } else {
                        null
                    }
                )
            }
            // Not installed from Play, no Play Store, or no network.
            .addOnFailureListener { result.success(null) }
    }

    // Play's full-screen update. An answer is asked for again: each one can
    // start an update only once.
    private fun startUpdate(result: MethodChannel.Result) {
        updates.appUpdateInfo
            .addOnSuccessListener { info ->
                if (!info.isUpdateTypeAllowed(AppUpdateType.IMMEDIATE)) {
                    result.success(false)
                    return@addOnSuccessListener
                }
                updates.startUpdateFlow(
                    info,
                    this,
                    AppUpdateOptions.defaultOptions(AppUpdateType.IMMEDIATE),
                )
                    // "No thanks" (cancelled) is an answer, not a failure.
                    .addOnSuccessListener { code ->
                        result.success(
                            code == Activity.RESULT_OK || code == Activity.RESULT_CANCELED
                        )
                    }
                    .addOnFailureListener { result.success(false) }
            }
            .addOnFailureListener { result.success(false) }
    }
}
