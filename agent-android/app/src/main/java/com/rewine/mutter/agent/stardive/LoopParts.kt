// Port of Stardive's Core/AgentLoop support files (Apache-2.0): AgentClock, AgentLoopConfig,
// LocalCommand, Transcript, ScreenReading, RiskGate, ScreenTrust, ScreenSettling, StatusText,
// TaskMetrics, ModelCall (ReplyEvents).
package com.rewine.mutter.agent.stardive

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

// MARK: - AgentClock

/** The loop's source of time, so tests can run countdowns and pauses without waiting. */
interface AgentClock {
    fun now(): Long
    suspend fun sleep(seconds: Double)
}

/** Real time. */
object SystemClock : AgentClock {
    override fun now(): Long = System.currentTimeMillis()
    override suspend fun sleep(seconds: Double) = delay((maxOf(0.0, seconds) * 1000).toLong())
}

// MARK: - AgentLoopConfig

/** Limits and timings of an `AgentLoop`. Stardive's defaults. */
data class AgentLoopConfig(
    /** Phone actions one task may perform before it is stopped with an error. */
    val maxActions: Int = 25,
    /** Model calls one task may make before it is stopped with an error. */
    val maxModelCalls: Int = 12,
    /** Length of the cancellable countdown before a risky action, in whole seconds. */
    val confirmationSeconds: Int = 3,
    /** How long "Done", an error, "Stopped" or "Cancelled" stays up before the status returns to listening. */
    val outcomePause: Double = 1.2,
    /** How long after a task ends an utterance still counts as a correction of it. */
    val correctionWindow: Double = 5.0,
    /** The oldest look taken during speech that a new turn may start from, in seconds. */
    val glanceFreshness: Double = 0.7,
    /** How the loop waits for the screen to stop changing between model calls. */
    val settling: ScreenSettling = ElementListSettling(),
    /** Whether a turn starts from the partial transcript while the user is still speaking. */
    val startsWhileSpeaking: Boolean = true,
    /** Model calls one sentence may cost before it has ended. */
    val maxEarlyModelCalls: Int = 8,
    /** How long a look serves for asking again while the user is still speaking and nothing was done. */
    val earlyLookLifetime: Double = 2.0,
    /** The most taps of one reply sent to the phone in a single request. */
    val maxTapsTogether: Int = 8,
    /** How long a tap waits for the next line of the reply, so taps on a keypad go together. */
    val tapGatherPause: Double = 0.04,
)

// MARK: - LocalCommand

/**
 * An utterance the loop acts on itself, at once, without asking the model. Recognised only when it
 * is the whole utterance after normalising (case, punctuation, filler and stutters ignored).
 * Android: "go back" / "back" exists here too, since Android has a universal Back.
 */
enum class LocalCommand {
    stop, home, back, scrollDown, scrollUp;

    companion object {
        fun from(utterance: String): LocalCommand? = when (normalised(utterance)) {
            "stop", "stop it", "cancel", "cancel it", "cancel that", "never mind", "nevermind" -> stop
            "home", "go home" -> home
            "back", "go back" -> back
            "scroll down" -> scrollDown
            "scroll up" -> scrollUp
            else -> null
        }

        private val filler = setOf("please", "ok", "okay", "now", "just", "um", "uh")

        /** Lower-case words joined by single spaces, without punctuation, filler or stutters. */
        fun normalised(utterance: String): String {
            val words = ArrayList<String>()
            val spoken = utterance.lowercase().replace("'", "").replace("\u2019", "")
                .split(Regex("[^\\p{L}\\p{N}]+")).filter { it.isNotEmpty() }
            for (word in spoken) if (word !in filler && word != words.lastOrNull()) words.add(word)
            return words.joinToString(" ")
        }
    }
}

// MARK: - Transcript

/** Comparisons between transcripts of the same sentence at different moments. */
object Transcript {
    fun words(text: String): List<String> = text.lowercase().replace("'", "").replace("\u2019", "")
        .split(Regex("[^\\p{L}\\p{N}]+")).filter { it.isNotEmpty() }

    fun sameWords(one: String, other: String) = words(one) == words(other)

    /** Whether `later` says everything `earlier` did and possibly more; the last word of `earlier` may have been cut off. */
    fun extends(later: String, earlier: String): Boolean {
        val e = words(earlier); val l = words(later)
        val cutOff = e.lastOrNull() ?: return true
        if (l.size < e.size || !l[e.size - 1].startsWith(cutOff)) return false
        return l.take(e.size - 1) == e.dropLast(1)
    }

    /** Whether the last word of `transcript` could be part of `name`: "open Google" ends inside "Google Translate". */
    fun endsInside(transcript: String, name: String): Boolean {
        val last = words(transcript).lastOrNull() ?: return false
        return words(name).any { it.startsWith(last) || last.startsWith(it) }
    }
}

// MARK: - ScreenReading

/** A keyboard or keypad key. Tapping one enters a character and leaves the layout alone. */
val ScreenElement.isKey: Boolean get() = kind == "Key"
/** A field that takes the keyboard when tapped. */
val ScreenElement.isTextInput: Boolean get() = kind in setOf("TextField", "SecureTextField", "SearchField", "TextView")
/** An on/off control. */
val ScreenElement.isToggle: Boolean get() = kind == "Switch" || kind == "Toggle"

fun ScreenElement.contains(px: Double, py: Double) = px >= x && px <= x + width && py >= y && py <= y + height

/** Every listed element whose frame contains the point, smallest first. */
fun Observation.elementsAt(x: Double, y: Double): List<ScreenElement> =
    elements.filter { it.contains(x, y) }.sortedBy { it.width * it.height }

/** The smallest listed element whose frame contains the point. */
fun Observation.elementAt(x: Double, y: Double): ScreenElement? = elementsAt(x, y).firstOrNull()

/** The element a tap acts on; null for other actions and for taps that hit nothing listed. */
fun Observation.target(action: Action): ScreenElement? = when (action) {
    is Action.Tap -> element(action.element)
    is Action.TapPoint -> elementAt(action.x, action.y)
    else -> null
}

/** Where a tap touches the screen: the centre of a listed element, or the point given. */
fun Observation.point(action: Action): Pair<Double, Double>? = when (action) {
    is Action.Tap -> element(action.element)?.let { it.centerX to it.centerY }
    is Action.TapPoint -> action.x to action.y
    else -> null
}

/** Whether a point is a key of the keypad or keyboard on screen, including a key the list left out. */
fun Observation.isOnKeypad(x: Double, y: Double): Boolean {
    val keys = elements.filter { it.isKey }
    val first = keys.firstOrNull() ?: return false
    var left = first.x; var top = first.y; var right = first.x + first.width; var bottom = first.y + first.height
    for (key in keys.drop(1)) {
        left = minOf(left, key.x); top = minOf(top, key.y)
        right = maxOf(right, key.x + key.width); bottom = maxOf(bottom, key.y + key.height)
    }
    if (x < left || x > right || y < top || y > bottom) return false
    val hit = elementAt(x, y)
    if (hit == null || hit.isKey) return true
    val hitIsInsideKeypad = hit.x >= left && hit.y >= top && hit.x + hit.width <= right && hit.y + hit.height <= bottom
    return !hitIsInsideKeypad
}

/** Why `action` cannot be performed on this screen, or null when it can be attempted. */
fun Observation.problem(action: Action): String? = when {
    action is Action.Tap && element(action.element) == null -> "there is no element ${action.element} on the screen"
    action is Action.TapPoint && (action.x < 0 || action.y < 0 || action.x > width || action.y > height) -> "the point is off the screen"
    else -> null
}

// MARK: - RiskGate

/**
 * The deterministic check, outside the model, for actions that send, post, pay, buy or delete. The
 * loop runs a cancellable countdown before any action this gate flags, whether or not the model
 * asked for one with `confirm`. Keys, text fields and switches are never flagged; a label longer
 * than `longestControlName` words is content, and only its identifier is checked. `enter` is flagged
 * when the screen looks like a place where Return commits something.
 */
object RiskGate {
    fun risk(action: Action, observation: Observation): String? = when (action) {
        is Action.Tap, is Action.TapPoint -> {
            val target = observation.target(action)
            val point = observation.point(action)
            if (target == null || isNeverRisky(target) || point == null) null
            else observation.elementsAt(point.first, point.second).firstOrNull { element ->
                !isNeverRisky(element) && names(element).any { mentions(it, committing) || mentions(it, deleting) }
            }?.let { "Tap ${it.label.ifEmpty { it.identifier }}" }
        }
        Action.Enter -> if (commitsOnReturn(observation)) "Send with the Return key" else null
        else -> null
    }

    const val longestControlName = 6

    private val committing = listOf(
        listOf("send"), listOf("resend"), listOf("post"), listOf("repost"), listOf("reply"), listOf("tweet"), listOf("retweet"),
        listOf("publish"), listOf("submit"), listOf("pay"), listOf("buy"), listOf("purchase"), listOf("subscribe"),
        listOf("donate"), listOf("checkout"), listOf("transfer"), listOf("confirm"),
        listOf("place", "order"), listOf("order", "now"), listOf("complete", "order"),
    )
    private val deleting = listOf(listOf("delete"), listOf("remove"), listOf("erase"), listOf("trash"))
    private val messaging = listOf(
        listOf("message"), listOf("imessage"), listOf("reply"), listOf("comment"), listOf("chat"), listOf("send"), listOf("post"), listOf("tweet"),
    )

    private fun isNeverRisky(e: ScreenElement) = e.isKey || e.isTextInput || e.isToggle

    private fun commitsOnReturn(observation: Observation) = observation.elements.any { e ->
        val vocabulary = if (e.isTextInput) messaging else committing
        !e.isToggle && names(e).any { mentions(it, vocabulary) }
    }

    private fun names(e: ScreenElement): List<List<String>> {
        val label = words(e.label)
        val labelIsAName = label.size <= longestControlName || e.isTextInput
        return listOf(if (labelIsAName) label else emptyList(), words(e.identifier))
    }

    private fun mentions(words: List<String>, phrases: List<List<String>>) = phrases.any { phrase ->
        words.size >= phrase.size && (0..(words.size - phrase.size)).any { words.subList(it, it + phrase.size) == phrase }
    }

    /** Lower-case words split at punctuation, spaces and camel-case humps: "sendButton" -> ["send", "button"]. */
    fun words(text: String): List<String> {
        val words = ArrayList<String>()
        val current = StringBuilder()
        var previousWasLowercase = false
        for (c in text) {
            val isWordCharacter = c.isLetterOrDigit()
            if (current.isNotEmpty() && (!isWordCharacter || (c.isUpperCase() && previousWasLowercase))) {
                words.add(current.toString()); current.clear()
            }
            if (isWordCharacter) current.append(c.lowercaseChar())
            previousWasLowercase = c.isLowerCase()
        }
        if (current.isNotEmpty()) words.add(current.toString())
        return words
    }
}

// MARK: - ScreenTrust

/**
 * How much of the observation a batch was decided from still holds while the batch runs. Taps,
 * swipes and waits need the layout the model saw (`asObserved`); `type` and `enter` need only a
 * focused field (`focusOnly`). A key tap keeps the screen as observed; tapping or typing in a text
 * field leaves `focusOnly`; anything else that touches the screen makes it `unknown`.
 */
enum class ScreenTrust {
    asObserved, focusOnly, unknown;

    fun permits(action: Action): Boolean = when {
        this == asObserved -> true
        // Android addition: going home or opening an app does the same whatever the screen shows.
        action is Action.Open || action == Action.Home -> true
        this == focusOnly && (action is Action.Type || action == Action.Enter) -> true
        else -> false
    }

    fun after(action: Action, observation: Observation): ScreenTrust = when (action) {
        is Action.Wait, is Action.Confirm, is Action.Say, is Action.Ask, is Action.Done, Action.Ignore -> this
        is Action.Type -> focusOnly
        Action.Enter, is Action.Swipe, Action.Home, Action.Back, Action.Recents, Action.Notifications, Action.QuickSettings, is Action.Open -> unknown
        is Action.Tap -> {
            val element = observation.element(action.element)
            when {
                element == null -> unknown
                element.isKey -> this
                element.isTextInput -> focusOnly
                else -> unknown
            }
        }
        is Action.TapPoint -> when {
            observation.isOnKeypad(action.x, action.y) -> this
            observation.elementAt(action.x, action.y)?.isTextInput == true -> focusOnly
            else -> unknown
        }
    }
}

// MARK: - ScreenSettling

/** Decides when the screen has stopped moving after a batch of actions. */
interface ScreenSettling {
    suspend fun waitUntilSettled(phone: PhoneControl, clock: AgentClock)

    /** A look, with its image, at the settled screen. */
    suspend fun settledLook(phone: PhoneControl, clock: AgentClock): Observation {
        waitUntilSettled(phone, clock)
        return phone.observe(includeImage = true)
    }
}

/** Settled means two consecutive element lists are equal. */
class ElementListSettling(val timeout: Double = 1.2, val pollInterval: Double = 0.06) : ScreenSettling {
    override suspend fun waitUntilSettled(phone: PhoneControl, clock: AgentClock) {
        val deadline = clock.now() + (timeout * 1000).toLong()
        var previous: List<ScreenElement>? = null
        while (clock.now() + (pollInterval * 1000).toLong() <= deadline) {
            clock.sleep(pollInterval)
            val elements = phone.observe(includeImage = false).elements
            // An empty list is a screen between two windows, not a settled one.
            if (elements == previous && elements.isNotEmpty()) return
            previous = elements
        }
    }

    /**
     * Android: reads only the element list (cheap) until it stops changing, then takes the one look with its
     * image. Android allows a screenshot only every ~340 ms, so looking with the image while the screen still
     * moves (Stardive's way) is slow here. A look whose elements moved again keeps waiting, until time runs out.
     */
    override suspend fun settledLook(phone: PhoneControl, clock: AgentClock): Observation {
        val deadline = clock.now() + (timeout * 1000).toLong()
        while (true) {
            waitUntilSettled(phone, clock)
            val look = phone.observe(includeImage = true)
            if (clock.now() >= deadline || phone.observe(includeImage = false).elements == look.elements) return look
        }
    }
}

// MARK: - StatusText

/** Why a task ended without finishing. The text is short and fit to show the user. */
sealed class TaskFailure(val detail: String) : Exception(detail) {
    class Model(text: String) : TaskFailure(text)
    class Phone(text: String) : TaskFailure(text)
    class Limit(text: String) : TaskFailure(text)

    val label: String get() = when (this) { is Model -> "Model Error"; is Phone -> "Phone Error"; is Limit -> "Step Limit" }

    companion object {
        /** One bounded line saying what a phone or model implementation reported. */
        fun describe(error: Throwable): String {
            val line = (error.message ?: error.javaClass.simpleName).lineSequence().firstOrNull() ?: "Unknown error"
            return if (line.length > 120) line.take(119) + "\u2026" else line
        }
    }
}

/** One or two words for the status pill while this action runs. */
val Action.statusLabel: String get() = when (this) {
    is Action.Tap, is Action.TapPoint -> "Tapping"
    is Action.Type -> "Typing"
    Action.Enter -> "Entering"
    is Action.Swipe -> "Scrolling"
    Action.Home -> "Going Home"
    Action.Back -> "Going Back"
    Action.Recents -> "Opening recent apps"
    Action.Notifications -> "Opening notifications"
    Action.QuickSettings -> "Opening quick settings"
    is Action.Open -> "Opening ${this.app}"
    is Action.Wait -> "Waiting"
    is Action.Confirm -> "Confirming"
    is Action.Say -> "Answering"
    is Action.Ask -> "Asking"
    is Action.Done -> "Done"
    Action.Ignore -> "Listening"
}

object Statuses {
    val listening = AgentStatus(AgentPhase.listening, "Listening")
    fun thinking(heard: String) = AgentStatus(AgentPhase.thinking, "Thinking", heard)
    fun acting(action: Action, detail: String) = AgentStatus(AgentPhase.acting, action.statusLabel, detail)
    fun confirming(what: String, secondsLeft: Int) = AgentStatus(AgentPhase.confirming, "Confirming", what, secondsLeft.toDouble())
    fun done(detail: String) = AgentStatus(AgentPhase.done, "Done", detail)
    fun halted(label: String, detail: String) = AgentStatus(AgentPhase.done, label, detail)
    fun failed(failure: TaskFailure) = AgentStatus(AgentPhase.error, failure.label, failure.detail)
}

// MARK: - TaskMetrics

/** How fast one task ran. */
data class TaskMetrics(
    var instruction: String,
    var outcome: Outcome = Outcome.Interrupted,
    var utteranceReceivedAt: Long,
    var startedEarlyBy: Double = 0.0,
    var firstActionEmittedAfter: Double? = null,
    var firstActionPerformedAfter: Double? = null,
    var modelCalls: Int = 0,
    var earlyModelCalls: Int = 0,
    var actions: Int = 0,
    var totalTime: Double = 0.0,
    val modelTimings: MutableList<ModelTiming> = ArrayList(),
) {
    sealed interface Outcome {
        data object Done : Outcome
        data class Failed(val detail: String) : Outcome
        data object Interrupted : Outcome
        /** The speech wasn't meant for the agent: nothing was done and the task leaves no record. */
        data object Ignored : Outcome
    }
}

// MARK: - ModelCall

/**
 * One streamed model request that the loop can stop reading at any point. The model's stream is
 * consumed by a coroutine of its own, which `cancel()` ends.
 */
class ModelCall(model: ActionModel, request: ModelRequest, scope: CoroutineScope) {
    val events = ReplyEvents()
    private val reader: Job = scope.launch {
        try {
            model.actions(request).collect { events.add(it) }
            events.end(null)
        } catch (e: CancellationException) {
            events.end(e)
            throw e
        } catch (e: Throwable) {
            events.end(e)
        }
    }

    fun cancel() = reader.cancel()
}

/**
 * The events of one reply in the order they arrived, for a single reader that takes them one at a
 * time and can also see what has arrived already without waiting for it.
 */
class ReplyEvents {
    private val lock = Any()
    private val arrived = ArrayDeque<ModelEvent>()
    private var ended = false
    private var failure: Throwable? = null
    private var waiter: CompletableDeferred<Unit>? = null

    fun add(event: ModelEvent) = wake { arrived.addLast(event) }

    fun end(error: Throwable?) = wake { if (!ended) { ended = true; failure = error } }

    /** The next event, waiting for it. Null when the reply has ended; throws when it failed, after the events before. */
    suspend fun next(): ModelEvent? {
        while (true) {
            val wait: CompletableDeferred<Unit>
            synchronized(lock) {
                if (arrived.isNotEmpty()) return arrived.removeFirst()
                if (ended) {
                    val f = failure
                    if (f != null && f !is CancellationException) throw f
                    return null
                }
                wait = CompletableDeferred()
                waiter = wait
            }
            wait.await()
        }
    }

    /** Removes and returns the next event if it has already arrived, is an action and `wanted` accepts it. Never waits. */
    fun takeArrivedAction(wanted: (Action) -> Boolean): Action? = synchronized(lock) {
        val first = arrived.firstOrNull() as? ModelEvent.ActionEvent ?: return null
        if (!wanted(first.action)) return null
        arrived.removeFirst()
        first.action
    }

    /** Waits until an event has arrived or the reply has ended, for at most `seconds`. */
    suspend fun waitForArrival(seconds: Double) {
        val deadline = System.currentTimeMillis() + (seconds * 1000).toLong()
        while (System.currentTimeMillis() < deadline) {
            if (synchronized(lock) { arrived.isNotEmpty() || ended }) return
            delay(3)
        }
    }

    private fun wake(change: () -> Unit) {
        val w = synchronized(lock) { change(); waiter.also { waiter = null } }
        w?.complete(Unit)
    }
}
