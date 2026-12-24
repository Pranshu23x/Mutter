package com.rewine.mutter.agent

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.util.Log

/**
 * The agent's session: from Start until the user stops it (in the app, from the Stop on the cloud at the top
 * of the screen, or from this notification), the agent listens all the time over one live connection, and
 * whatever is said goes to it: the words so far as partials (so a task can start two words in), and each
 * finished sentence as an instruction. A foreground service, because Android lets an app use the microphone
 * in the background only from one.
 */
class TalkService : Service() {
    companion object {
        @Volatile var running = false
            private set
        /** The session's state for the cloud and the app: "Listening", "Reconnecting…", or why it can't listen. */
        @Volatile var state = ""
            private set
        /** Mutter hands the agent its login with each bubble use; the agent then keeps its own for 30 days. */
        const val SIGN_IN_NEEDED = "Sign-in needed: hold the Mutter bubble once, then tap Start again."
        private const val ACTION_STOP = "com.rewine.mutter.agent.STOP_SESSION"

        fun start(context: Context) { context.startForegroundService(Intent(context, TalkService::class.java)) }
        fun stop(context: Context) { context.stopService(Intent(context, TalkService::class.java)) }
    }

    private var session: LiveSession? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { stopSelf(); return START_NOT_STICKY }
        val channel = NotificationChannel("talk", "Mutter Agent session", NotificationManager.IMPORTANCE_LOW)
        getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        val stop = PendingIntent.getService(this, 1, Intent(this, TalkService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(this, "talk")
            .setContentTitle("Mutter Agent is on")
            .setContentText("Listening. Say what to do; tap Stop to end the session.")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Stop", stop).build())
            .build()
        // Android refuses a microphone service that isn't started from the app on screen (after the system
        // restarted it, say): then the session simply ends, and Start begins a new one.
        if (runCatching { startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE) }.isFailure) {
            Log.w("MutterAgent", "session: Android refused the microphone; ending it")
            stopSelf(); return START_NOT_STICKY
        }
        if (session == null) {
            running = true
            session = LiveSession(this,
                onPartial = { AgentService.instance?.partial(it) },
                onSentence = { AgentService.instance?.submit(it, "voice") },
                onState = { state = it; AgentService.instance?.sessionChanged() },
                onSignedOut = {
                    android.widget.Toast.makeText(this, SIGN_IN_NEEDED, android.widget.Toast.LENGTH_LONG).show()
                    stopSelf()
                },
            ).also { it.start() }
            state = "Connecting…"
            AgentService.instance?.sessionChanged()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        session?.stop()
        session = null
        running = false
        state = ""
        AgentService.instance?.sessionChanged()
        super.onDestroy()
    }
}
