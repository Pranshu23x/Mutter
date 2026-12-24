// Port of Stardive's Core/ActionModels/ActionLine.swift and ActionLineParser.swift (Apache-2.0).
package com.rewine.mutter.agent.stardive

/**
 * Reads and writes one action in the line format documented on `Action`.
 *
 * Parsing is tolerant of how models actually write: it ignores case, leading bullets and numbering
 * ("- ", "1. ", "2) "), Markdown backticks and asterisks, trailing punctuation, "tap #12",
 * "tap(12)", "tap <12>", "tap_xy 376, 870", "tap_xy(376, 870)", "type: ...", straight or
 * typographic quotes and backslash escapes inside them. A short note after an action, such as
 * "tap 12 (the 7 key)", is ignored, but prose that merely starts with a keyword, such as
 * "tap 12 would be the 7 key" or "Type the number", is not an action.
 */
object ActionLine {
    /** Parses one line of model output, or returns null when the line is not an action. */
    fun parse(line: String): Action? {
        var text = stripDecorations(line)
        val keyword = text.takeWhile { it.code < 128 && (it.isLetter() || it == '_' || it == '-') }
        text = text.drop(keyword.length)
        if (keyword.isEmpty() || !startsWithSeparator(text)) return null
        var argument = text.dropWhile { it.isWhitespace() }
        if (argument.firstOrNull() == ':') argument = argument.drop(1).dropWhile { it.isWhitespace() }
        argument = unwrapParentheses(argument)

        return when (keyword.lowercase()) {
            "tap" -> tap(argument)
            "tap_xy", "tap-xy", "tapxy" -> point(argument)?.let { Action.TapPoint(it.first, it.second) }
            "type" -> quoted(argument)?.let { Action.Type(it) }
            "enter" -> if (isNote(argument)) Action.Enter else null
            "home" -> if (isNote(argument)) Action.Home else null
            "back" -> if (isNote(argument)) Action.Back else null
            "recents" -> if (isNote(argument)) Action.Recents else null
            "notifications" -> if (isNote(argument)) Action.Notifications else null
            "quick_settings", "quick-settings", "quicksettings" -> if (isNote(argument)) Action.QuickSettings else null
            "swipe" -> swipe(argument)
            "open" -> textArgument(argument)?.let { if (it.isEmpty()) null else Action.Open(it) }
            "wait" -> wait(argument)
            "confirm" -> textArgument(argument)?.let { Action.Confirm(it) }
            "say" -> textArgument(argument)?.let { if (it.isEmpty()) null else Action.Say(it) }
            "ask" -> textArgument(argument)?.let { if (it.isEmpty()) null else Action.Ask(it) }
            "done" -> textArgument(argument)?.let { Action.Done(it) }
            "ignore" -> if (isNote(argument)) Action.Ignore else null
            else -> null
        }
    }

    /** Writes `action` the way the prompt teaches it. `parse` reads the result back unchanged. */
    fun format(action: Action): String = when (action) {
        is Action.Tap -> "tap ${action.element}"
        is Action.TapPoint -> "tap_xy ${number(action.x)} ${number(action.y)}"
        is Action.Type -> "type ${quote(action.text)}"
        Action.Enter -> "enter"
        is Action.Swipe -> "swipe ${action.direction.name}"
        Action.Home -> "home"
        Action.Back -> "back"
        Action.Recents -> "recents"
        Action.Notifications -> "notifications"
        Action.QuickSettings -> "quick_settings"
        is Action.Open -> "open ${quote(action.app)}"
        is Action.Wait -> "wait ${number(action.seconds)}"
        is Action.Confirm -> "confirm ${quote(action.what)}"
        is Action.Say -> "say ${quote(action.text)}"
        is Action.Ask -> "ask ${quote(action.text)}"
        is Action.Done -> if (action.summary.isEmpty()) "done" else "done ${quote(action.summary)}"
        Action.Ignore -> "ignore"
    }

    // MARK: - Arguments

    private val elementPattern = Regex("""^[#\[<]?\s*(\d+)\s*[\]>]?(.*)$""")
    private val pointPattern = Regex(
        """^\[?\s*(?:x\s*[:=]\s*)?(-?\d+(?:\.\d+)?)\s*(?:,\s*|\s+)(?:y\s*[:=]\s*)?(-?\d+(?:\.\d+)?)\s*[\])]?(.*)$""",
        RegexOption.IGNORE_CASE,
    )
    private val secondsPattern = Regex("""^(\d+(?:\.\d+)?)\s*(?:seconds|second|secs|sec|s)?(.*)$""", RegexOption.IGNORE_CASE)

    private fun tap(argument: String): Action? {
        point(argument)?.let { return Action.TapPoint(it.first, it.second) }
        val match = elementPattern.matchEntire(argument) ?: return null
        if (!isNote(match.groupValues[2])) return null
        val element = match.groupValues[1].toIntOrNull() ?: return null
        return if (element >= 1) Action.Tap(element) else null
    }

    private fun point(argument: String): Pair<Double, Double>? {
        val match = pointPattern.matchEntire(argument) ?: return null
        if (!isNote(match.groupValues[3])) return null
        val x = match.groupValues[1].toDoubleOrNull() ?: return null
        val y = match.groupValues[2].toDoubleOrNull() ?: return null
        return x to y
    }

    private fun swipe(argument: String): Action? {
        val afterQuotes = argument.dropWhile { isQuote(it) }
        val word = afterQuotes.takeWhile { it.isLetter() }
        val direction = SwipeDirection.entries.firstOrNull { it.name == word.lowercase() } ?: return null
        return if (isNote(afterQuotes.drop(word.length).dropWhile { isQuote(it) })) Action.Swipe(direction) else null
    }

    private fun wait(argument: String): Action? {
        if (isNote(argument)) return Action.Wait(0.0) // bare "wait": nothing to do yet
        val match = secondsPattern.matchEntire(argument) ?: return null
        if (!isNote(match.groupValues[2])) return null
        return match.groupValues[1].toDoubleOrNull()?.let { Action.Wait(it) }
    }

    /** Quoted text, or the bare argument without trailing punctuation. */
    private fun textArgument(argument: String): String? {
        val first = argument.firstOrNull()
        if (first != null && isQuote(first)) return quoted(argument)
        return argument.trimEnd { it.isWhitespace() || ".,;:!".contains(it) }
    }

    /**
     * The text inside a quoted argument, unescaped. It ends at the last matching closing quote on
     * the line, so unescaped inner quotes and apostrophes survive; without one it runs to the end.
     */
    private fun quoted(argument: String): String? {
        val opening = argument.firstOrNull() ?: return null
        if (!isQuote(opening)) return null
        val closers = if (isDoubleQuote(opening)) doubleQuotes else singleQuotes
        val body = argument.drop(1)
        var end = body.length
        var escaped = false
        for (index in body.indices) {
            if (escaped) { escaped = false; continue }
            if (body[index] == '\\') escaped = true else if (closers.contains(body[index])) end = index
        }
        if (end == body.length) end = body.indexOfLast { !it.isWhitespace() } + 1
        return unescape(body.substring(0, end))
    }

    /** Resolves `\"`, `\'` (and typographic quotes), `\\` and `\n`; any other backslash is kept. */
    private fun unescape(text: String): String {
        val result = StringBuilder()
        var escaped = false
        for (character in text) {
            if (!escaped) {
                if (character == '\\') escaped = true else result.append(character)
                continue
            }
            escaped = false
            when {
                character == 'n' -> result.append('\n')
                character == '\\' -> result.append('\\')
                isQuote(character) -> result.append(character)
                else -> result.append('\\').append(character)
            }
        }
        if (escaped) result.append('\\')
        return result.toString()
    }

    // MARK: - Line shape

    private val doubleQuotes = setOf('"', '\u201C', '\u201D', '\u201E')
    private val singleQuotes = setOf('\'', '\u2018', '\u2019')
    private fun isDoubleQuote(c: Char) = doubleQuotes.contains(c)
    private fun isQuote(c: Char) = doubleQuotes.contains(c) || singleQuotes.contains(c)

    private val bulletPattern = Regex("""^(?:[-*•‣◦·–—>]+|(?:step\s*)?\(?\d{1,3}\s*[.):]\)?)\s*""", RegexOption.IGNORE_CASE)

    /** Removes surrounding whitespace, list bullets, numbering and Markdown emphasis. */
    private fun stripDecorations(line: String): String {
        var text = line.trim()
        while (true) {
            val before = text.length
            bulletPattern.find(text)?.let { text = text.substring(it.range.last + 1) }
            text = text.dropWhile { it == '`' || it == '*' || it.isWhitespace() }
            text = text.dropLastWhile { it == '`' || it == '*' || it.isWhitespace() }
            if (text.length == before) return text
        }
    }

    /** Whether the text after a keyword can start an argument: "tap 3", "tap(3)", "say:", "done.". */
    private fun startsWithSeparator(text: String): Boolean {
        val first = text.firstOrNull() ?: return true
        return !(first.isLetterOrDigit() || first == '_')
    }

    /** Removes one pair of parentheses around the whole argument, as in "tap_xy(376, 870)". */
    private fun unwrapParentheses(argument: String): String {
        if (argument.firstOrNull() != '(') return argument
        val close = argument.lastIndexOf(')')
        if (close < 0) return argument
        return argument.substring(1, close).trim()
    }

    /** Whether what follows an action's arguments is empty or a note like "(the 7 key)" rather than more words. */
    private fun isNote(rest: String): Boolean {
        val first = rest.firstOrNull { !it.isWhitespace() } ?: return true
        return !first.isLetterOrDigit()
    }

    // MARK: - Formatting

    private fun number(value: Double): String =
        if (value == Math.rint(value) && Math.abs(value) < 1e15) value.toLong().toString() else value.toString()

    private fun quote(text: String): String {
        val escaped = StringBuilder()
        for (c in text) when (c) {
            '\\' -> escaped.append("\\\\")
            '"' -> escaped.append("\\\"")
            '\n' -> escaped.append("\\n")
            else -> escaped.append(c)
        }
        return "\"$escaped\""
    }
}

/**
 * Turns streamed model text into actions as soon as each line is complete. A line ends at any
 * newline; lines that are not actions are skipped. A line holding several actions is read as all
 * of them when they are run together after a number ("tap 38tap_xy 376 905"), or separated by ","
 * or ";" ("tap 37, tap 40"). The text of `type`, `say`, `open`, `confirm` and `done` is never split.
 */
class ActionLineParser {
    private var pending = StringBuilder()

    /** Adds a text delta and returns the actions on the lines it completed, in order. */
    fun feed(delta: String): List<Action> {
        pending.append(delta)
        val actions = ArrayList<Action>()
        while (true) {
            val newline = pending.indexOfFirst { it == '\n' || it == '\r' }
            if (newline < 0) break
            actions += actions(onLine = pending.substring(0, newline))
            pending.delete(0, newline + 1)
        }
        return actions
    }

    /** Parses the final line, which the stream ended without terminating, and clears it. */
    fun finish(): List<Action> {
        val line = pending.toString()
        pending = StringBuilder()
        return actions(onLine = line)
    }

    companion object {
        private val invoke = Regex("""invoke name="([^"]+)"""")
        private val keywords = listOf("tap", "type", "enter", "swipe", "home", "back", "recents", "notifications", "quick_settings", "open", "wait", "confirm", "say", "ask", "done", "ignore")

        /**
         * The actions on `line`: the pieces of a split line when there are two or more and every one
         * parses, or else the line read as one action, or none.
         */
        fun actions(onLine: String): List<Action> {
            // DeepSeek sometimes wraps an action in its own tool-call markup: <｜DSML｜ invoke name="swipe up">.
            if (onLine.contains("DSML")) return invoke.findAll(onLine).flatMap { actions(it.groupValues[1]) }.toList()
            val whole = ActionLine.parse(onLine)
            if (whole != null && carriesText(whole)) return listOf(whole)
            val pieces = split(onLine)
            if (pieces.size > 1) {
                val actions = pieces.mapNotNull { ActionLine.parse(it) }
                if (actions.size == pieces.size) return actions
            }
            return listOfNotNull(whole)
        }

        /** `line` cut before each keyword that directly follows a digit, or follows "," or ";" and any spaces. */
        private fun split(line: String): List<String> {
            val pieces = ArrayList<String>()
            var start = 0
            var index = 0
            while (index < line.length) {
                var next = index + 1
                if (line[index] == ',' || line[index] == ';') {
                    next = (next until line.length).firstOrNull { !line[it].isWhitespace() } ?: line.length
                } else if (!line[index].isDigit()) {
                    index = next
                    continue
                }
                if (next < line.length && startsWithKeyword(line.substring(next))) {
                    pieces.add(line.substring(start, next))
                    start = next
                }
                index = next
            }
            pieces.add(line.substring(start))
            return pieces
        }

        private fun carriesText(action: Action) =
            action is Action.Type || action is Action.Say || action is Action.Ask || action is Action.Open || action is Action.Confirm || action is Action.Done

        private fun startsWithKeyword(text: String): Boolean {
            val word = text.takeWhile { it.isLetter() }.lowercase()
            return keywords.contains(word)
        }
    }
}
