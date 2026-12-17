package com.vamigo.stockvirtue

import android.app.Application
import androidx.work.Configuration

class MainApplication : Application(), Configuration.Provider {
    override fun onCreate() {
        super.onCreate()
        registerActivityLifecycleCallbacks(WebRest(this))
    }

    // WorkManager runs the ads SDK's background jobs; nothing else here uses
    // it. Left to itself it starts with the app and goes through its database
    // at every launch, while the first screen is loading. With this (Android's
    // "on-demand initialization") it starts when something first asks for it,
    // also when Android wakes the app for one of those jobs.
    // AndroidManifest.xml takes its own start out.
    override fun getWorkManagerConfiguration() = Configuration.Builder().build()
}
