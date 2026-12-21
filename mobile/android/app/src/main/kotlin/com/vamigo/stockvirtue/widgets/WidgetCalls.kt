package com.vamigo.stockvirtue.widgets

import android.app.Activity
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import org.json.JSONArray
import org.json.JSONObject

/**
 * What lib/features/home_widgets/home_widgets_native.dart asks for: which
 * widgets are placed, the pass and lists they need, placing a new one. Tells
 * the app back when one comes, goes or changes, and what a tap on one opens.
 */
class WidgetCalls(private val activity: Activity, messenger: BinaryMessenger) {
    private val channel = MethodChannel(messenger, CHANNEL)
    private val main = Handler(Looper.getMainLooper())
    private val tell: () -> Unit = { main.post { channel.invokeMethod("changed", null) } }

    // A tap the app hasn't taken yet: it takes it once it's ready (launched).
    private var waiting: String? = null

    init {
        channel.setMethodCallHandler(::onCall)
        HomeWidgets.onChange = tell
    }

    fun close() {
        channel.setMethodCallHandler(null)
        if (HomeWidgets.onChange === tell) HomeWidgets.onChange = null
    }

    /** A widget tapped while the app was open (MainActivity.onNewIntent). */
    fun opened(intent: Intent) {
        val payload = take(intent) ?: return
        waiting = payload
        channel.invokeMethod(
            "open",
            payload,
            object : MethodChannel.Result {
                override fun success(result: Any?) {
                    if (result == true && waiting == payload) waiting = null
                }

                override fun error(code: String, message: String?, details: Any?) {}
                override fun notImplemented() {}
            },
        )
    }

    private fun onCall(call: MethodCall, result: MethodChannel.Result) {
        when (call.method) {
            "state" -> result.success(state())
            "account" -> {
                account(call.argument<String>("account"))
                result.success(true)
            }
            "lists" -> {
                lists(call.argument<String>("lists"))
                result.success(true)
            }
            "pin" -> result.success(pin(call))
            "configure" -> result.success(configure(call))
            "refresh" -> {
                HomeWidgets.refreshAndPlan(activity)
                result.success(true)
            }
            "launched" -> result.success(launched())
            else -> result.notImplemented()
        }
    }

    private fun canPin() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
        AppWidgetManager.getInstance(activity)?.isRequestPinAppWidgetSupported == true

    private fun state(): Map<String, Any?> {
        val store = WidgetStore(activity)
        val account = store.account
        return mapOf(
            "canPin" to canPin(),
            "user" to account?.user,
            "since" to account?.since,
            "refused" to (account?.refused == true),
            "widgets" to HomeWidgets.placed(activity).map { widget ->
                mapOf(
                    "id" to widget.id,
                    "kind" to widget.kind.id,
                    "config" to store.config(widget.id)?.json?.toString(),
                )
            },
        )
    }

    // {user, base, pass, since} from the app, or null on signing out.
    private fun account(text: String?) {
        val json = text?.let { runCatching { JSONObject(it) }.getOrNull() }
        WidgetStore(activity).setAccount(json)
        HomeWidgets.draw(activity)
        if (json == null) WidgetRefreshJob.cancel(activity) else HomeWidgets.refreshAndPlan(activity)
    }

    // Every watchlist, {"<id>": {title, listings}}: list widgets follow theirs.
    // One whose watchlist was deleted asks to be set again.
    private fun lists(text: String?) {
        val lists = text?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return
        val store = WidgetStore(activity)
        var changed = false
        for (widget in HomeWidgets.placed(activity)) {
            if (widget.kind != Kind.LIST) continue
            val config = store.config(widget.id) ?: continue
            if (config.listId.isEmpty()) continue
            val list = lists.optJSONObject(config.listId)
            val next = list?.let {
                JSONObject()
                    .put("kind", Kind.LIST.id)
                    .put("listId", config.listId)
                    .put("title", it.optString("title"))
                    .put("listings", it.optJSONArray("listings") ?: JSONArray())
            }
            if (next?.toString() == config.json.toString()) continue
            store.setConfig(widget.id, next?.let(::Config))
            changed = true
        }
        if (changed) {
            HomeWidgets.draw(activity)
            HomeWidgets.refreshAndPlan(activity)
        }
    }

    // Asks the launcher to place a widget: {config, seed}. False when it
    // can't (Android 7, or a launcher without it): the app explains how.
    private fun pin(call: MethodCall): Boolean {
        val config = Config.of(call.argument<String>("config")) ?: return false
        val kind = config.kind ?: return false
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || !canPin()) return false
        val store = WidgetStore(activity)
        val now = System.currentTimeMillis()
        store.seed(call.argument<String>("seed"), now)
        store.wait(config, now)
        val manager = AppWidgetManager.getInstance(activity) ?: return false
        val extras = Bundle()
        extras.putParcelable(AppWidgetManager.EXTRA_APPWIDGET_PREVIEW, WidgetViews(activity).preview(kind, config))
        // Mutable: the launcher puts the new widget's id in.
        val placed = PendingIntent.getBroadcast(
            activity,
            PIN_CODE + kind.ordinal,
            Intent(activity, kind.provider)
                .setAction(HomeWidgets.PLACED)
                .putExtra(HomeWidgets.EXTRA_CONFIG, config.json.toString()),
            PendingIntent.FLAG_UPDATE_CURRENT or
                (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0),
        )
        return try {
            manager.requestPinAppWidget(ComponentName(activity, kind.provider), extras, placed)
        } catch (_: IllegalStateException) {
            // Only an app on the screen may ask.
            false
        }
    }

    // A placed widget set to show something else: {id, config, seed}.
    private fun configure(call: MethodCall): Boolean {
        val id = call.argument<Int>("id") ?: return false
        val config = Config.of(call.argument<String>("config")) ?: return false
        val widget = HomeWidgets.placed(activity).firstOrNull { it.id == id } ?: return false
        if (widget.kind != config.kind) return false
        val store = WidgetStore(activity)
        store.seed(call.argument<String>("seed"), System.currentTimeMillis())
        store.setConfig(id, config)
        HomeWidgets.draw(activity, listOf(widget))
        HomeWidgets.refreshAndPlan(activity)
        return true
    }

    // What a tap on a widget opened the app for, once.
    private fun launched(): String? {
        waiting?.let {
            waiting = null
            return it
        }
        val intent = activity.intent ?: return null
        // Back from the recent apps: that tap was long ago.
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
        return take(intent)
    }

    private fun take(intent: Intent): String? {
        val payload = intent.getStringExtra(HomeWidgets.EXTRA_OPEN) ?: return null
        intent.removeExtra(HomeWidgets.EXTRA_OPEN)
        return payload
    }

    private companion object {
        const val CHANNEL = "stockvirtue/widgets"
        const val PIN_CODE = 7300
    }
}
