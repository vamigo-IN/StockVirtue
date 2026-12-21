package com.vamigo.stockvirtue.widgets

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject

/**
 * What the widgets remember between updates, in the app's own storage
 * (backups are off for the whole app). The app, a tap on a widget and the
 * timed job all write, so every change takes the one lock.
 */
class WidgetStore(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("home_widgets", Context.MODE_PRIVATE)

    val account: Account?
        get() = read(ACCOUNT)?.let { runCatching { Account(it) }.getOrNull() }

    val board: Board get() = Board(read(BOARD) ?: JSONObject())

    fun config(id: Int): Config? = Config.of(prefs.getString(widget(id), null))

    /** Sets what widget [id] shows; null takes it back to "Tap to choose". */
    fun setConfig(id: Int, config: Config?) {
        synchronized(LOCK) {
            val edit = prefs.edit()
            if (config == null) edit.remove(widget(id)) else edit.putString(widget(id), config.json.toString())
            edit.commit()
        }
    }

    /** Widgets taken off the home screen. */
    fun forget(ids: IntArray) {
        synchronized(LOCK) {
            val edit = prefs.edit()
            for (id in ids) edit.remove(widget(id))
            edit.commit()
        }
    }

    /**
     * The person signed in on this phone ([account] from the app), or null
     * once they signed out. Signing out, or someone else signing in, takes
     * away what was theirs: the day's profit and their lists' stocks. The
     * lists stay chosen, for when the same person signs in again.
     */
    fun setAccount(account: JSONObject?) {
        synchronized(LOCK) {
            val before = this.account
            val edit = prefs.edit()
            if (account == null) edit.remove(ACCOUNT) else edit.putString(ACCOUNT, account.toString())
            if (account == null || before?.user != account.optString("user")) {
                edit.remove(BOARD)
                for ((key, value) in prefs.all) {
                    if (!key.startsWith(WIDGET)) continue
                    val config = Config.of(value as? String) ?: continue
                    if (config.kind != Kind.LIST) continue
                    edit.putString(
                        key,
                        JSONObject().put("kind", Kind.LIST.id).put("listId", config.listId).toString(),
                    )
                }
            }
            edit.commit()
        }
    }

    /** The server turned [pass] away (unless the app has replaced it). */
    fun refuse(pass: String) {
        synchronized(LOCK) {
            val json = read(ACCOUNT)
            if (json == null || json.optString("pass") != pass) return
            prefs.edit().putString(ACCOUNT, json.put("refused", true).toString()).commit()
        }
    }

    /**
     * Changes the board with what the server said to [pass]: not when the
     * person signed out (or someone else signed in) while it was asked.
     */
    fun answer(pass: String, change: (JSONObject) -> Unit): Boolean {
        synchronized(LOCK) {
            if (account?.pass != pass) return false
            val board = read(BOARD) ?: JSONObject()
            change(board)
            prefs.edit().putString(BOARD, board.toString()).commit()
            return true
        }
    }

    /**
     * Prices the app already has ([seed]: GET /home-widgets' quotes), so a
     * widget it places shows one at once: only where the board has none
     * newer.
     */
    fun seed(seed: String?, now: Long) {
        val quotes = seed?.let { runCatching { JSONArray(it) }.getOrNull() } ?: return
        synchronized(LOCK) {
            val board = read(BOARD) ?: JSONObject()
            val kept = board.optJSONObject("quotes") ?: JSONObject()
            for (i in 0 until quotes.length()) {
                val quote = quotes.optJSONObject(i) ?: continue
                val key = "${quote.optString("exchange")}:${quote.optString("token")}"
                if (!quote.has("price") || kept.has(key)) continue
                kept.put(key, quote.put("at", now))
            }
            prefs.edit().putString(BOARD, board.put("quotes", kept).toString()).commit()
        }
    }

    /**
     * A widget the app asked the launcher to place. Some launchers never say
     * when it's placed, so the next new widget of its kind takes it (while
     * it's fresh: the person may have said no).
     */
    fun wait(config: Config, now: Long) {
        synchronized(LOCK) {
            prefs.edit()
                .putString(WAITING, JSONObject().put("config", config.json).put("at", now).toString())
                .commit()
        }
    }

    fun takeWaiting(kind: Kind, now: Long): Config? {
        synchronized(LOCK) {
            val waiting = read(WAITING) ?: return null
            val config = Config.of(waiting.optJSONObject("config")?.toString())
            if (now - waiting.optLong("at") > WAIT_MS || config == null) {
                prefs.edit().remove(WAITING).commit()
                return null
            }
            if (config.kind != kind) return null
            prefs.edit().remove(WAITING).commit()
            return config
        }
    }

    /** The app placed it after all (the launcher said so). */
    fun stopWaiting() {
        synchronized(LOCK) { prefs.edit().remove(WAITING).commit() }
    }

    private fun read(key: String): JSONObject? =
        prefs.getString(key, null)?.let { runCatching { JSONObject(it) }.getOrNull() }

    private fun widget(id: Int) = "$WIDGET$id"

    private companion object {
        val LOCK = Any()
        const val ACCOUNT = "account"
        const val BOARD = "board"
        const val WAITING = "waiting"
        const val WIDGET = "widget."
        const val WAIT_MS = 5 * 60_000L
    }
}
