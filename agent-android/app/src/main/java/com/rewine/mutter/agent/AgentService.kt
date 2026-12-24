package com.rewine.mutter.agent

import android.accessibilityservice.AccessibilityService
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import com.rewine.mutter.agent.stardive.AgentLoop
import com.rewine.mutter.agent.stardive.AgentLoopConfig
import com.rewine.mutter.agent.stardive.AgentPhase
import com.rewine.mutter.agent.stardive.AgentStatus
import com.rewine.mutter.agent.stardive.AndroidPhone
import com.rewine.mutter.agent.stardive.Presets
import com.rewine.mutter.agent.stardive.TaskMetrics
import java.util.Locale
import java.util.concurrent.Executors

/**
 * The agent session on the phone: the Android counterpart of Stardive's SessionController. Utterances
 * (from the Mutter bubble, Mutter's app, schedules or the Talk session) go into Stardive's AgentLoop,
 * which drives this accessibility service through AndroidPhone. Its statuses show on a pill at the
 * top of the screen (Stardive: the Dynamic Island) with Stop, and Cancel during a countdown; answers
 * are spoken; each task is recorded for Mutter's task list.
 */
class AgentService : AccessibilityService() {

    companion object {
        @Volatile var instance: AgentService? = null
        private const val TAG = "MutterAgent"
        /** Quiet time after a finished task before accessibility goes off (the user may still ask a follow-up). */
        const val OFF_AFTER_TASK_MS = 60_000L
        /** After the user closes the conversation. */
        const val OFF_AFTER_SESSION_MS = 3_000L
    }

    private val main = Handler(Looper.getMainLooper())
    private val setup = Executors.newSingleThreadExecutor()
    private var loop: AgentLoop? = null
    private var loopToken: String? = null
    private var voice: Voice? = null
    private var cursor: Cursor? = null
    /** What the agent is doing now, for Mutter's panel. */
    @Volatile var statusLine = ""
        private set
    val isSpeaking: Boolean get() = voice?.speaking == true
    /** The Store record of the task in progress, updated from the loop's statuses and closed by its metrics. */
    @Volatile private var taskId: String? = null
    private var lastSpokenCountdown: String? = null
    private var lastDetail = ""

    override fun onServiceConnected() {
        instance = this
        voice = Voice(this)
        cursor = Cursor(this)
        // Start was tapped while this switch was off: back to the app, which starts the session.
        if (Store.takeStartPending(this)) {
            startActivity(android.content.Intent(this, MainActivity::class.java)
                .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK).putExtra("startSession", true))
        } else if (TalkService.running) sessionChanged()
    }

    override fun onDestroy() {
        instance = null
        loop?.close()
        loop = null
        hideOverlay()
        cursor?.hide()
        voice?.shutdown()
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {}
    override fun onInterrupt() { loop?.stop() }

    /**
     * A finished utterance. As in Stardive's SessionController, speech always goes to the loop: while a
     * task is running (or within a few seconds of it) it corrects or extends that task, otherwise it
     * starts a new one. `source` is who asked ("voice", "app", "schedule"); typed and scheduled requests
     * are always new tasks and start from the home screen, so the agent doesn't act on Mutter's own screen.
     */
    fun submit(command: String, source: String) {
        val text = command.trim()
        if (text.isEmpty()) return
        stayOn()
        setup.execute {
            val current = loopFor(Store.token(this)) ?: return@execute
            if (source == "voice") {
                warm()
                speaking = false
                // The record started from this sentence's first words; it now gets the whole sentence.
                if (taskId == null) taskId = Store.startTask(this, text, source) else Store.renameTask(this, taskId!!, text)
                current.handleUtterance(text)
            } else {
                taskId?.let { Store.updateTask(this, it, "Replaced by a new request", "failed") }
                taskId = Store.startTask(this, text, source)
                performGlobalAction(GLOBAL_ACTION_HOME)
                Thread.sleep(800)
                current.handleUtterance(text, fresh = true)
            }
        }
    }

    /** The words of the sentence in progress, as Stardive's speech pipeline hands them to the loop. */
    fun partial(text: String) {
        stayOn()
        setup.execute {
            val current = loopFor(Store.token(this)) ?: return@execute
            if (!speaking && text.trim().split(Regex("\\s+")).size >= 2) {
                speaking = true
                warm()
                voice?.interrupt() // the user talking over the agent interrupts its speech, as in a conversation
                if (taskId == null) taskId = Store.startTask(this, text, "voice")
            }
            current.handlePartial(text)
        }
    }

    @Volatile private var warmedAt = 0L

    /** Opens the connection to the agent server while the user is still speaking, so the first model request skips the handshake. */
    private fun warm() {
        val now = System.currentTimeMillis()
        if (now - warmedAt < 20_000) return
        warmedAt = now
        Thread { Store.fetchConfig(this) }.start()
    }

    /** Halts the current task and any countdown. */
    fun stopTask() { setup.execute { speaking = false; loop?.stop() } }

    // ---- the session (TalkService): while it runs, the cloud stays at the top showing it listens ----

    /** The session started, ended or changed state ("Reconnecting…"). */
    fun sessionChanged() = main.post {
        if (TalkService.running) { stayOn(); if (taskId == null) rest() }
        else {
            if (taskId == null) { hideOverlay(); cursor?.hide() }
            turnOffWhenIdle(OFF_AFTER_SESSION_MS)
        }
    }

    /** Between tasks: during a session the cloud says it is listening; otherwise it goes away. */
    private fun rest() {
        cursor?.hide()
        if (!TalkService.running) { hideOverlay(); return }
        hideConfirmCard()
        if (bubble == null) bubble = SkyBubble(this) { stopPressed() }
        bubble?.show(TalkService.state.ifEmpty { "Listening" }, SkyBubble.Mood.Listening)
    }

    /** The cloud's Stop: halts the task in progress; with none, it ends the session. */
    private fun stopPressed() {
        if (taskId != null) loop?.stop() else TalkService.stop(this)
    }

    // ---- turning accessibility off when not in use ----
    //
    // Some apps (banking, payments) object while an accessibility service is on, so the agent switches its
    // own service off once it has nothing to do: when the user closes the conversation, or after a quiet
    // spell once a task has finished. Android lets a service turn itself off but not back on: the bubble
    // opens the switch in Settings the next time the user starts a conversation.

    private val turnOff = Runnable {
        if (taskId != null || speaking || TalkService.running) return@Runnable // busy again: the next finish schedules it anew
        Log.d(TAG, "idle: turning accessibility off")
        hideOverlay(); cursor?.hide()
        disableSelf()
    }

    /** Turns this service off after `delayMs` unless a task or new speech arrives first. */
    fun turnOffWhenIdle(delayMs: Long) = main.post { main.removeCallbacks(turnOff); main.postDelayed(turnOff, delayMs) }

    private fun stayOn() = main.post { main.removeCallbacks(turnOff) }

    /** True between the first words of a spoken sentence and its end. */
    @Volatile private var speaking = false

    /** The loop for this login, made (or remade after the login changed) with the server's model list. */
    private fun loopFor(token: String?): AgentLoop? {
        if (token.isNullOrBlank()) {
            main.post { apply(AgentStatus(AgentPhase.error, "Signed Out", "Sign in to Mutter first, then try again.")) }
            return null
        }
        // A loop made without the server's settings (no network then) is remade once they can be read.
        if (loop != null && loopToken == token && (loopHasConfig || taskId != null ||
                System.currentTimeMillis() - lastConfigTry < 30_000)) return loop
        lastConfigTry = System.currentTimeMillis()
        val config = Store.fetchConfig(this)
        if (loop != null && loopToken == token && config == null) return loop
        loop?.close()
        loopHasConfig = config != null
        val model = Presets.model(config, Store.serverUrl(this), token) { taskId }
        loop = AgentLoop(
            phone = AndroidPhone(this,
                coverScreen = { shown ->
                    bubble?.setVisible(shown)
                    confirmCard?.visibility = if (shown) View.VISIBLE else View.GONE
                    cursor?.setVisible(shown)
                },
                pointAt = { x, y -> cursor?.moveTo(x, y) },
                narrate = { caption -> bubble?.say(caption) }),
            model = model,
            config = AgentLoopConfig(
                maxActions = config?.optInt("maxActions", 40) ?: 40,
                maxModelCalls = config?.optInt("maxModelCalls", 20) ?: 20,
                // Stardive's 5 s, plus the time the agent takes to speak its answer or question aloud.
                correctionWindow = 10.0,
            ),
            onStatus = { status -> main.post { apply(status) } },
            onMetrics = { metrics -> finished(metrics) },
        )
        loopToken = token
        Log.d(TAG, "session: ${model.name}")
        return loop
    }

    @Volatile private var loopHasConfig = false
    private var lastConfigTry = 0L

    private fun finished(metrics: TaskMetrics) {
        val id = taskId ?: return
        val (status, state) = when (val o = metrics.outcome) {
            TaskMetrics.Outcome.Done -> lastDetail.ifEmpty { "Done" } to "done"
            is TaskMetrics.Outcome.Failed -> o.detail to "failed"
            TaskMetrics.Outcome.Interrupted -> return // the user said more: the same task carries on
            TaskMetrics.Outcome.Ignored -> { Store.removeTask(this, id); taskId = null; turnOffWhenIdle(OFF_AFTER_TASK_MS); return }
        }
        Store.updateTask(this, id, status, state)
        turnOffWhenIdle(OFF_AFTER_TASK_MS)
        Log.d(TAG, "task ${metrics.outcome}: ${metrics.actions} actions, ${metrics.modelCalls} model calls, " +
            String.format(Locale.US, "%.2f", metrics.totalTime) + " s")
        taskId = null
    }

    /** Shows a loop status on the pill, records it, and speaks what the user should hear. */
    private fun apply(status: AgentStatus) {
        val line = listOf(status.label, status.detail).filter { it.isNotEmpty() }.joinToString(": ")
        Log.d(TAG, "status: $line")
        statusLine = if (status.phase == AgentPhase.listening) "" else line
        if (status.label == "Stopped" || status.label == "Cancelled") {
            val stopped = taskId
            setup.execute {
                stopped?.let { Store.updateTask(this, it, status.label, "failed") }
                if (taskId == stopped) taskId = null
                turnOffWhenIdle(OFF_AFTER_TASK_MS)
            }
        }
        // Saving rewrites the whole task list: off the main thread, which the next touch needs at once.
        taskId?.let { id -> setup.execute { Store.updateTask(this, id, line) } }
        mainHandlerRemoveIslandEnd()
        if (status.phase != AgentPhase.confirming) hideConfirmCard()
        when (status.phase) {
            AgentPhase.listening -> {
                // Asking: the question is said and shown while the user answers. Otherwise the task is over.
                if (status.label != "Asking") { rest(); return }
                speak(status.detail); cursor?.hide()
            }
            AgentPhase.acting -> if (status.label == "Answering") speak(status.detail)
            // A risky step (send, post, pay, delete) waits on a small card at the bottom instead of being announced.
            AgentPhase.confirming -> showConfirmCard(status.detail, status.countdown?.let { kotlin.math.ceil(it).toInt() } ?: 0)
            AgentPhase.done -> {
                if (status.detail.isNotEmpty() && status.label == "Done") speak(status.detail)
                lastDetail = status.detail
                lastSpokenCountdown = null
            }
            AgentPhase.error -> { speak(status.detail); lastSpokenCountdown = null }
            AgentPhase.thinking -> {}
        }
        showStatus(status)
        // Stardive ends its Live Activity showing the final state, dismissed after 3 s.
        if (status.phase == AgentPhase.done || status.phase == AgentPhase.error) main.postDelayed(islandEnd, 3000)
    }

    private val islandEnd = Runnable { rest() }
    private fun mainHandlerRemoveIslandEnd() = main.removeCallbacks(islandEnd)

    private var lastSpoken = ""

    /** Says a line, unless it was the last thing said (an answer is also the task's "done" summary). */
    private fun speak(text: String) {
        if (text.isBlank() || text.trim().equals(lastSpoken, ignoreCase = true)) return
        lastSpoken = text.trim()
        voice?.say(text)
    }


    // ---- the status bubble (Skydive style: a cloud at the top centre with a pill under it) ----

    private var bubble: SkyBubble? = null

    /** What the bubble's pill says for a status. */
    private fun bubbleText(status: AgentStatus): String = when (status.phase) {
        AgentPhase.listening -> status.detail.ifEmpty { "Listening" } // "Asking": the question itself
        AgentPhase.thinking -> "Thinking"
        AgentPhase.acting -> if (status.label == "Answering") status.detail else status.label
        AgentPhase.confirming -> "Waiting for you"
        AgentPhase.done, AgentPhase.error -> status.detail.ifEmpty { status.label }
    }

    private fun showStatus(status: AgentStatus) {
        if (instance !== this) return // a status from a session this service no longer runs
        if (bubble == null) bubble = SkyBubble(this) { stopPressed() }
        val mood = when (status.phase) {
            AgentPhase.listening -> SkyBubble.Mood.Listening
            AgentPhase.thinking, AgentPhase.acting -> SkyBubble.Mood.Working
            else -> SkyBubble.Mood.Still
        }
        bubble?.show(bubbleText(status), mood)
    }

    // ---- the confirm card: slides up from the bottom while a risky step counts down ----

    private var confirmCard: LinearLayout? = null
    private var confirmText: TextView? = null
    private var confirmCount: TextView? = null

    private fun showConfirmCard(what: String, seconds: Int) {
        if (instance !== this) return
        if (confirmCard == null) {
            val dp = resources.displayMetrics.density
            fun button(text: String, fill: Int, onTap: () -> Unit) = TextView(this).apply {
                this.text = text; setTextColor(Color.WHITE); textSize = 14f; typeface = android.graphics.Typeface.DEFAULT_BOLD
                gravity = Gravity.CENTER; setPadding(0, (11 * dp).toInt(), 0, (11 * dp).toInt())
                background = GradientDrawable().apply { setColor(fill); cornerRadius = 14 * dp }
                setOnClickListener { onTap() }
            }
            confirmText = TextView(this).apply { setTextColor(Color.WHITE); textSize = 15f; typeface = android.graphics.Typeface.DEFAULT_BOLD; maxLines = 2 }
            confirmCount = TextView(this).apply { setTextColor(0xB3FFFFFF.toInt()); textSize = 12f; setPadding(0, (2 * dp).toInt(), 0, (10 * dp).toInt()) }
            val buttons = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                val lp = { LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply { marginStart = (4 * dp).toInt(); marginEnd = (4 * dp).toInt() } }
                addView(button("Cancel", 0xFF3A3A3C.toInt()) { loop?.cancelPendingConfirmation() }, lp())
                addView(button("Send now", 0xFF0A84FF.toInt()) { loop?.confirmPendingNow(); confirmCount?.text = "Going ahead…" }, lp())
            }
            confirmCard = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding((18 * dp).toInt(), (14 * dp).toInt(), (14 * dp).toInt(), (14 * dp).toInt())
                background = GradientDrawable().apply { setColor(0xF2000000.toInt()); cornerRadius = 22 * dp; setStroke((1.5f * dp).toInt(), 0xFFFF9F0A.toInt()) }
                addView(confirmText); addView(confirmCount); addView(buttons)
            }
            val params = WindowManager.LayoutParams(
                (resources.displayMetrics.widthPixels - 24 * dp).toInt(), WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT,
            ).apply { gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL; y = (24 * dp).toInt() }
            if (runCatching { (getSystemService(WINDOW_SERVICE) as WindowManager).addView(confirmCard, params) }.isFailure) {
                confirmCard = null; return
            }
            // Slide up from the bottom edge.
            confirmCard?.translationY = 200 * dp
            confirmCard?.animate()?.translationY(0f)?.setDuration(220)?.start()
        }
        confirmText?.text = what.replaceFirstChar { it.uppercase() }
        if (confirmCount?.text != "Going ahead…") confirmCount?.text = "Going ahead in $seconds…"
    }

    private fun hideConfirmCard() {
        confirmCard?.let { runCatching { (getSystemService(WINDOW_SERVICE) as WindowManager).removeView(it) } }
        confirmCard = null; confirmText = null; confirmCount = null
    }

    private fun hideOverlay() {
        hideConfirmCard()
        bubble?.hide()
    }
}
