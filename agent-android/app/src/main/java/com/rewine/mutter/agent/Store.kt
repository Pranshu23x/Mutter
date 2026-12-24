package com.rewine.mutter.agent

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.UUID

/**
 * What the agent remembers: its task history (shown live in Mutter), the schedules Mutter set,
 * the server it asks and the user's token. shortcut: JSON in SharedPreferences, fine for
 * dozens of items; move to a database if history grows to thousands.
 */
object Store {
    private const val MAX_TASKS = 50
    private fun prefs(c: Context) = c.getSharedPreferences("agent", Context.MODE_PRIVATE)
    private fun array(c: Context, key: String) = JSONArray(prefs(c).getString(key, "[]"))
    private fun save(c: Context, key: String, a: JSONArray) = prefs(c).edit().putString(key, a.toString()).apply()

    fun serverUrl(c: Context): String = prefs(c).getString("server", "https://mutter-agent.pranshukr006.workers.dev")!!
    fun setServerUrl(c: Context, url: String) = prefs(c).edit().putString("server", url.trim().trimEnd('/')).apply()
    /**
     * The token the agent signs in with: its own (from the session's server, good for 30 days) while that is
     * valid, otherwise the Mutter login token Mutter last sent (which lasts an hour).
     */
    fun token(c: Context): String? {
        val own = prefs(c).getString("agentToken", null)
        val until = own?.split(".")?.getOrNull(2)?.toLongOrNull() ?: 0L
        return if (until > System.currentTimeMillis() + 60_000) own else prefs(c).getString("token", null)
    }
    /** Set when Start is tapped while the accessibility switch is off; read (once, within 5 minutes) when it comes on. */
    fun setStartPending(c: Context) = prefs(c).edit().putLong("startPending", System.currentTimeMillis()).apply()
    fun takeStartPending(c: Context): Boolean {
        val at = prefs(c).getLong("startPending", 0L)
        prefs(c).edit().remove("startPending").apply()
        return System.currentTimeMillis() - at < 5 * 60_000
    }
    fun setAgentToken(c: Context, token: String?) = prefs(c).edit().putString("agentToken", token?.ifBlank { null }).apply()
    /** Where to download a newer agent, or null when this one is current. Set from the server's config. */
    fun updateUrl(c: Context): String? = prefs(c).getString("updateUrl", null)
    fun setUpdateUrl(c: Context, url: String?) = prefs(c).edit().putString("updateUrl", url).apply()

    /** Reads the server's tuning and latest version (GET /api/agent/config); null when unreachable. */
    fun fetchConfig(c: Context): JSONObject? = runCatching {
        val conn = java.net.URL("${serverUrl(c)}/api/agent/config").openConnection() as java.net.HttpURLConnection
        conn.connectTimeout = 3000; conn.readTimeout = 3000
        val cfg = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
        setUpdateUrl(c, if (cfg.optInt("latestVersion") > BuildConfig.VERSION_CODE) cfg.optString("apkUrl") else null)
        cfg
    }.getOrNull()
    fun setToken(c: Context, token: String?) { if (!token.isNullOrBlank()) prefs(c).edit().putString("token", token).apply() }

    // ---- tasks, newest first ----

    @Synchronized fun startTask(c: Context, command: String, source: String, state: String = "running"): String {
        val id = UUID.randomUUID().toString()
        val all = array(c, "tasks")
        val next = JSONArray().put(JSONObject().put("id", id).put("command", command).put("source", source)
            .put("state", state).put("status", if (state == "queued") "Up next" else "Starting…").put("startedAt", System.currentTimeMillis()))
        for (i in 0 until minOf(all.length(), MAX_TASKS - 1)) next.put(all.get(i))
        save(c, "tasks", next)
        return id
    }

    /** Removes a task that turned out to be nothing: speech that wasn't meant for the agent. */
    @Synchronized fun removeTask(c: Context, id: String) {
        val all = array(c, "tasks")
        val kept = JSONArray()
        for (i in 0 until all.length()) if (all.getJSONObject(i).getString("id") != id) kept.put(all.get(i))
        save(c, "tasks", kept)
    }

    /** Live progress ("Tapping Send"), then the outcome once [state] is "done" or "failed". */
    @Synchronized fun updateTask(c: Context, id: String, status: String, state: String? = null) {
        val all = array(c, "tasks")
        for (i in 0 until all.length()) {
            val t = all.getJSONObject(i)
            if (t.getString("id") != id) continue
            t.put("status", status)
            if (state != null) t.put("state", state).put("finishedAt", System.currentTimeMillis())
        }
        save(c, "tasks", all)
    }

    /** Replaces a task's command with the user's finished sentence (it was recorded from their first words). */
    @Synchronized fun renameTask(c: Context, id: String, command: String) {
        val all = array(c, "tasks")
        for (i in 0 until all.length()) all.getJSONObject(i).takeIf { it.getString("id") == id }?.put("command", command)
        save(c, "tasks", all)
    }

    @Synchronized fun setState(c: Context, id: String, state: String) {
        val all = array(c, "tasks")
        for (i in 0 until all.length()) all.getJSONObject(i).takeIf { it.getString("id") == id }?.put("state", state)
        save(c, "tasks", all)
    }

    fun tasks(c: Context): JSONArray = array(c, "tasks")

    // ---- schedules: run [command] at hour:minute, every day or once ----

    @Synchronized fun addSchedule(c: Context, command: String, hour: Int, minute: Int, daily: Boolean): String {
        require(hour in 0..23 && minute in 0..59 && command.isNotBlank()) { "bad schedule" }
        val id = UUID.randomUUID().toString()
        val all = array(c, "schedules")
        all.put(JSONObject().put("id", id).put("command", command.trim()).put("hour", hour).put("minute", minute)
            .put("daily", daily).put("next", nextTime(hour, minute)))
        save(c, "schedules", all)
        return id
    }

    @Synchronized fun removeSchedule(c: Context, id: String) {
        val all = array(c, "schedules")
        val kept = JSONArray()
        for (i in 0 until all.length()) if (all.getJSONObject(i).getString("id") != id) kept.put(all.get(i))
        save(c, "schedules", kept)
    }

    fun schedules(c: Context): JSONArray = array(c, "schedules")

    /** Takes the schedules due by [now] out of the queue: daily ones move to tomorrow, one-offs go. */
    @Synchronized fun takeDue(c: Context, now: Long = System.currentTimeMillis()): List<String> {
        val all = array(c, "schedules")
        val kept = JSONArray()
        val due = ArrayList<String>()
        for (i in 0 until all.length()) {
            val s = all.getJSONObject(i)
            if (s.getLong("next") > now + 60_000) { kept.put(s); continue }
            due.add(s.getString("command"))
            if (s.getBoolean("daily")) kept.put(s.put("next", nextTime(s.getInt("hour"), s.getInt("minute"), now + 60_000)))
        }
        save(c, "schedules", kept)
        return due
    }

    /** The next moment the clock reads hour:minute, after [from]. */
    fun nextTime(hour: Int, minute: Int, from: Long = System.currentTimeMillis()): Long {
        val cal = Calendar.getInstance().apply {
            timeInMillis = from
            set(Calendar.HOUR_OF_DAY, hour); set(Calendar.MINUTE, minute); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0)
        }
        if (cal.timeInMillis <= from) cal.add(Calendar.DAY_OF_YEAR, 1)
        return cal.timeInMillis
    }
}
