package com.vamigo.stockvirtue.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.text.format.DateFormat
import android.text.format.DateUtils
import android.view.View
import android.widget.RemoteViews
import com.vamigo.stockvirtue.MainActivity
import com.vamigo.stockvirtue.R
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs
import org.json.JSONObject

/** A widget's size on the home screen, in dp. */
class Size(val width: Int, val height: Int) {
    companion object {
        /** What the phone says; portrait, as phones mostly are. */
        fun of(manager: AppWidgetManager, id: Int, kind: Kind): Size {
            val options = manager.getAppWidgetOptions(id)
            val fallback = usual(kind)
            val width = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
            val height = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
            return Size(
                if (width > 0) width else fallback.width,
                if (height > 0) height else fallback.height,
            )
        }

        /** Its first size on a common phone (res/xml/widget_*.xml). */
        fun usual(kind: Kind) = when (kind) {
            Kind.STOCK -> Size(130, 102)
            Kind.LIST -> Size(276, 220)
            Kind.MARKET -> Size(276, 102)
        }
    }
}

/** A message widget narrower than this (dp) leaves out the logo. */
private const val MESSAGE_LOGO_MIN_DP = 160

/** Draws the widgets (res/layout/widget_*.xml) from what the store holds. */
internal class WidgetViews(private val context: Context) {
    private val store = WidgetStore(context)
    private val board = store.board
    private val account = store.account
    private val pkg = context.packageName

    /** The phone's text size, which the layouts' sp sizes follow. */
    private val scale = context.resources.configuration.fontScale.coerceIn(1f, 2f)

    fun of(widget: Placed, size: Size, busy: Boolean): RemoteViews =
        draw(widget.id, widget.kind, store.config(widget.id), size, busy)

    /** For the launcher's "Add to home screen?" box. */
    fun preview(kind: Kind, config: Config) = draw(0, kind, config, Size.usual(kind), busy = false)

    private fun draw(id: Int, kind: Kind, config: Config?, size: Size, busy: Boolean): RemoteViews {
        if (account?.usable != true) return message(R.string.widget_open_app, Taps.app(context, id), size)
        return when (kind) {
            Kind.STOCK -> config?.listing?.let { stock(id, it, size, busy) }
                ?: message(R.string.widget_choose_stock, Taps.choose(context, id, kind), size)
            Kind.LIST ->
                if (config == null || config.listId.isEmpty()) {
                    message(R.string.widget_choose_list, Taps.choose(context, id, kind), size)
                } else {
                    list(id, config, busy)
                }
            Kind.MARKET -> market(id, config?.hide == true, size, busy)
        }
    }

    private fun stock(id: Int, listing: Listing, size: Size, busy: Boolean): RemoteViews {
        val quote = board.quote(listing)
        val lines = if (listing.detail.isEmpty()) 29 else 42
        val layout = when {
            size.height < 43 + lines * scale -> R.layout.widget_stock_low
            size.height >= 150 * scale && size.width >= 160 -> R.layout.widget_stock_big
            else -> R.layout.widget_stock
        }
        val views = RemoteViews(pkg, layout)
        views.setTextViewText(R.id.label, listing.label)
        views.setTextViewText(R.id.detail, listing.detail)
        views.setViewVisibility(R.id.detail, if (listing.detail.isEmpty()) View.GONE else View.VISIBLE)
        views.setTextViewText(R.id.price, quote?.let { Words.price(it.price, listing) } ?: "—")
        change(views, R.id.change, quote, withAmount = size.width >= 180)
        views.setTextViewText(R.id.time, Words.status(context, quote, board.failed))
        if (layout != R.layout.widget_stock_low) refreshButton(views, Kind.STOCK, id, busy)
        views.setOnClickPendingIntent(android.R.id.background, Taps.listing(context, id, listing))
        views.setContentDescription(android.R.id.background, Words.spoken(context, listing, quote))
        return views
    }

    private fun list(id: Int, config: Config, busy: Boolean): RemoteViews {
        val views = RemoteViews(pkg, R.layout.widget_list)
        views.setTextViewText(R.id.title, config.title)
        val quotes = config.listings.mapNotNull { board.quote(it) }
        views.setTextViewText(
            R.id.time,
            Words.status(context, quotes.maxByOrNull { if (it.open) it.at else 0 }, board.failed),
        )
        refreshButton(views, Kind.LIST, id, busy)
        val open = Taps.watchlist(context, id, config.listId)
        views.setOnClickPendingIntent(R.id.title, open)
        views.setOnClickPendingIntent(R.id.empty, open)
        views.setEmptyView(R.id.rows, R.id.empty)
        views.setPendingIntentTemplate(R.id.rows, Taps.template(context, id))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val rows = RemoteViews.RemoteCollectionItems.Builder()
                .setHasStableIds(true)
                .setViewTypeCount(1)
            for (listing in config.listings) rows.addItem(rowId(listing), row(listing))
            views.setRemoteAdapter(R.id.rows, rows.build())
        } else {
            // Before Android 12 the rows come from a service (WidgetListService).
            val rows = Intent(context, WidgetListService::class.java)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
            rows.data = Uri.parse(rows.toUri(Intent.URI_INTENT_SCHEME))
            @Suppress("DEPRECATION")
            views.setRemoteAdapter(R.id.rows, rows)
        }
        return views
    }

    /** One stock of a list widget. */
    fun row(listing: Listing): RemoteViews {
        val quote = board.quote(listing)
        val views = RemoteViews(pkg, R.layout.widget_list_row)
        views.setTextViewText(R.id.label, listing.label)
        views.setTextViewText(R.id.detail, listing.detail)
        views.setViewVisibility(R.id.detail, if (listing.detail.isEmpty()) View.GONE else View.VISIBLE)
        views.setTextViewText(R.id.price, quote?.let { Words.price(it.price, listing) } ?: "—")
        if (quote == null) {
            views.setTextViewText(R.id.change, "")
            views.setInt(R.id.change, "setBackgroundResource", 0)
        } else {
            val down = quote.change < 0
            views.setTextViewText(R.id.change, Words.percent(quote.changePct, quote.change))
            color(views, R.id.change, if (down) R.color.widget_down else R.color.widget_up)
            views.setInt(
                R.id.change,
                "setBackgroundResource",
                if (down) R.drawable.widget_pill_down else R.drawable.widget_pill_up,
            )
        }
        views.setOnClickFillInIntent(R.id.row, Taps.fillIn(listing))
        views.setContentDescription(R.id.row, Words.spoken(context, listing, quote))
        return views
    }

    fun rowId(listing: Listing) = listing.key.hashCode().toLong()

    private fun market(id: Int, hide: Boolean, size: Size, busy: Boolean): RemoteViews {
        val views = RemoteViews(pkg, R.layout.widget_market)
        index(views, id, Listing.NIFTY, R.id.nifty, R.id.nifty_value, R.id.nifty_change, slot = 1)
        index(views, id, Listing.SENSEX, R.id.sensex, R.id.sensex_value, R.id.sensex_change, slot = 2)

        val day = board.day
        val label = Words.dayLabel(context, day)
        views.setTextViewText(R.id.day_label, label)
        when {
            hide -> {
                views.setTextViewText(R.id.day_value, "₹ ••••")
                views.setTextViewText(R.id.day_change, "")
                views.setContentDescription(R.id.day, "$label, ${context.getString(R.string.widget_hidden)}")
            }
            day == null -> {
                views.setTextViewText(R.id.day_value, "—")
                views.setTextViewText(R.id.day_change, "")
                views.setContentDescription(R.id.day, label)
            }
            else -> {
                val amount = Words.compactRupees(day.profit, sign = true)
                views.setTextViewText(R.id.day_value, amount)
                views.setTextViewText(R.id.day_change, Words.percent(day.profitPct, day.profit))
                color(views, R.id.day_change, if (day.profit < 0) R.color.widget_down else R.color.widget_up)
                views.setContentDescription(
                    R.id.day,
                    Words.spokenChange(context, "$label, $amount", day.profitPct, day.profit),
                )
            }
        }
        views.setOnClickPendingIntent(R.id.day, Taps.portfolio(context, id))

        // The refresh and eye buttons need the room of their own row.
        val foot = size.height >= 62 + 28 * scale
        views.setViewVisibility(R.id.foot, if (foot) View.VISIBLE else View.GONE)
        views.setTextViewText(R.id.time, Words.status(context, board.quote(Listing.NIFTY), board.failed))
        views.setImageViewResource(R.id.eye_icon, if (hide) R.drawable.ic_widget_show else R.drawable.ic_widget_hide)
        views.setContentDescription(
            R.id.eye,
            context.getString(if (hide) R.string.widget_show else R.string.widget_hide),
        )
        views.setOnClickPendingIntent(R.id.eye, Taps.hide(context, id))
        refreshButton(views, Kind.MARKET, id, busy)
        views.setOnClickPendingIntent(android.R.id.background, Taps.app(context, id))
        return views
    }

    private fun index(
        views: RemoteViews,
        id: Int,
        listing: Listing,
        column: Int,
        value: Int,
        changeView: Int,
        slot: Int,
    ) {
        val quote = board.quote(listing)
        views.setTextViewText(value, quote?.let { Words.price(it.price, listing) } ?: "—")
        change(views, changeView, quote, withAmount = false)
        views.setOnClickPendingIntent(column, Taps.listing(context, id, listing, slot))
        views.setContentDescription(column, Words.spoken(context, listing, quote))
    }

    private fun change(views: RemoteViews, view: Int, quote: Quote?, withAmount: Boolean) {
        if (quote == null) {
            views.setTextViewText(view, "")
            return
        }
        views.setTextViewText(
            view,
            if (withAmount) Words.change(quote) else Words.percent(quote.changePct, quote.change),
        )
        color(views, view, if (quote.change < 0) R.color.widget_down else R.color.widget_up)
    }

    private fun refreshButton(views: RemoteViews, kind: Kind, id: Int, busy: Boolean) {
        views.setViewVisibility(R.id.refresh_icon, if (busy) View.GONE else View.VISIBLE)
        views.setViewVisibility(R.id.refresh_busy, if (busy) View.VISIBLE else View.GONE)
        views.setOnClickPendingIntent(R.id.refresh, Taps.refresh(context, kind, id))
    }

    private fun message(text: Int, tap: PendingIntent, size: Size): RemoteViews {
        val views = RemoteViews(pkg, R.layout.widget_message)
        views.setViewVisibility(R.id.logo, if (size.width < MESSAGE_LOGO_MIN_DP) View.GONE else View.VISIBLE)
        views.setTextViewText(R.id.message, context.getString(text))
        views.setOnClickPendingIntent(android.R.id.background, tap)
        return views
    }

    // From Android 12 the colour is looked up as the widget is shown, so it
    // follows the phone into dark mode; before that it's this mode's colour.
    private fun color(views: RemoteViews, view: Int, color: Int) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            views.setColor(view, "setTextColor", color)
        } else {
            views.setTextColor(view, context.getColor(color))
        }
    }
}

/** What a tap on a widget does. */
internal object Taps {
    // Each widget's taps, apart: a PendingIntent is told from another by
    // its request code, not by what it carries.
    private const val OPEN = 0
    private const val WATCHLIST = 1
    private const val PORTFOLIO = 3
    private const val REFRESH = 4
    private const val HIDE = 5
    private const val TEMPLATE = 6
    private const val SLOTS = 8

    // The app's launcher intent: Android brings the running app to the front
    // and hands MainActivity the payload (onNewIntent), as for a notification.
    private fun launch(context: Context): Intent =
        context.packageManager.getLaunchIntentForPackage(context.packageName)
            ?: Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    private fun open(context: Context, code: Int, payload: JSONObject?): PendingIntent {
        val intent = launch(context)
        if (payload != null) intent.putExtra(HomeWidgets.EXTRA_OPEN, payload.toString())
        return PendingIntent.getActivity(
            context,
            code,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun listingPayload(listing: Listing) =
        JSONObject().put("open", "listing").put("listing", listing.json)

    fun app(context: Context, id: Int) = open(context, id * SLOTS + OPEN, null)

    fun listing(context: Context, id: Int, listing: Listing, slot: Int = OPEN) =
        open(context, id * SLOTS + slot, listingPayload(listing))

    fun choose(context: Context, id: Int, kind: Kind) = open(
        context,
        id * SLOTS + OPEN,
        JSONObject().put("open", "choose").put("kind", kind.id).put("widget", id),
    )

    fun watchlist(context: Context, id: Int, listId: String) = open(
        context,
        id * SLOTS + WATCHLIST,
        JSONObject().put("open", "watchlist").put("id", listId),
    )

    fun portfolio(context: Context, id: Int) =
        open(context, id * SLOTS + PORTFOLIO, JSONObject().put("open", "portfolio"))

    /** A list widget's rows: each one fills in its stock ([fillIn]). */
    fun template(context: Context, id: Int): PendingIntent = PendingIntent.getActivity(
        context,
        id * SLOTS + TEMPLATE,
        launch(context),
        PendingIntent.FLAG_UPDATE_CURRENT or
            (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0),
    )

    fun fillIn(listing: Listing): Intent =
        Intent().putExtra(HomeWidgets.EXTRA_OPEN, listingPayload(listing).toString())

    fun refresh(context: Context, kind: Kind, id: Int): PendingIntent = PendingIntent.getBroadcast(
        context,
        id * SLOTS + REFRESH,
        Intent(context, kind.provider).setAction(HomeWidgets.REFRESH),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    fun hide(context: Context, id: Int): PendingIntent = PendingIntent.getBroadcast(
        context,
        id * SLOTS + HIDE,
        Intent(context, MarketWidget::class.java)
            .setAction(HomeWidgets.HIDE)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
}

/** The widgets' words and numbers, written as the app writes them. */
internal object Words {
    private val india: TimeZone = TimeZone.getTimeZone("Asia/Kolkata")

    /** "12,34,567.89": Indian grouping, as lib/core/money_format.dart. */
    fun grouped(value: Double, decimals: Int = 2): String {
        val fixed = String.format(Locale.ROOT, "%.${decimals}f", abs(value))
        val whole = fixed.substringBefore('.')
        val fraction = if (decimals > 0) "." + fixed.substringAfter('.') else ""
        val sign = if (value < 0 && fixed.any { it in '1'..'9' }) "-" else ""
        if (whole.length <= 3) return sign + whole + fraction
        val groups = ArrayDeque<String>()
        groups.addFirst(whole.takeLast(3))
        var rest = whole.dropLast(3)
        while (rest.length > 2) {
            groups.addFirst(rest.takeLast(2))
            rest = rest.dropLast(2)
        }
        if (rest.isNotEmpty()) groups.addFirst(rest)
        return sign + groups.joinToString(",") + fraction
    }

    /** "₹1,284.50"; an index is in points: "24,812.30". */
    fun price(value: Double, listing: Listing): String {
        val number = grouped(value)
        if (listing.isIndex) return number
        return if (number.startsWith("-")) "-₹" + number.drop(1) else "₹$number"
    }

    private fun sign(value: Double) = if (value > 0) "+" else if (value < 0) "-" else ""

    /** "+0.97%", the sign following [direction] (the change itself). */
    fun percent(percent: Double, direction: Double): String =
        sign(direction) + String.format(Locale.ROOT, "%.2f%%", abs(percent))

    /** "+12.30 (+0.97%)", as the app's DayChange. */
    fun change(quote: Quote): String {
        val sign = sign(quote.change)
        return "$sign${grouped(abs(quote.change))} ($sign${String.format(Locale.ROOT, "%.2f", abs(quote.changePct))}%)"
    }

    /** ₹1.64 Cr, ₹16.35 L, ₹48.2K, ₹1,240, ₹12.50: as formatInrCompact. */
    fun compactRupees(value: Double, sign: Boolean): String {
        val prefix = if (value < 0) "-" else if (sign && value > 0) "+" else ""
        val a = abs(value)
        fun trim(n: Double, d: Int): String {
            val s = String.format(Locale.ROOT, "%.${d}f", n)
            return if (s.contains('.')) s.trimEnd('0').trimEnd('.') else s
        }
        val amount = when {
            a >= 1e7 -> "${trim(a / 1e7, 2)} Cr"
            a >= 1e5 -> "${trim(a / 1e5, 2)} L"
            a >= 1e4 -> "${trim(a / 1e3, 1)}K"
            else -> grouped(a, if (a >= 1000) 0 else 2)
        }
        return "$prefix₹$amount"
    }

    /** "My day", or "My day, Fri" for an earlier trading day. */
    fun dayLabel(context: Context, day: Day?): String {
        if (day == null) return context.getString(R.string.widget_my_day)
        val ymd = SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).apply { timeZone = india }
        if (day.date == ymd.format(Date())) return context.getString(R.string.widget_my_day)
        val date = runCatching { ymd.parse(day.date) }.getOrNull()
            ?: return context.getString(R.string.widget_my_day)
        val weekday = SimpleDateFormat("EEE", Locale.ENGLISH).apply { timeZone = india }.format(date)
        return context.getString(R.string.widget_my_day_on, weekday)
    }

    /**
     * "Closed" once its market is shut; while it's open, when the price came,
     * or "Offline" when the last ask failed (Android keeps a tapped refresh's
     * message from people who turned the app's notifications off).
     */
    fun status(context: Context, quote: Quote?, offline: Boolean): String = when {
        quote == null -> if (offline) context.getString(R.string.widget_offline_short) else ""
        !quote.open -> context.getString(R.string.widget_closed)
        offline -> context.getString(R.string.widget_offline_short)
        else -> clock(context, quote.at)
    }

    /** "2:45 PM" today (or "14:45", as the phone shows time); else "18 Dec". */
    private fun clock(context: Context, at: Long): String =
        if (DateUtils.isToday(at)) {
            DateFormat.getTimeFormat(context).format(Date(at))
        } else {
            DateUtils.formatDateTime(
                context,
                at,
                DateUtils.FORMAT_SHOW_DATE or DateUtils.FORMAT_ABBREV_MONTH or DateUtils.FORMAT_NO_YEAR,
            )
        }

    /** For TalkBack: "Nifty 50, 24,812.30, up 0.42 percent". */
    fun spoken(context: Context, listing: Listing, quote: Quote?): String {
        // The detail too without a price: a contract isn't its index.
        val what = listOf(
            listing.label,
            listing.detail,
            quote?.let { price(it.price, listing) } ?: context.getString(R.string.widget_no_price),
        ).filter { it.isNotEmpty() }.joinToString(", ")
        return if (quote == null) what else spokenChange(context, what, quote.changePct, quote.change)
    }

    fun spokenChange(context: Context, what: String, percent: Double, direction: Double): String {
        val amount = String.format(Locale.ROOT, "%.2f", abs(percent))
        return context.getString(if (direction < 0) R.string.widget_down else R.string.widget_up, what, amount)
    }
}
