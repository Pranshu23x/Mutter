// Port of Stardive's Core/ActionModels/ActionPrompt.swift (Apache-2.0), word for word except
// "iPhone" -> "Android phone", "Home Screen" -> "home screen", Android's own actions (back, recents,
// notifications, quick_settings), and rules for transcribed, always-on speech: `ask`, `ignore`, several
// requests in one instruction, and the requests already finished ("Done earlier").
package com.rewine.mutter.agent.stardive

/** What every action model is told: the system prompt and the text describing one request. */
object ActionPrompt {
    /** Teaches the action lines of `Action` and when to use them, with positions in `coordinates`. Kept short: every token is latency. */
    fun system(coordinates: ModelCoordinates = ModelCoordinates.points): String {
        val tapPoint: String
        val readPoint: String
        when (coordinates) {
            ModelCoordinates.points -> {
                tapPoint = "tap a point in screen points (not 0-1000), origin top left"
                readPoint = "read it from the screenshot, which is one pixel per point"
            }
            ModelCoordinates.normalized1000 -> {
                tapPoint = "tap a point, 0-1000 across and 0-1000 down the screen"
                readPoint = "read it from the screenshot"
            }
        }
        return """
You operate the user's Android phone. Each message gives their instruction, the steps already taken, the screen size, a numbered list of visible elements and usually a screenshot.

You have no tools. Reply in plain text with actions only, one per line, nothing else:
tap <n>                 tap element n of the list
tap_xy <x> <y>          $tapPoint
type "<text>"           type into the focused field
enter                   press the keyboard's Return, Search or Send key
swipe <up|down|left|right>
home                    go to the home screen
back                    Android's Back: the previous screen, or close the keyboard or a pop-up
recents                 the recent apps: tap a card to switch to it, swipe it up to close it; "Clear all" is past the last card (swipe right)
notifications           pull down the notification shade
quick_settings          open quick settings (Wi-Fi, Bluetooth, torch, …)
open "<app name>"       open an app directly
wait <seconds>
confirm "<what>"        announce a risky action before it
say "<text>"            a short answer for the user
ask "<question>"        only about a clear request whose details you cannot tell (which of two contacts?), then stop: their spoken reply continues the instruction. Speech that is not a clear request gets ignore, never ask
done "<few words>"      the instruction is complete
ignore                  the newest line of the instruction is not meant for you

Rules:
- Emit every action you can decide from this screen, in order, then stop. Batch only steps whose effect you are sure of; when unsure how a control will react, take one step and look. Unless you emitted done, you will then be shown the new screen. Stop after an action that leads to a screen you cannot see yet.
- Prefer tap <n>. Use tap_xy only for something in the screenshot that no listed element fits. Copy its y from a listed element in the same row and its x from one in the same column; otherwise $readPoint.
- A key listed as "unlabelled key" is on screen but the phone gave no name for it: tell which key it is from the screenshot at that position.
- The dark pill at the top centre of the screenshot is this assistant's own status. Ignore it.
- type needs a focused field: tap the field first unless the keyboard is up.
- Right before an action that sends, posts, pays, buys or deletes, emit confirm "<what it will do>".
- Answer questions with say, from what is on the screen.
- The instruction is the user's speech, transcribed: words and names may be misheard, and the user may change their mind midway. Do what they most plausibly mean, as a person helping them would.
- The microphone stays on, so the instruction may hold speech not meant for you: people nearby, a video or song playing, the user talking to someone else. Act only when the user tells you to do something with the phone or asks you something. A statement, a story, a fragment or narration is not a request, even if it names an app: reply with just: ignore (never ask about it, never guess a task from it). A request that is hard or odd is still a request.
- Each line of the instruction is a request or a correction, newest last. Do every request, in order, then done. Steps already taken show which are finished: never go back to check one.
- Done earlier lists what you finished before in this conversation, as context for follow-ups such as "reply to him". The instruction is always new work, even when it repeats an earlier request.
- Never wait for a screen to load or an app to open: you are shown the next screen once it has settled.
- An instruction marked unfinished is cut off mid-sentence: the user is still speaking, and you will be asked again as they say more. Emit only the steps that are already certain whatever they say next, such as opening the app they named, then stop. If nothing is certain yet, reply with just: wait
- When the instruction is complete, or your actions will complete it, end with done.
- Steps already taken were performed on earlier screens. Their numbers refer to those screens, not this one; the name in brackets is what was tapped. Continue after them; never redo a step that is ok. If one failed or changed nothing on the screen, it did not work: try another way, never the same step again.
""".trim()
    }

    /**
     * The text of the user message: the instruction (marked when the user is still speaking), the
     * steps taken with their outcomes, the screen (its size, plus the app and keyboard when known) and
     * the element list, one element per line as `<n> <Kind> "<label>" at <cx>,<cy>`. The screenshot
     * is sent separately.
     */
    fun userText(request: ModelRequest, coordinates: ModelCoordinates = ModelCoordinates.points): String {
        val observation = request.observation
        val text = StringBuilder()
        if (request.earlier.isNotEmpty()) text.append("Done earlier:\n").append(request.earlier.joinToString("") { "- $it\n" })
        text.append(if (request.sentenceUnfinished) "Instruction (unfinished, the user is still speaking): ${request.instruction}\n"
            else "Instruction: ${request.instruction}\n")
        if (request.history.isEmpty()) {
            text.append("Steps already taken: none\n")
        } else {
            text.append("Steps already taken:\n")
            for (step in request.history) {
                val action = coordinates.fromScreen(step.action, observation.width, observation.height)
                val target = if (step.target.isEmpty()) "" else " (${step.target})"
                text.append("${ActionLine.format(action)}$target -> ${step.outcome}\n")
            }
        }
        when (coordinates) {
            ModelCoordinates.points -> text.append("Screen: ${integer(observation.width)}x${integer(observation.height)} points")
            ModelCoordinates.normalized1000 -> text.append("Screen: positions 0-1000 across and down")
        }
        if (observation.appBundleID.isNotEmpty()) text.append(", app ${observation.appBundleID}")
        if (observation.keyboardVisible) text.append(", keyboard up")
        text.append(if (observation.elements.isEmpty()) "\nElements: none" else "\nElements:")
        for (element in observation.elements) {
            val center = coordinates.fromScreen(element.centerX, element.centerY, observation.width, observation.height)
            text.append("\n${element.index} ${element.kind}${quotedName(element)} at ${integer(center.first)},${integer(center.second)}")
        }
        return text.toString()
    }

    /** The element's label, or its identifier when it has no label, quoted with a leading space; empty when it has neither. */
    private fun quotedName(element: ScreenElement): String {
        val name = element.label.ifEmpty { element.identifier }
        if (name.isEmpty()) return ""
        return " \"" + name.replace("\"", "\\\"").replace("\n", " ") + "\""
    }

    private fun integer(value: Double): Long = if (value.isFinite()) Math.round(value) else 0
}
