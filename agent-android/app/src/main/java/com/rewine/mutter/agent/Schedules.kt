package com.rewine.mutter.agent

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/** Wakes the agent for the next scheduled task. */
object Scheduler {
    fun arm(c: Context) {
        val alarms = c.getSystemService(AlarmManager::class.java)
        val pi = PendingIntent.getBroadcast(c, 0, Intent(c, ScheduleReceiver::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val all = Store.schedules(c)
        val next = (0 until all.length()).minOfOrNull { all.getJSONObject(it).getLong("next") }
        if (next == null) { alarms.cancel(pi); return }
        // Exact when the user allowed it (Settings > Alarms & reminders); otherwise Android may run it a few minutes late.
        if (alarms.canScheduleExactAlarms()) alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pi)
        else alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next, pi)
    }
}

/** Runs the tasks that are due (one at a time), then sets the alarm for the next. Also re-arms after a reboot. */
class ScheduleReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) {
            val due = Store.takeDue(context)
            for (command in due) {
                val service = AgentService.instance
                service?.submit(command, "schedule")
                val started = service != null
                if (!started) {
                    val id = Store.startTask(context, command, "schedule")
                    Store.updateTask(context, id, "Mutter Agent was off in Accessibility settings", "failed")
                }
                Log.d("MutterAgent", "scheduled: $command -> started=$started")
            }
        }
        Scheduler.arm(context)
    }
}
