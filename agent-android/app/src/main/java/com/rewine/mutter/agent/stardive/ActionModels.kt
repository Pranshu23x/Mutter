// Port of Stardive's Core/ActionModels (Apache-2.0): ActionModelError, ModelCoordinates,
// ServerSentEventDecoder, ChatCompletionsReply, ChatCompletionsActionModel, RetryingActionModel,
// FallbackActionModel. Kotlin flows stand in for AsyncThrowingStream; cancelling the collector
// cancels the HTTP request, as in Swift.
package com.rewine.mutter.agent.stardive

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL

/** Why a hosted action model produced no complete reply. */
sealed class ActionModelError(message: String) : Exception(message) {
    /** HTTP 429. `retryAfter` is how long the endpoint asked callers to wait, in seconds, when it said. */
    class RateLimited(val retryAfter: Double?, val text: String) :
        ActionModelError("Rate limited (HTTP 429)${retryAfter?.let { ", retry after ${Math.ceil(it).toInt()} s" } ?: ""}: $text")
    class Http(val status: Int, val text: String) : ActionModelError("HTTP $status: $text")
    class TimedOut(val seconds: Double) : ActionModelError("No complete reply within ${seconds.toInt()} s")
    class Network(val reason: String) : ActionModelError("Network error: $reason")
    /** The stream reported an error, carried data that is not a chunk, ended early, or held no action. */
    class BadReply(val reason: String) : ActionModelError("Bad reply: $reason")
}

/** The space in which a model is shown positions and writes `tap_xy` points. */
enum class ModelCoordinates {
    /** Screen points, origin top left, the space `Action.TapPoint` uses. */
    points,
    /** 0 to 1000 across the screen's width and down its height (Gemini models write points this way). */
    normalized1000;

    fun fromScreen(x: Double, y: Double, width: Double, height: Double): Pair<Double, Double> = when (this) {
        points -> x to y
        normalized1000 -> (if (width > 0) x * 1000 / width else 0.0) to (if (height > 0) y * 1000 / height else 0.0)
    }

    /** `action` with a point tap written in this space converted to screen points. */
    fun toScreen(action: Action, width: Double, height: Double): Action {
        if (action !is Action.TapPoint || this != normalized1000) return action
        return Action.TapPoint(Math.rint(action.x * width / 1000), Math.rint(action.y * height / 1000))
    }

    /** `action` with a point tap in screen points converted to this space. */
    fun fromScreen(action: Action, width: Double, height: Double): Action {
        if (action !is Action.TapPoint || this != normalized1000) return action
        val p = fromScreen(action.x, action.y, width, height)
        return Action.TapPoint(Math.rint(p.first), Math.rint(p.second))
    }
}

/**
 * Splits a server-sent-events byte stream into `data:` payloads. Lines end at "\n", "\r\n" or "\r",
 * and are decoded as UTF-8 only once complete; an unterminated line at the end is discarded.
 */
class ServerSentEventDecoder {
    private val line = java.io.ByteArrayOutputStream()
    private var afterCarriageReturn = false

    /** Adds one byte and returns the payload of the data line it completes, if any. */
    fun push(byte: Int): String? {
        val wasAfterCarriageReturn = afterCarriageReturn
        afterCarriageReturn = byte == 0x0D
        return when {
            byte == 0x0A && wasAfterCarriageReturn -> null
            byte == 0x0A || byte == 0x0D -> endLine()
            else -> { line.write(byte); null }
        }
    }

    private fun endLine(): String? {
        val bytes = line.toByteArray()
        line.reset()
        val field = "data:".toByteArray()
        if (bytes.size < field.size || !bytes.copyOfRange(0, field.size).contentEquals(field)) return null
        var start = field.size
        if (start < bytes.size && bytes[start] == 0x20.toByte()) start++
        return String(bytes, start, bytes.size - start, Charsets.UTF_8)
    }
}

/**
 * One streamed chat-completions reply, assembled from its SSE `data:` payloads: actions as their
 * lines complete, then the timing. Answer text comes from `choices[].delta.content`; reasoning text
 * counts as the first token but is never parsed for actions. A reply without any action is an error.
 */
class ChatCompletionsReply {
    private val parser = ActionLineParser()
    private var receivedPayload = false
    private var firstToken: Double? = null
    private var firstAction: Double? = null
    private var promptTokens = 0
    private var completionTokens = 0
    private var finishReason: String? = null
    private val answerStart = StringBuilder()
    /** Whether the endpoint sent `[DONE]`. */
    var isComplete = false
        private set

    /** Handles one payload that arrived `elapsedMs` after the request was sent; returns the actions it completed. */
    fun receive(payload: String, elapsedMs: Double): List<Action> {
        receivedPayload = true
        if (payload.trim() == "[DONE]") { isComplete = true; return emptyList() }
        val chunk = try { JSONObject(payload) } catch (e: Exception) {
            throw ActionModelError.BadReply("the stream sent something that is not a chat-completions chunk: ${payload.take(200)}")
        }
        if (chunk.has("error") && !chunk.isNull("error")) {
            val error = chunk.get("error")
            val message = if (error is JSONObject) error.optString("message", "no message") else error.toString()
            val code = if (error is JSONObject) error.opt("code")?.toString()?.toIntOrNull() else null
            // Android addition: some providers send a rate limit as a stream error without a numeric code.
            val limited = code == 429 || Regex("rate limit|too many requests", RegexOption.IGNORE_CASE).containsMatchIn(message)
            throw if (limited) ActionModelError.RateLimited(null, message)
            else ActionModelError.BadReply("the endpoint reported an error in the stream: $message")
        }
        chunk.optJSONObject("usage")?.let { usage ->
            if (usage.has("prompt_tokens")) promptTokens = usage.optInt("prompt_tokens", promptTokens)
            if (usage.has("completion_tokens")) completionTokens = usage.optInt("completion_tokens", completionTokens)
        }
        val actions = ArrayList<Action>()
        val choices = chunk.optJSONArray("choices") ?: JSONArray()
        for (i in 0 until choices.length()) {
            val choice = choices.optJSONObject(i) ?: continue
            if (!choice.isNull("finish_reason") && choice.has("finish_reason")) finishReason = choice.optString("finish_reason")
            val delta = choice.optJSONObject("delta")
            val content = delta?.optStringOrEmpty("content") ?: ""
            val reasoning = delta?.optStringOrEmpty("reasoning")?.ifEmpty { null } ?: delta?.optStringOrEmpty("reasoning_content") ?: ""
            if (firstToken == null && (content.isNotEmpty() || reasoning.isNotEmpty())) firstToken = elapsedMs
            if (answerStart.length < 200) answerStart.append(content.take(200 - answerStart.length))
            actions += parser.feed(content)
        }
        if (firstAction == null && actions.isNotEmpty()) firstAction = elapsedMs
        return actions
    }

    /**
     * Ends the reply when the stream closes or sends `[DONE]`. Returns the actions on the final
     * unterminated line, if any, and the timing. A reply cut off by the token limit keeps the
     * actions already emitted but drops its unfinished last line.
     */
    fun finish(elapsedMs: Double): Pair<List<Action>, ModelTiming> {
        if (!receivedPayload) throw ActionModelError.BadReply("the endpoint closed the stream without sending any data")
        var actions: List<Action> = emptyList()
        if (finishReason == "length") {
            if (firstAction == null) throw ActionModelError.BadReply("the token limit (max_tokens) ended the reply before any action")
        } else {
            if (!isComplete && finishReason == null) throw ActionModelError.BadReply("the stream ended before the reply was complete")
            actions = parser.finish()
            if (actions.isNotEmpty() && firstAction == null) firstAction = elapsedMs
            if (firstAction == null) {
                val answer = answerStart.toString().trim()
                throw ActionModelError.BadReply(if (answer.isEmpty()) "the model's answer was empty" else "the model's answer held no action: $answer")
            }
        }
        return actions to ModelTiming(firstToken ?: elapsedMs, firstAction ?: elapsedMs, elapsedMs, promptTokens, completionTokens)
    }

    private fun JSONObject.optStringOrEmpty(key: String): String = if (isNull(key)) "" else optString(key, "")
}

/**
 * An `ActionModel` backed by an OpenAI-compatible streaming chat-completions endpoint. Each request
 * sends `ActionPrompt.system` and one user message holding `ActionPrompt.userText` and, when enabled,
 * the screenshot as a JPEG data URL. Actions are emitted as soon as their lines arrive; `Finished`
 * comes last. A reply without any action fails with `BadReply`.
 */
class ChatCompletionsActionModel(val configuration: Configuration) : ActionModel {
    data class Configuration(
        /** The chat-completions URL. */
        val endpoint: String,
        /** Sent as a bearer token. (Here: the user's Mutter login; the server holds the model keys.) */
        val apiKey: String,
        /** The model id sent in the request body. */
        val model: String,
        val name: String = model,
        /** Added to the request body, such as `max_tokens`; a key here replaces the default. */
        val extraBody: JSONObject = JSONObject(),
        /** The longest the whole reply may take, in seconds. */
        val timeout: Double = 30.0,
        /** Whether the screenshot is sent. Without it the model decides from the element list. */
        val sendsScreenshot: Boolean = true,
        val coordinates: ModelCoordinates = ModelCoordinates.points,
        /** Sent as X-Task-Id, so the server's log can group a task's requests. */
        val taskId: () -> String? = { null },
    )

    override val name: String get() = configuration.name

    override fun actions(request: ModelRequest): Flow<ModelEvent> = flow {
        val c = configuration
        val body = makeBody(request)
        val start = System.nanoTime()
        val elapsed = { (System.nanoTime() - start) / 1e6 }
        try {
            withTimeout((c.timeout * 1000).toLong()) {
                val connection = (URL(c.endpoint).openConnection() as HttpURLConnection)
                // Ending the collector closes the connection, which unblocks a read in progress.
                val closing = currentCoroutineContext()[Job]?.invokeOnCompletion { connection.disconnect() }
                var complete = false
                try {
                    connection.requestMethod = "POST"
                    connection.connectTimeout = (c.timeout * 1000).toInt()
                    connection.readTimeout = (c.timeout * 1000).toInt()
                    connection.doOutput = true
                    connection.setRequestProperty("Authorization", "Bearer ${c.apiKey}")
                    connection.setRequestProperty("Content-Type", "application/json")
                    connection.setRequestProperty("Accept", "text/event-stream")
                    c.taskId()?.let { connection.setRequestProperty("X-Task-Id", it) }
                    connection.outputStream.use { it.write(body.toByteArray()) }
                    val status = connection.responseCode
                    if (status !in 200..299) throw httpError(connection, status)
                    val decoder = ServerSentEventDecoder()
                    val reply = ChatCompletionsReply()
                    BufferedInputStream(connection.inputStream).use { input ->
                        while (true) {
                            currentCoroutineContext().ensureActive()
                            val byte = input.read()
                            if (byte < 0) break
                            val payload = decoder.push(byte) ?: continue
                            for (action in reply.receive(payload, elapsed())) {
                                emit(ModelEvent.ActionEvent(c.coordinates.toScreen(action, request.observation.width, request.observation.height)))
                            }
                            if (reply.isComplete) break
                        }
                    }
                    currentCoroutineContext().ensureActive()
                    val (actions, timing) = reply.finish(elapsed())
                    for (action in actions) emit(ModelEvent.ActionEvent(c.coordinates.toScreen(action, request.observation.width, request.observation.height)))
                    emit(ModelEvent.Finished(timing))
                    complete = true
                } finally {
                    closing?.dispose()
                    // A finished reply leaves the connection open for the next request (no new TLS handshake).
                    if (!complete) connection.disconnect()
                }
            }
        } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
            throw ActionModelError.TimedOut(c.timeout)
        } catch (e: CancellationException) {
            throw e
        } catch (e: ActionModelError) {
            throw redacting(e)
        } catch (e: SocketTimeoutException) {
            throw ActionModelError.TimedOut(c.timeout)
        } catch (e: IOException) {
            currentCoroutineContext().ensureActive()
            throw redacting(ActionModelError.Network(e.message ?: e.javaClass.simpleName))
        }
    }.flowOn(Dispatchers.IO)

    /** The request body: a streaming POST with the system prompt, one user message and the extra parameters. */
    fun makeBody(request: ModelRequest): String {
        val c = configuration
        val text = ActionPrompt.userText(request, c.coordinates)
        val jpeg = request.observation.jpeg
        val userContent: Any = if (c.sendsScreenshot && jpeg != null) JSONArray()
            .put(JSONObject().put("type", "text").put("text", text))
            .put(JSONObject().put("type", "image_url").put("image_url",
                JSONObject().put("url", "data:image/jpeg;base64," + android.util.Base64.encodeToString(jpeg, android.util.Base64.NO_WRAP))))
        else text
        val body = JSONObject()
            .put("model", c.model)
            .put("stream", true)
            .put("messages", JSONArray()
                .put(JSONObject().put("role", "system").put("content", ActionPrompt.system(c.coordinates)))
                .put(JSONObject().put("role", "user").put("content", userContent)))
        for (key in c.extraBody.keys()) body.put(key, c.extraBody.get(key))
        return body.toString()
    }

    /** The error for a non-success response, with the server's message from a JSON error body or its text. */
    private fun httpError(connection: HttpURLConnection, status: Int): ActionModelError {
        val text = try { connection.errorStream?.use { it.readBytes().take(8192).toByteArray().toString(Charsets.UTF_8) } ?: "" } catch (e: IOException) { "" }
        val message = serverMessage(text) ?: "HTTP $status"
        if (status != 429) return ActionModelError.Http(status, message)
        val retryAfter = connection.getHeaderField("Retry-After")?.trim()?.toDoubleOrNull()
        return ActionModelError.RateLimited(retryAfter, message)
    }

    private fun serverMessage(text: String): String? {
        try {
            val json = JSONObject(text)
            json.optJSONObject("error")?.optString("message")?.takeIf { it.isNotEmpty() }?.let { return it }
            for (key in listOf("message", "error", "detail")) json.optString(key).takeIf { it.isNotEmpty() }?.let { return it }
        } catch (e: Exception) { }
        return text.trim().takeIf { it.isNotEmpty() }?.take(500)
    }

    /** Removes the bearer token (whole, first 8 or last 4 characters) from messages, since servers echo masked keys. */
    private fun redacting(error: ActionModelError): ActionModelError {
        val key = configuration.apiKey
        fun redact(text: String): String {
            if (key.isEmpty()) return text
            if (key.length < 12) return text.replace(key, "[key]")
            return listOf(key, key.take(8), key.takeLast(4)).fold(text) { t, k -> t.replace(k, "[key]") }
        }
        return when (error) {
            is ActionModelError.RateLimited -> ActionModelError.RateLimited(error.retryAfter, redact(error.text))
            is ActionModelError.Http -> ActionModelError.Http(error.status, redact(error.text))
            is ActionModelError.Network -> ActionModelError.Network(redact(error.reason))
            is ActionModelError.BadReply -> ActionModelError.BadReply(redact(error.reason))
            is ActionModelError.TimedOut -> error
        }
    }
}

/**
 * Asks `model` again when its reply held no action. Only `BadReply` failures before the first
 * action are retried: rate limits, timeouts and network errors go straight to the caller.
 */
class RetryingActionModel(val model: ActionModel, retries: Int = 1) : ActionModel {
    private val retries = maxOf(0, retries)
    override val name: String get() = model.name

    override fun actions(request: ModelRequest): Flow<ModelEvent> = flow {
        var attempt = 0
        while (true) {
            var emittedAction = false
            try {
                model.actions(request).collect { event ->
                    if (event is ModelEvent.ActionEvent) emittedAction = true
                    emit(event)
                }
                currentCoroutineContext().ensureActive()
                return@flow
            } catch (e: ActionModelError.BadReply) {
                if (emittedAction || attempt >= retries) throw e
                currentCoroutineContext().ensureActive()
                attempt += 1
            }
        }
    }
}

/**
 * Answers with `primary`, or with `secondary` when the primary fails before its first action. After
 * the primary is rate limited, requests go straight to the secondary until the limit window has
 * passed: the `Retry-After` the endpoint gave, or `rateLimitWindow` seconds. If the primary fails
 * after emitting actions, its error propagates, because those actions may already have run.
 * Cancellation never falls back.
 */
class FallbackActionModel(
    val primary: ActionModel,
    val secondary: ActionModel,
    val rateLimitWindow: Double = 60.0,
    private val now: () -> Long = { System.currentTimeMillis() },
) : ActionModel {
    private val lock = Mutex()
    private var limitedUntil: Long? = null

    override val name: String get() = "${primary.name} or ${secondary.name}"

    override fun actions(request: ModelRequest): Flow<ModelEvent> = flow {
        val limited = lock.withLock { limitedUntil?.let { now() < it } ?: false }
        if (limited) {
            secondary.actions(request).collect { emit(it) }
            currentCoroutineContext().ensureActive()
            return@flow
        }
        var emittedAction = false
        try {
            primary.actions(request).collect { event ->
                if (event is ModelEvent.ActionEvent) emittedAction = true
                emit(event)
            }
            currentCoroutineContext().ensureActive()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (emittedAction) throw e
            currentCoroutineContext().ensureActive()
            // Android addition: out of credits (HTTP 402) or a refused key lasts longer than a rate limit, so the
            // secondary answers for ten minutes rather than paying a failed round trip on every look.
            val window = when {
                e is ActionModelError.RateLimited -> e.retryAfter ?: rateLimitWindow
                e is ActionModelError.Http && e.status in setOf(401, 402, 403) -> 600.0
                // A relay or upstream that is down (the owner's PC off, a tunnel gone) stays down for a while.
                e is ActionModelError.Http && e.status in setOf(502, 503, 504, 530) -> 120.0
                else -> null
            }
            if (window != null) {
                val end = now() + (window * 1000).toLong()
                lock.withLock { limitedUntil = maxOf(limitedUntil ?: end, end) }
            }
            secondary.actions(request).collect { emit(it) }
            currentCoroutineContext().ensureActive()
        }
    }
}
