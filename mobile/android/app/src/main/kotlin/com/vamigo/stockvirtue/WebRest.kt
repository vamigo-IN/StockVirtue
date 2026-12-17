package com.vamigo.stockvirtue

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import com.google.android.gms.ads.BaseAdView
import com.google.android.gms.ads.MobileAds

// The app's web pages (ads, the TradingView chart) rest while the app is off
// the screen. Their scripts otherwise go on until Android stops the app: the
// ads SDK's, in a page that never shows, has the ads measured again every
// second or two, reading the phone's volume each time. The Flutter plugins
// don't tell them that the app was left.
class WebRest(private val app: Application) : Application.ActivityLifecycleCallbacks {
    // How many of the app's screens are in view. An ad that fills the phone
    // is one too: it covers MainActivity, and must go on running.
    private var inView = 0

    // Script timers are one switch for all the web pages of an app, and it
    // takes a page to reach it: this one, which stays empty.
    private var switch: WebView? = null
    private var resting = false

    override fun onActivityStarted(activity: Activity) {
        inView++
        if (resting) {
            resting = false
            switch?.resumeTimers()
        }
        eachView(activity.window.decorView) { if (it is BaseAdView) it.resume() }
    }

    override fun onActivityStopped(activity: Activity) {
        inView--
        var pages = adsStarted()
        eachView(activity.window.decorView) {
            if (it is BaseAdView) it.pause()
            if (it is WebView) pages = true
        }
        if (inView > 0 || !pages) return
        try {
            val page = switch ?: WebView(app).also { switch = it }
            page.pauseTimers()
            resting = true
        } catch (e: Exception) {
            // Android is just replacing its WebView: no page runs either.
            Log.w("WebRest", "Web pages not rested", e)
        }
    }

    // It throws while the ads SDK hasn't been started (ads are off, or
    // nobody has signed in).
    private fun adsStarted() = try {
        MobileAds.getInitializationStatus() != null
    } catch (e: IllegalStateException) {
        false
    }

    private fun eachView(view: View, act: (View) -> Unit) {
        act(view)
        if (view is ViewGroup) {
            for (i in 0 until view.childCount) eachView(view.getChildAt(i), act)
        }
    }

    override fun onActivityCreated(activity: Activity, state: Bundle?) {}
    override fun onActivityResumed(activity: Activity) {}
    override fun onActivityPaused(activity: Activity) {}
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) {}
    override fun onActivityDestroyed(activity: Activity) {}
}
