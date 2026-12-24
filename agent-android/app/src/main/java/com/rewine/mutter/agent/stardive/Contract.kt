// Port of Stardive's Core/StardiveProtocol/Contract.swift (github.com/DanielOu1208/stardive, Apache-2.0).
// The contract between the parts; each part depends only on this file:
//
//   AndroidPhone   implements PhoneControl with an AccessibilityService (Stardive: RunnerClient + iCTRL)
//   ActionModels   implement ActionModel against hosted models
//   LiveSession (Android: the agent server's speech stream) turns the microphone into partials and utterances
//   AgentLoop      drives a PhoneControl with an ActionModel and reports AgentStatus
//
// Android difference: `back` exists, because Android has a universal Back (iOS has none, which is
// the only reason Stardive leaves it out).
package com.rewine.mutter.agent.stardive

import kotlinx.coroutines.flow.Flow

/** A control the user can see, taken from the screen's element list. */
data class ScreenElement(
    /** 1-based position in the list shown to the model. `Action.Tap` refers to it. */
    val index: Int,
    /** The kind, such as "Button", "Key", "TextField" or "Cell". */
    val kind: String,
    val label: String,
    /** The view id; empty when the element has none. */
    val identifier: String = "",
    /** Frame in points, origin at the top left of the screen. */
    val x: Double,
    val y: Double,
    val width: Double,
    val height: Double,
) {
    val centerX: Double get() = x + width / 2
    val centerY: Double get() = y + height / 2
}

/** One look at the screen. */
class Observation(
    /** A JPEG of the whole screen at one pixel per point, or null when no image was requested. */
    val jpeg: ByteArray?,
    /** Screen size in points. Tap coordinates use this space. */
    val width: Double,
    val height: Double,
    /** Visible elements, numbered from 1 in list order. */
    val elements: List<ScreenElement>,
    /** Package of the app in front; empty when unknown. */
    val appBundleID: String = "",
    val keyboardVisible: Boolean = false,
    val capturedAt: Long = System.currentTimeMillis(),
) {
    fun element(index: Int): ScreenElement? = elements.firstOrNull { it.index == index }
}

enum class SwipeDirection { up, down, left, right }

/**
 * One step decided by a model. Models write actions as text, one per line:
 *
 *     tap <number>              a listed element
 *     tap_xy <x> <y>            a point, in points, when no listed element fits
 *     type "<text>"             into the focused field
 *     enter                     the keyboard's Return, Search or Send key
 *     swipe <up|down|left|right>
 *     home
 *     back                      (Android)
 *     recents                   (Android)
 *     notifications             (Android)
 *     quick_settings            (Android)
 *     open "<app name>"
 *     wait <seconds>
 *     confirm "<what>"          the next action is risky; the loop counts down first
 *     say "<text>"              a short answer for the user
 *     done "<few words>"        the instruction is complete
 */
sealed interface Action {
    data class Tap(val element: Int) : Action
    data class TapPoint(val x: Double, val y: Double) : Action
    data class Type(val text: String) : Action
    data object Enter : Action
    data class Swipe(val direction: SwipeDirection) : Action
    data object Home : Action
    data object Back : Action
    /** Android: the recent-apps screen, the notification shade, quick settings. */
    data object Recents : Action
    data object Notifications : Action
    data object QuickSettings : Action
    data class Open(val app: String) : Action
    data class Wait(val seconds: Double) : Action
    data class Confirm(val what: String) : Action
    data class Say(val text: String) : Action
    /** Android addition: a question for the user. The task waits, and their next sentence continues it. */
    data class Ask(val text: String) : Action
    data class Done(val summary: String) : Action
    /** Android addition: the newest speech wasn't meant for the agent (people nearby, a video): it is dropped. */
    data object Ignore : Action

    /** Whether a `PhoneControl` performs this action. `confirm`, `say` and `done` are handled by the loop. */
    val touchesPhone: Boolean get() = this !is Confirm && this !is Say && this !is Ask && this !is Done && this !is Ignore

    /** Whether this is a tap on an element or at a point. */
    val isTap: Boolean get() = this is Tap || this is TapPoint
}

/** The phone's eyes and hands. */
interface PhoneControl {
    /** Reads the screen. The image costs about as much as the element list, so callers needing only elements pass false. */
    suspend fun observe(includeImage: Boolean): Observation

    /**
     * Performs one action for which `touchesPhone` is true and returns once it has been sent, without
     * waiting for the screen to settle. Element numbers refer to `decidedFrom`. `open` is the
     * exception: it returns once the app is in front and has drawn its first screen.
     */
    suspend fun perform(action: Action, decidedFrom: Observation)

    /** Performs several taps, in order, decided from one look. A phone that can send them in one go does. */
    suspend fun performTaps(taps: List<Action>, decidedFrom: Observation) {
        for (tap in taps) perform(tap, decidedFrom)
    }
}

/** An action already performed for the current instruction, and how it went. */
data class CompletedStep(
    val action: Action,
    /** For a tap, the label of what it touched on the screen it was decided from; empty otherwise. */
    val target: String = "",
    /** "ok", or a short description of what went wrong. */
    val outcome: String = "ok",
)

data class ModelRequest(
    /** What the user asked for, with any later corrections appended on new lines. */
    val instruction: String,
    val observation: Observation,
    /** Steps already performed for this instruction, oldest first. */
    val history: List<CompletedStep> = emptyList(),
    /** True while the user is still speaking: `instruction` then ends with their words so far. */
    val sentenceUnfinished: Boolean = false,
    /** Android addition: requests already finished in this conversation, oldest first, each with its outcome. */
    val earlier: List<String> = emptyList(),
)

data class ModelTiming(
    val firstTokenMs: Double,
    val firstActionMs: Double,
    val totalMs: Double,
    val promptTokens: Int = 0,
    val completionTokens: Int = 0,
)

sealed interface ModelEvent {
    /** Emitted as soon as the action's line is complete, before the model finishes its reply. */
    data class ActionEvent(val action: Action) : ModelEvent
    /** Emitted once, last. */
    data class Finished(val timing: ModelTiming) : ModelEvent
}

/** A model that turns one look at the screen into the next actions. */
interface ActionModel {
    val name: String

    /** Streams the actions decided from `request.observation`, in order. Cancelling collection cancels the request. */
    fun actions(request: ModelRequest): Flow<ModelEvent>
}

sealed interface SpeechEvent {
    data class Partial(val text: String) : SpeechEvent
    data class Utterance(val text: String) : SpeechEvent
    data class Failed(val reason: String) : SpeechEvent
}

enum class AgentPhase { listening, thinking, acting, confirming, done, error }

/** What the status pill (Stardive: the Dynamic Island) shows. */
data class AgentStatus(
    val phase: AgentPhase,
    /** One or two words, such as "Listening", "Tapping" or "Typing". */
    val label: String,
    /** A longer line: what was heard, an answer, or what is about to happen. */
    val detail: String = "",
    /** Seconds left before a risky action runs, while `phase` is `confirming`. */
    val countdown: Double? = null,
)
