package com.vamigo.stockvirtue.widgets

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import kotlin.random.Random

/**
 * The widgets' own time: Android's JobScheduler starts this when the server
 * said to look again (GET /home-widgets' refreshAt), once there's a network,
 * and lets a sleeping phone sleep. WorkManager isn't used: it would start its
 * database for each look (MainApplication.kt keeps it from starting with the
 * app), and the ads SDK pins it to an old version.
 */
class WidgetRefreshJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        val app = applicationContext
        HomeWidgets.refresh(app) {
            jobFinished(params, false)
            // Once this one is off Android's books: planned under the same id
            // before that, the next look would stop this one instead.
            Handler(Looper.getMainLooper()).post { plan(app) }
        }
        return true
    }

    // The network went, or Android needs the phone: again when it can.
    override fun onStopJob(params: JobParameters) = true

    companion object {
        private const val TAG = "HomeWidgets"

        // Far above the ids WorkManager counts up from 0 for the ads SDK's
        // jobs, which share this app's JobScheduler.
        private const val TIMED = 2_000_000_101
        private const val SOON = 2_000_000_102

        private const val MIN_WAIT_MS = 60_000L
        private const val MAX_WAIT_MS = 24 * 60 * 60_000L

        /** Phones look within this much of each other, not all at once. */
        private const val SPREAD_MS = 3 * 60_000L

        private fun scheduler(context: Context) = context.getSystemService(JobScheduler::class.java)

        private fun ready(context: Context) =
            WidgetStore(context).account?.usable == true && HomeWidgets.placed(context).isNotEmpty()

        /** The next timed look, from the board; none without widgets or a pass. */
        fun plan(context: Context) {
            val jobs = scheduler(context) ?: return
            if (!ready(context)) return cancel(context)
            val now = System.currentTimeMillis()
            val next = WidgetStore(context).board.next.takeIf { it > 0 } ?: now
            val wait = (next - now).coerceIn(MIN_WAIT_MS, MAX_WAIT_MS) + Random.nextLong(SPREAD_MS)
            schedule(jobs, job(context, TIMED).setMinimumLatency(wait))
        }

        /** A look as soon as there's a network (after [delayMs]). */
        fun soon(context: Context, delayMs: Long = 0) {
            val jobs = scheduler(context) ?: return
            if (!ready(context)) return
            schedule(jobs, job(context, SOON).setMinimumLatency(delayMs))
        }

        fun cancel(context: Context) {
            val jobs = scheduler(context) ?: return
            jobs.cancel(TIMED)
            jobs.cancel(SOON)
        }

        private fun job(context: Context, id: Int) =
            JobInfo.Builder(id, ComponentName(context, WidgetRefreshJob::class.java))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)

        private fun schedule(jobs: JobScheduler, job: JobInfo.Builder) {
            try {
                jobs.schedule(job.build())
            } catch (e: RuntimeException) {
                // Android's limit on an app's jobs: the next app visit plans again.
                Log.w(TAG, "Widget refresh not planned", e)
            }
        }
    }
}
