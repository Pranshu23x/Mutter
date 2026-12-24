package com.rewine.mutter.agent

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import org.json.JSONObject

/**
 * Read-only view for Mutter: content://com.rewine.mutter.agent.data/{tasks|schedules|state}
 * returns one row with one "json" column. The manifest guards it with the RUN_AGENT signature
 * permission, so only an app signed with the same key can read it.
 */
class AgentProvider : ContentProvider() {
    override fun onCreate() = true

    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, args: Array<out String>?, sort: String?): Cursor? {
        val c = context ?: return null
        val json = when (uri.lastPathSegment) {
            "tasks" -> Store.tasks(c).toString()
            "schedules" -> Store.schedules(c).toString()
            "state" -> JSONObject().put("serviceOn", AgentService.instance != null).put("server", Store.serverUrl(c))
                .put("version", BuildConfig.VERSION_CODE).put("updateAvailable", Store.updateUrl(c) != null)
                .put("status", AgentService.instance?.statusLine ?: "").put("speaking", AgentService.instance?.isSpeaking == true).toString()
            else -> return null
        }
        return MatrixCursor(arrayOf("json")).apply { addRow(arrayOf(json)) }
    }

    override fun getType(uri: Uri): String? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, args: Array<out String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?) = 0
}
