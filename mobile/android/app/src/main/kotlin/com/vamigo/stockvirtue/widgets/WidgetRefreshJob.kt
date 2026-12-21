package com.vamigo.stockvirtue.widgets

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import kotlin.random.Random

/**
 * The widgets' own time: Android's JobScheduler starts this when the server
 * said to look again (GET /home-widgets' refreshAt): every minute while a
 * market they show is open. WorkManager isn't used: it would start its
 * database for each look (MainApplication.kt keeps it from starting with the
 * app), and the ads SDK pins it to an old version.
 *
 * A look is due after its wait, and Android starts it then if the phone is
 * awake. With the screen off it waits for the screen to come on (so the
 * widgets are new as soon as someone looks), or for its deadline, when it
 * wakes the phone: a minute on while the screen was on, a quarter of an hour
 * while it was off. So a phone in a pocket looks every 15 minutes or so, and
 * one in use every minute.
 *
 * The jobs don't wait for a network: Android 15 and later turn away a job
 * that does with a deadline this close, and a job without a deadline Android
 * may hold back for hours (until the phone charges, say). Without a network
 * a look fails at once and the widgets say they're offline.
 */
class WidgetRefreshJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        val app = applicationContext
        val main = Handler(Looper.getMainLooper())
        val done = {
            jobFinished(params, false)
            // Once this one is off Android's books: planned under the same id
            // before that, the next look would stop this one instead.
            main.post { plan(app) }
        }
        // Started with the screen off (the phone woke for something else)
        // and looked lately: new prices nobody sees can wait for the screen.
        if (params.jobId == TIMED && !screenOn(app) &&
            System.currentTimeMillis() - WidgetStore(app).board.at < DARK_EVERY_MS
        ) {
            main.post { done() }
        } else {
            HomeWidgets.refresh(app) { done() }
        }
        return true
    }

    // Android needs the phone for something else: again when it can.
    override fun onStopJob(params: JobParameters) = true

    companion object {
        private const val TAG = "HomeWidgets"

        // Far above the ids WorkManager counts up from 0 for the ads SDK's
        // jobs, which share this app's JobScheduler.
        private const val TIMED = 2_000_000_101
        private const val SOON = 2_000_000_102

        private const val MIN_WAIT_MS = 60_000L
        private const val MAX_WAIT_MS = 24 * 60 * 60_000L

        /** Waits up to this long are a market's every-minute looks. */
        private const val SHORT_WAIT_MS = 2 * 60_000L

        /**
         * Phones look within this much of each other, not all at once: just
         * after the opening most look for the first time in hours. After
         * that each keeps its own second of the minute, give or take
         * [JITTER_MS].
         */
        private const val SPREAD_MS = 60_000L
        private const val JITTER_MS = 2_000L

        /** A look planned while the screen is on runs at most this late. */
        private const val AWAKE_SLACK_MS = 30_000L

        /** With the screen off, a look this often at most. */
        private const val DARK_EVERY_MS = 15 * 60_000L

        private fun scheduler(context: Context) = context.getSystemService(JobScheduler::class.java)

        private fun ready(context: Context) =
            WidgetStore(context).account?.usable == true && HomeWidgets.placed(context).isNotEmpty()

        private fun screenOn(context: Context) =
            context.getSystemService(PowerManager::class.java)?.isInteractive != false

        /** The next timed look, from the board; none without widgets or a pass. */
        fun plan(context: Context) {
            val jobs = scheduler(context) ?: return
            if (!ready(context)) return cancel(context)
            val now = System.currentTimeMillis()
            val next = WidgetStore(context).board.next.takeIf { it > 0 } ?: now
            val wait = (next - now).coerceIn(MIN_WAIT_MS, MAX_WAIT_MS)
            val latency = wait + Random.nextLong(if (wait <= SHORT_WAIT_MS) JITTER_MS else SPREAD_MS)
            val slack = if (screenOn(context)) AWAKE_SLACK_MS else DARK_EVERY_MS
            schedule(jobs, context, TIMED, latency, slack)
        }

        /** A look as soon as Android starts it (after [delayMs]). */
        fun soon(context: Context, delayMs: Long = 0) {
            val jobs = scheduler(context) ?: return
            if (!ready(context)) return
            schedule(jobs, context, SOON, delayMs, AWAKE_SLACK_MS)
        }

        fun cancel(context: Context) {
            val jobs = scheduler(context) ?: return
            jobs.cancel(TIMED)
            jobs.cancel(SOON)
        }

        private fun job(context: Context, id: Int, latency: Long) =
            JobInfo.Builder(id, ComponentName(context, WidgetRefreshJob::class.java))
                .setMinimumLatency(latency)

        private fun schedule(jobs: JobScheduler, context: Context, id: Int, latency: Long, slack: Long) {
            val info = try {
                job(context, id, latency).setOverrideDeadline(latency + slack).build()
            } catch (_: IllegalArgumentException) {
                // A deadline this close turned away after all: without one.
                job(context, id, latency).build()
            }
            try {
                jobs.schedule(info)
            } catch (e: RuntimeException) {
                // Android's limit on an app's jobs: the next app visit plans again.
                Log.w(TAG, "Widget refresh not planned", e)
            }
        }
    }
}
