package com.vamigo.stockvirtue.widgets

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.widget.Toast
import com.vamigo.stockvirtue.R
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

// The app's home-screen widgets: a stock or index, a watchlist, and the
// market with the person's own day. They are the app's own Android code, not
// Flutter's: a widget draws while the app is closed, and starting Flutter for
// it would cost the phone far more. They fetch with a pass of their own
// (POST /home-widgets/token): the app's sign-in can't serve, since its
// refresh token works once and a widget using it would sign the app out.
//
// When they look again:
//  • when the server says (WidgetRefreshJob): every minute while a market
//    they show is open and the screen is on (every 15 minutes or so while
//    it's off, and at once when it comes on), once after it closes, then not
//    before the next opening;
//  • when the app is left, so they match what was just seen in it;
//  • on a tap of their refresh button;
//  • when one is placed, and after the phone restarts or the app updates.

/** The three kinds share everything; Android tells each its own news. */
abstract class PriceWidget : AppWidgetProvider() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            HomeWidgets.PLACED -> HomeWidgets.placedByApp(context, intent)
            HomeWidgets.REFRESH -> {
                val pending = goAsync()
                HomeWidgets.refreshTapped(context) { pending.finish() }
            }
            HomeWidgets.HIDE -> HomeWidgets.hideTapped(
                context,
                intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID),
            )
            else -> super.onReceive(context, intent)
        }
    }

    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) =
        HomeWidgets.updated(context, ids)

    override fun onAppWidgetOptionsChanged(
        context: Context,
        manager: AppWidgetManager,
        id: Int,
        options: Bundle?,
    ) = HomeWidgets.draw(context, HomeWidgets.placed(context).filter { it.id == id })

    override fun onDeleted(context: Context, ids: IntArray) = HomeWidgets.deleted(context, ids)
}

// Launchers remember these by class name: never rename them.
class StockWidget : PriceWidget()
class ListWidget : PriceWidget()
class MarketWidget : PriceWidget()

object HomeWidgets {
    private const val TAG = "HomeWidgets"

    internal const val PLACED = "com.vamigo.stockvirtue.widgets.PLACED"
    internal const val REFRESH = "com.vamigo.stockvirtue.widgets.REFRESH"
    internal const val HIDE = "com.vamigo.stockvirtue.widgets.HIDE"
    internal const val EXTRA_CONFIG = "com.vamigo.stockvirtue.widgets.CONFIG"

    /** What a tap on a widget opens in the app (a JSON payload). */
    const val EXTRA_OPEN = "com.vamigo.stockvirtue.widgets.OPEN"

    /** Leaving the app refreshes them unless they were refreshed this recently. */
    private const val LEFT_GAP_MS = 20_000L

    // One request at a time, on a thread that goes when idle.
    private val worker = ThreadPoolExecutor(0, 1, 30, TimeUnit.SECONDS, LinkedBlockingQueue()) {
        Thread(it, "home-widgets")
    }
    private val main = Handler(Looper.getMainLooper())
    private var tapped = false

    /** The open app's ear for widgets coming, going or changing (WidgetCalls). */
    @Volatile
    internal var onChange: (() -> Unit)? = null

    private fun changed() = onChange?.invoke()

    /** Every widget of the app on the phone's home screens. */
    fun placed(context: Context): List<Placed> {
        val manager = AppWidgetManager.getInstance(context) ?: return emptyList()
        return Kind.entries.flatMap { kind ->
            manager.getAppWidgetIds(ComponentName(context, kind.provider)).map { Placed(it, kind) }
        }
    }

    /** Draws [only] (default: every widget) from what the store holds. */
    fun draw(context: Context, only: List<Placed>? = null, busy: Boolean = false) {
        val manager = AppWidgetManager.getInstance(context) ?: return
        val views = WidgetViews(context)
        for (widget in only ?: placed(context)) {
            try {
                manager.updateAppWidget(widget.id, views.of(widget, Size.of(manager, widget.id, widget.kind), busy))
                if (widget.kind == Kind.LIST && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
                    @Suppress("DEPRECATION")
                    manager.notifyAppWidgetViewDataChanged(widget.id, R.id.rows)
                }
            } catch (e: RuntimeException) {
                // The launcher went away meanwhile, or the widget did.
                Log.w(TAG, "Widget ${widget.id} not drawn", e)
            }
        }
    }

    /** Asks the server and draws; [done] runs on the main thread after. */
    internal fun refresh(context: Context, done: (WidgetFeed.Outcome) -> Unit = {}) {
        val app = context.applicationContext
        worker.execute {
            val outcome = try {
                WidgetFeed.read(app)
            } catch (e: Exception) {
                Log.w(TAG, "Widgets not refreshed", e)
                WidgetFeed.Outcome.FAILED
            }
            main.post {
                draw(app)
                if (outcome == WidgetFeed.Outcome.REFUSED) changed()
                done(outcome)
            }
        }
    }

    /** [refresh], then the next look planned from the answer. */
    fun refreshAndPlan(context: Context) {
        val app = context.applicationContext
        refresh(app) { WidgetRefreshJob.plan(app) }
    }

    /** MainActivity going off the screen ([closing]: Exit, the process goes too). */
    fun appLeft(context: Context, closing: Boolean) {
        if (placed(context).isEmpty()) return
        val store = WidgetStore(context)
        if (store.account?.usable != true) return
        when {
            // A job, which Android starts again in a new process.
            closing -> WidgetRefreshJob.soon(context, delayMs = 3_000)
            System.currentTimeMillis() - store.board.at < LEFT_GAP_MS -> {
                draw(context)
                WidgetRefreshJob.plan(context)
            }
            else -> refreshAndPlan(context)
        }
    }

    /** New widgets, or Android asking again after a restart or an update. */
    internal fun updated(context: Context, ids: IntArray) {
        val store = WidgetStore(context)
        val now = System.currentTimeMillis()
        val widgets = placed(context).filter { it.id in ids }
        for (widget in widgets) {
            if (store.config(widget.id) != null) continue
            val waiting = store.takeWaiting(widget.kind, now)
            when {
                waiting != null -> store.setConfig(widget.id, waiting)
                widget.kind == Kind.MARKET -> store.setConfig(widget.id, Config.market())
            }
        }
        draw(context, widgets)
        WidgetRefreshJob.soon(context)
        changed()
    }

    /** The launcher placed a widget the app asked for (WidgetCalls.pin). */
    internal fun placedByApp(context: Context, intent: Intent) {
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val config = Config.of(intent.getStringExtra(EXTRA_CONFIG))
        val kind = config?.kind
        if (id == AppWidgetManager.INVALID_APPWIDGET_ID || kind == null) return
        val store = WidgetStore(context)
        store.setConfig(id, config)
        store.stopWaiting()
        draw(context, listOf(Placed(id, kind)))
        refreshAndPlan(context)
        changed()
    }

    internal fun deleted(context: Context, ids: IntArray) {
        WidgetStore(context).forget(ids)
        if (placed(context).none { it.id !in ids }) WidgetRefreshJob.cancel(context)
        changed()
    }

    internal fun refreshTapped(context: Context, finish: () -> Unit) {
        if (tapped) return finish()
        tapped = true
        val app = context.applicationContext
        draw(app, busy = true)
        refresh(app) { outcome ->
            tapped = false
            if (outcome == WidgetFeed.Outcome.FAILED) {
                Toast.makeText(app, R.string.widget_offline, Toast.LENGTH_SHORT).show()
            }
            WidgetRefreshJob.plan(app)
            finish()
        }
    }

    internal fun hideTapped(context: Context, id: Int) {
        val store = WidgetStore(context)
        val config = store.config(id) ?: Config.market()
        store.setConfig(id, config.hiding(!config.hide))
        draw(context, listOf(Placed(id, Kind.MARKET)))
        changed()
    }
}
