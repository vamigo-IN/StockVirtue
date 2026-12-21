package com.vamigo.stockvirtue.widgets

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import android.widget.RemoteViewsService

/**
 * A list widget's rows before Android 12, which has no other way to hand a
 * widget a list that scrolls (from 12 they go with the widget itself: see
 * WidgetViews.list).
 */
class WidgetListService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory = Rows(
        applicationContext,
        intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID),
    )

    private class Rows(private val context: Context, private val id: Int) : RemoteViewsFactory {
        private var listings: List<Listing> = emptyList()
        private var views: WidgetViews? = null

        // Called after each HomeWidgets.draw (notifyAppWidgetViewDataChanged).
        override fun onDataSetChanged() {
            listings = WidgetStore(context).config(id)?.listings.orEmpty()
            views = WidgetViews(context)
        }

        override fun getCount() = listings.size

        override fun getViewAt(position: Int): RemoteViews? =
            listings.getOrNull(position)?.let { views?.row(it) }

        override fun getItemId(position: Int) =
            listings.getOrNull(position)?.let { views?.rowId(it) } ?: position.toLong()

        override fun hasStableIds() = true
        override fun getViewTypeCount() = 1
        override fun getLoadingView(): RemoteViews? = null
        override fun onCreate() {}
        override fun onDestroy() {}
    }
}
