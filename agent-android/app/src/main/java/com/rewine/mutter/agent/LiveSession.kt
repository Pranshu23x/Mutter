package com.rewine.mutter.agent

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.util.ArrayDeque
import java.util.concurrent.TimeUnit
import kotlin.math.sqrt

/**
 * The agent's ears for a whole session: the microphone streams over one WebSocket to the agent server's
 * /api/agent/listen, which turns speech into text (Sarvam) and stays open until the user stops the session.
 * Only sound worth hearing is sent (the room's quiet is skipped, and so is the agent's own voice); the
 * connection stays up in between with a ping every 15 s. If the network drops it anyway, it reconnects and
 * sends what was said meanwhile, so no words are lost.
 *
 * The words of a sentence go to [onPartial] as they arrive; [onSentence] gets the whole sentence after
 * [SENTENCE_SILENCE_MS] without new words (as the Mutter bubble does).
 */
class LiveSession(
    private val context: Context,
    private val onPartial: (String) -> Unit,
    private val onSentence: (String) -> Unit,
    /** "Listening", "Reconnecting…" or "Microphone unavailable". */
    private val onState: (String) -> Unit,
    /** The server refused the login: the session can't listen until Mutter hands over a fresh one. */
    private val onSignedOut: () -> Unit,
) {
    companion object {
        private const val TAG = "MutterAgent"
        private const val RATE = 16_000
        private const val CHUNK = RATE / 10 * 2       // 100 ms of 16-bit mono audio
        private const val SENTENCE_SILENCE_MS = 900L
        private const val PRE_ROLL = 5                // chunks kept from just before speech starts (0.5 s)
        private const val HANG = 25                   // chunks still sent after the last loud one (2.5 s)
        private const val HELD_MAX = 150              // chunks kept while reconnecting (15 s)
    }

    private val main = Handler(Looper.getMainLooper())
    private val http = OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build()
    @Volatile private var socket: WebSocket? = null
    @Volatile private var connected = false
    @Volatile private var running = false
    private var retryMs = 1000L
    private var lastHeardFromServer = 0L
    private var heard = ""
    private var recorder: AudioRecord? = null
    private var micThread: Thread? = null
    /** Audio said while the connection was down, sent once it is back. */
    private val held = ArrayDeque<ByteArray>()

    fun start() {
        if (running) return
        running = true
        connect()
        startMic()
        main.postDelayed(keepAlive, 15_000)
    }

    fun stop() {
        running = false
        main.removeCallbacksAndMessages(null)
        micThread?.interrupt(); micThread = null
        recorder?.let { runCatching { it.stop() }; it.release() }; recorder = null
        socket?.close(1000, "stopped"); socket = null
        connected = false
    }

    // ---- the connection ----

    private fun connect() {
        if (!running) return
        val token = Store.token(context)
        if (token.isNullOrBlank()) { onSignedOut(); return }
        val url = Store.serverUrl(context).replaceFirst("http", "ws") + "/api/agent/listen?token=" + Uri.encode(token)
        socket = http.newWebSocket(Request.Builder().url(url).build(), object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                val msg = runCatching { JSONObject(text) }.getOrNull() ?: return
                main.post { if (socket === webSocket) heardFromServer(webSocket, msg) }
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                Log.w(TAG, "session: connection failed: ${t.message} (${response?.code})")
                main.post { lost(webSocket, response?.code == 401) }
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { main.post { lost(webSocket, false) } }
        })
    }

    private fun heardFromServer(webSocket: WebSocket, msg: JSONObject) {
        lastHeardFromServer = System.currentTimeMillis()
        when (msg.optString("type")) {
            "ready" -> {
                Store.setAgentToken(context, msg.optString("token"))
                connected = true
                retryMs = 1000L
                synchronized(held) { while (held.isNotEmpty()) webSocket.send(held.removeFirst().toByteString()) }
                onState("Listening")
                Log.d(TAG, "session: connected")
            }
            // The user is talking (again): the sentence goes on.
            "speech" -> if (msg.optString("state") == "start") main.removeCallbacks(sentenceEnd)
            "text" -> {
                val words = msg.optString("text").trim()
                if (words.isEmpty()) return
                heard = listOf(heard, words).filter { it.isNotEmpty() }.joinToString(" ")
                onPartial(heard)
                main.removeCallbacks(sentenceEnd)
                main.postDelayed(sentenceEnd, SENTENCE_SILENCE_MS)
            }
        }
    }

    private val sentenceEnd = Runnable {
        val sentence = heard
        heard = ""
        if (sentence.isNotEmpty()) onSentence(sentence)
    }

    private fun lost(webSocket: WebSocket, signedOut: Boolean) {
        if (socket !== webSocket) return
        socket = null
        connected = false
        if (!running) return
        if (signedOut) { Store.setAgentToken(context, null); onSignedOut(); return }
        onState("Reconnecting…")
        main.postDelayed({ if (running && socket == null) connect() }, retryMs)
        retryMs = minOf(retryMs * 2, 15_000L)
    }

    /** A ping every 15 s; a connection that stopped answering for 45 s is replaced. */
    private val keepAlive: Runnable = object : Runnable {
        override fun run() {
            if (!running) return
            val s = socket
            if (s != null && connected) {
                if (System.currentTimeMillis() - lastHeardFromServer > 45_000) { s.cancel(); lost(s, false) } else s.send("ping")
            }
            main.postDelayed(this, 15_000)
        }
    }

    // ---- the microphone ----

    @SuppressLint("MissingPermission") // TalkService only starts once RECORD_AUDIO is granted
    private fun startMic() {
        val min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val r = runCatching {
            AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, maxOf(min, CHUNK) * 2)
        }.getOrNull()
        if (r == null || r.state != AudioRecord.STATE_INITIALIZED) { r?.release(); onState("Microphone unavailable"); return }
        recorder = r
        r.startRecording()
        micThread = Thread { listen(r) }.apply { start() }
    }

    /**
     * Sends speech, not silence: a chunk is loud when it stands well above the room's background level. From
     * the first loud chunk (with half a second from just before it) until 2.5 s after the last one, audio goes
     * out; then "flush" asks for the last words. While the agent itself is talking, nothing is sent.
     */
    private fun listen(r: AudioRecord) {
        val recent = ArrayDeque<ByteArray>()
        var floor = -1.0
        var sinceLoud = Int.MAX_VALUE
        var quietUntil = 0L
        while (running && !Thread.currentThread().isInterrupted) {
            val buf = ByteArray(CHUNK)
            val read = r.read(buf, 0, CHUNK)
            if (read <= 0) continue
            val chunk = if (read == CHUNK) buf else buf.copyOf(read)
            val level = rms(chunk)
            floor = when {
                floor < 0 -> level
                level < floor -> floor * 0.9 + level * 0.1
                else -> floor * 0.995 + level * 0.005
            }
            val agentTalking = AgentService.instance?.isSpeaking == true
            if (agentTalking) quietUntil = System.currentTimeMillis() + 400
            if (agentTalking || System.currentTimeMillis() < quietUntil) {
                if (sinceLoud <= HANG) { sinceLoud = Int.MAX_VALUE; send(null) }
                recent.clear()
                continue
            }
            val loud = level > maxOf(floor * 2.5, 0.004)
            if (loud) {
                if (sinceLoud > HANG) while (recent.isNotEmpty()) send(recent.removeFirst()) // speech starts
                sinceLoud = 0
            } else if (sinceLoud != Int.MAX_VALUE) sinceLoud++
            when {
                sinceLoud <= HANG -> send(chunk)
                sinceLoud == HANG + 1 -> { send(null); sinceLoud = Int.MAX_VALUE } // speech over
                else -> { recent.addLast(chunk); if (recent.size > PRE_ROLL) recent.removeFirst() }
            }
        }
    }

    /** Audio out (or, for null, "flush"); held while the connection is down. */
    private fun send(chunk: ByteArray?) {
        val s = socket
        if (s != null && connected) {
            if (chunk == null) s.send("flush") else s.send(chunk.toByteString())
        } else if (chunk != null) synchronized(held) {
            held.addLast(chunk)
            if (held.size > HELD_MAX) held.removeFirst()
        }
    }

    private fun rms(chunk: ByteArray): Double {
        var sum = 0.0; var n = 0; var i = 0
        while (i + 1 < chunk.size) {
            val v = ((chunk[i + 1].toInt() shl 8) or (chunk[i].toInt() and 0xFF)).toShort().toDouble() / 32768.0
            sum += v * v; n++; i += 2
        }
        return if (n > 0) sqrt(sum / n) else 0.0
    }
}
