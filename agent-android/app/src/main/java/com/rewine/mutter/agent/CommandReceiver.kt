package com.rewine.mutter.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * The bridge from the Mutter app (Play Store). Protected in the manifest by the signature
 * permission RUN_AGENT, so only an app signed with the same key can send these:
 *   RUN              command, source ("voice" | "app"), token
 *   SCHEDULE_ADD     command, hour, minute, daily
 *   SCHEDULE_REMOVE  id
 */
class CommandReceiver : BroadcastReceiver() {
    companion object {
        const val RUN = "com.rewine.mutter.agent.RUN"
        const val SCHEDULE_ADD = "com.rewine.mutter.agent.SCHEDULE_ADD"
        const val SCHEDULE_REMOVE = "com.rewine.mutter.agent.SCHEDULE_REMOVE"
        /** The words so far while the user is still speaking (held bubble): the loop can start before they finish. */
        const val PARTIAL = "com.rewine.mutter.agent.PARTIAL"
        /** The user cancelled while speaking. */
        const val STOP = "com.rewine.mutter.agent.STOP"
        /** The user closed the conversation: the agent turns its accessibility off once it is idle. */
        const val SESSION_END = "com.rewine.mutter.agent.SESSION_END"
    }

    override fun onReceive(context: Context, intent: Intent) {
        Store.setToken(context, intent.getStringExtra("token"))
        when (intent.action) {
            RUN -> {
                val command = intent.getStringExtra("command")?.trim().orEmpty().take(500)
                if (command.isEmpty()) return
                val source = intent.getStringExtra("source") ?: "app"
                val service = AgentService.instance
                if (service == null) {
                    val id = Store.startTask(context, command, source)
                    Store.updateTask(context, id, "Turn on Mutter Agent in Accessibility settings", "failed")
                    return
                }
                // As with speech in Stardive, a new instruction interrupts (or corrects) the one running.
                service.submit(command, source)
            }
            PARTIAL -> intent.getStringExtra("text")?.take(500)?.let { AgentService.instance?.partial(it) }
            STOP -> AgentService.instance?.stopTask()
            SESSION_END -> AgentService.instance?.turnOffWhenIdle(AgentService.OFF_AFTER_SESSION_MS)
            SCHEDULE_ADD -> {
                runCatching {
                    Store.addSchedule(context, intent.getStringExtra("command").orEmpty().take(500),
                        intent.getIntExtra("hour", -1), intent.getIntExtra("minute", -1), intent.getBooleanExtra("daily", true))
                }.onFailure { Log.w("MutterAgent", "schedule refused: ${it.message}") }
                Scheduler.arm(context)
            }
            SCHEDULE_REMOVE -> {
                Store.removeSchedule(context, intent.getStringExtra("id").orEmpty())
                Scheduler.arm(context)
            }
        }
    }
}
