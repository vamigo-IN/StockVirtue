package com.vamigo.stockvirtue.widgets

import android.content.Context
import android.os.Build
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.time.Instant
import org.json.JSONArray
import org.json.JSONObject

/**
 * Asks the server for every widget's prices, and the day's profit when a
 * market widget shows it (GET /home-widgets, with the widgets' own pass).
 * One ask covers every widget on the phone.
 */
internal object WidgetFeed {
    enum class Outcome {
        /** New prices are on the board. */
        FRESH,

        /** No network, or the server failed: the old prices stay. */
        FAILED,

        /** The server turned the pass away: the app must get a new one. */
        REFUSED,

        /** Nobody signed in, or no widget that needs anything. */
        NOTHING,
    }

    /** What the server takes in one ask (home-widgets.rules.ts, ASKED_MAX). */
    private const val ASK_MAX = 60

    /**
     * After a failure, again at most this much later: sooner while a market
     * is open (the server's last wait, a minute), so a moment without a
     * network doesn't leave the widgets old for long.
     */
    private const val RETRY_MS = 15 * 60_000L

    /** The server's next look, kept within these. */
    private const val LOOK_MIN_MS = 60_000L
    private const val LOOK_MAX_MS = 24 * 60 * 60_000L

    /** Answers this recent are taken as they are: the app and a tap may ask together. */
    private const val SAME_ASK_MS = 3_000L

    private class Refused : Exception()

    /** Blocks on the network: call it off the main thread. */
    fun read(context: Context): Outcome {
        val store = WidgetStore(context)
        val account = store.account
        if (account == null || !account.usable) return Outcome.NOTHING
        val asked = LinkedHashMap<String, Listing>()
        var day = false
        for (widget in HomeWidgets.placed(context)) {
            when (widget.kind) {
                Kind.MARKET -> {
                    day = true
                    for (index in listOf(Listing.NIFTY, Listing.SENSEX)) asked.putIfAbsent(index.key, index)
                }
                Kind.STOCK -> store.config(widget.id)?.listing?.let { asked.putIfAbsent(it.key, it) }
                Kind.LIST -> store.config(widget.id)?.listings?.forEach { asked.putIfAbsent(it.key, it) }
            }
        }
        if (asked.isEmpty()) return Outcome.NOTHING
        val now = System.currentTimeMillis()
        val board = store.board
        if (now - board.at in 0 until SAME_ASK_MS && asked.values.all { board.quote(it) != null }) {
            return Outcome.FRESH
        }
        return try {
            val answers = asked.values.chunked(ASK_MAX).mapIndexed { i, part ->
                get(account, part, withDay = day && i == 0)
            }
            store.answer(account.pass) { kept -> keep(kept, answers, day, now) }
            Outcome.FRESH
        } catch (_: Refused) {
            store.refuse(account.pass)
            Outcome.REFUSED
        } catch (_: Exception) {
            val retry = if (board.every > 0) board.every.coerceIn(LOOK_MIN_MS, RETRY_MS) else RETRY_MS
            store.answer(account.pass) { kept -> kept.put("next", now + retry).put("failed", now) }
            Outcome.FAILED
        }
    }

    /** Puts the answers on the board: a price that didn't come keeps the old one. */
    private fun keep(board: JSONObject, answers: List<JSONObject>, withDay: Boolean, now: Long) {
        val quotes = board.optJSONObject("quotes") ?: JSONObject()
        // The soonest any answer said (there's always one).
        var every = LOOK_MAX_MS
        for ((i, answer) in answers.withIndex()) {
            val at = time(answer.optString("at")) ?: now
            val refreshAt = time(answer.optString("refreshAt"))
            // The server's own clock both times: this phone's may be off.
            val wait = if (refreshAt == null) RETRY_MS else refreshAt - at
            every = minOf(every, wait.coerceIn(LOOK_MIN_MS, LOOK_MAX_MS))
            val list = answer.optJSONArray("quotes") ?: JSONArray()
            for (j in 0 until list.length()) {
                val quote = list.optJSONObject(j) ?: continue
                if (!quote.has("price")) continue
                quotes.put("${quote.optString("exchange")}:${quote.optString("token")}", quote.put("at", now))
            }
            // Null when the server can't work it out: no number rather than
            // a wrong one, or yesterday's.
            if (withDay && i == 0) board.put("day", answer.optJSONObject("day") ?: JSONObject.NULL)
        }
        board.put("quotes", quotes).put("at", now).put("next", now + every).put("every", every)
    }

    private fun get(account: Account, asked: List<Listing>, withDay: Boolean): JSONObject {
        val q = asked.joinToString(",") { "${it.exchange}:${it.token}:${it.name}" }
        val url = buildString {
            append(account.base.trimEnd('/'))
            append("/home-widgets?q=").append(URLEncoder.encode(q, "UTF-8"))
            if (withDay) append("&day=1")
        }
        val call = URL(url).openConnection() as HttpURLConnection
        try {
            call.connectTimeout = 6_000
            call.readTimeout = 8_000
            call.useCaches = false
            call.setRequestProperty("Accept", "application/json")
            call.setRequestProperty("Authorization", "Bearer ${account.pass}")
            call.setRequestProperty("User-Agent", "StockVirtueWidgets Android/${Build.VERSION.SDK_INT}")
            return when (val status = call.responseCode) {
                HttpURLConnection.HTTP_OK ->
                    JSONObject(call.inputStream.bufferedReader().use { it.readText() })
                HttpURLConnection.HTTP_UNAUTHORIZED, HttpURLConnection.HTTP_FORBIDDEN -> throw Refused()
                else -> throw IOException("The server answered $status")
            }
        } finally {
            call.disconnect()
        }
    }

    private fun time(iso: String): Long? =
        if (iso.isEmpty()) null else runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull()
}
