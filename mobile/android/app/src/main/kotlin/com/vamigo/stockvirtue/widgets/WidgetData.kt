package com.vamigo.stockvirtue.widgets

import org.json.JSONArray
import org.json.JSONObject

// What the home-screen widgets show, as JSON. The app writes it
// (lib/features/home_widgets/), WidgetStore keeps it, and a tap hands a
// listing back to the app to open its page.

/** The three kinds, by the class the phone knows each one by. */
enum class Kind(val id: String, val provider: Class<out PriceWidget>) {
    STOCK("stock", StockWidget::class.java),
    LIST("list", ListWidget::class.java),
    MARKET("market", MarketWidget::class.java);

    companion object {
        fun of(id: String?) = entries.firstOrNull { it.id == id }
    }
}

/** A widget on the home screen. */
class Placed(val id: Int, val kind: Kind)

/** A share, an index or a contract, with what the app's pages open it by. */
class Listing(val json: JSONObject) {
    val exchange: String = json.getString("exchange")
    val token: String = json.getString("symboltoken")
    val key = "$exchange:$token"

    /** "RELIANCE", "Nifty 50"; for a contract, what it's on. */
    val label: String = json.optString("label").ifEmpty { json.optString("symbol") }

    /** What else tells it apart, often nothing: "BSE", "30 Dec 26000 CE". */
    val detail: String = json.optString("detail")

    /** An index is in points, not rupees. */
    val isIndex = json.optBoolean("index")

    /** Finds a share again after NSE renumbers it; empty for a contract. */
    val name: String = json.optString("name")

    companion object {
        fun of(json: JSONObject?) = json?.let { runCatching { Listing(it) }.getOrNull() }

        fun list(array: JSONArray?) = buildList {
            if (array != null) {
                for (i in 0 until array.length()) of(array.optJSONObject(i))?.let(::add)
            }
        }

        private fun index(exchange: String, token: String, symbol: String, label: String) =
            Listing(
                JSONObject()
                    .put("exchange", exchange)
                    .put("symboltoken", token)
                    .put("symbol", symbol)
                    .put("tradingsymbol", symbol)
                    .put("label", label)
                    .put("name", symbol)
                    .put("index", true)
            )

        /** The market widget's two. */
        val NIFTY = index("NSE", "99926000", "NIFTY", "Nifty 50")
        val SENSEX = index("BSE", "99919000", "SENSEX", "Sensex")
    }
}

/** What one widget was set to show. */
class Config(val json: JSONObject) {
    val kind = Kind.of(json.optString("kind"))

    /** A stock widget's. */
    val listing = Listing.of(json.optJSONObject("listing"))

    /** A list widget's: the watchlist (the app's id), its name and stocks. */
    val listId: String = json.optString("listId")
    val title: String = json.optString("title")
    val listings = Listing.list(json.optJSONArray("listings"))

    /** A market widget's: the person's amounts hidden. */
    val hide = json.optBoolean("hide")

    fun hiding(hide: Boolean) = Config(JSONObject(json.toString()).put("hide", hide))

    companion object {
        fun of(text: String?) = text?.let { runCatching { Config(JSONObject(it)) }.getOrNull() }

        fun market() = Config(JSONObject().put("kind", Kind.MARKET.id).put("hide", false))
    }
}

/** A price as the server gave it (GET /home-widgets), and when it came. */
class Quote(json: JSONObject) {
    val price = json.getDouble("price")
    val change = json.optDouble("change", 0.0)
    val changePct = json.optDouble("changePct", 0.0)

    /** Its market was open, so the price could still move. */
    val open = json.optBoolean("open")
    val at = json.optLong("at")
}

/** What the person's own account made on a trading day. */
class Day(json: JSONObject) {
    /** The trading day, in India: "2026-12-18". */
    val date: String = json.getString("date")
    val profit = json.getDouble("profit")
    val profitPct = json.optDouble("profitPct", 0.0)
}

/** What the server last said, kept for drawing. */
class Board(json: JSONObject) {
    private val quotes = json.optJSONObject("quotes") ?: JSONObject()

    fun quote(listing: Listing): Quote? =
        quotes.optJSONObject(listing.key)?.let { runCatching { Quote(it) }.getOrNull() }

    val day: Day? = json.optJSONObject("day")?.let { runCatching { Day(it) }.getOrNull() }

    /** When the server last answered, by this phone's clock; 0 for never. */
    val at = json.optLong("at")

    /** When to ask again, by this phone's clock; 0 for at once. */
    val next = json.optLong("next")

    /**
     * How long the server last said to wait (a minute while a market is
     * open); 0 before it ever answered. A failed ask tries again this soon.
     */
    val every = json.optLong("every")

    /** The last ask failed (no network, or the server): these prices are old. */
    val failed = json.optLong("failed") > at
}

/** Whose widgets these are, and the pass they fetch with. */
class Account(json: JSONObject) {
    val user: String = json.getString("user")

    /** The API, as the app has it: "https://api.stockvirtue.com/api". */
    val base: String = json.getString("base")
    val pass: String = json.getString("pass")

    /** When the app took the pass (POST /home-widgets/token). */
    val since = json.optLong("since")

    /** The server turned it away: only the app can get a new one. */
    val refused = json.optBoolean("refused")

    /** Can ask the server. */
    val usable get() = !refused
}
