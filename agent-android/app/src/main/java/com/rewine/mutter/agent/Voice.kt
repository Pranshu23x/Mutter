package com.rewine.mutter.agent

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue

/**
 * The agent's voice. Lines are spoken one after another in a natural voice (Sarvam's Bulbul, through the agent
 * server, which holds the key), or with Android's own voice when that isn't available. While it speaks it tells
 * Mutter, so the open conversation stops listening and doesn't hear the agent as an instruction.
 */
class Voice(private val context: Context) {
    private val queue = LinkedBlockingQueue<String>()
    private val worker = Executors.newSingleThreadExecutor()
    @Volatile private var player: MediaPlayer? = null
    @Volatile private var generation = 0
    private var tts: TextToSpeech? = null
    @Volatile var speaking = false
        private set

    init {
        tts = TextToSpeech(context) { ok -> if (ok == TextToSpeech.SUCCESS) tts?.language = Locale("en", "IN") }
        // Ends quietly when shut down (shutdownNow interrupts the wait for the next line).
        worker.execute {
            try { while (!Thread.currentThread().isInterrupted) speakNext(queue.take()) } catch (_: InterruptedException) {}
        }
    }

    fun say(text: String) { if (text.isNotBlank()) queue.put(text.trim()) }

    /** The user talked over the agent: drop what is queued and stop the current line. */
    fun interrupt() {
        generation++
        queue.clear()
        runCatching { player?.stop() }
        tts?.stop()
    }

    fun shutdown() { interrupt(); tts?.shutdown(); worker.shutdownNow() }

    private fun speakNext(text: String) {
        val mine = generation
        setSpeaking(true)
        try {
            val audio = sarvam(text)
            if (mine != generation) return
            android.util.Log.d("MutterAgent", "voice: ${if (audio != null) "sarvam" else "android"}: $text")
            if (audio != null) playWav(audio, mine) else androidTts(text, mine)
        } finally {
            if (queue.isEmpty()) setSpeaking(false)
        }
    }

    /** Sarvam TTS through the agent server: WAV bytes, or null (no login, no key, offline). */
    private fun sarvam(text: String): ByteArray? = runCatching {
        val token = Store.token(context) ?: return null
        val conn = URL("${Store.serverUrl(context)}/api/agent/tts").openConnection() as HttpURLConnection
        conn.connectTimeout = 4000; conn.readTimeout = 8000
        conn.requestMethod = "POST"; conn.doOutput = true
        conn.setRequestProperty("Authorization", "Bearer $token")
        conn.setRequestProperty("Content-Type", "application/json")
        conn.outputStream.use { it.write(JSONObject().put("text", text.take(400)).toString().toByteArray()) }
        if (conn.responseCode != 200) return null
        val body = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
        Base64.decode(body.getString("audio"), Base64.DEFAULT)
    }.getOrNull()

    private fun playWav(audio: ByteArray, mine: Int) {
        val file = File(context.cacheDir, "voice.wav").apply { writeBytes(audio) }
        val done = java.util.concurrent.CountDownLatch(1)
        val p = MediaPlayer()
        player = p
        runCatching {
            p.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANT)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
            p.setDataSource(file.path)
            p.setOnCompletionListener { done.countDown() }
            p.setOnErrorListener { _, _, _ -> done.countDown(); true }
            p.prepare()
            if (mine == generation) p.start() else done.countDown()
            done.await(30, java.util.concurrent.TimeUnit.SECONDS)
        }
        runCatching { p.release() }
        player = null
    }

    private fun androidTts(text: String, mine: Int) {
        val t = tts ?: return
        val done = java.util.concurrent.CountDownLatch(1)
        t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String?) {}
            override fun onDone(id: String?) { done.countDown() }
            @Deprecated("") override fun onError(id: String?) { done.countDown() }
        })
        if (mine != generation) return
        t.speak(text, TextToSpeech.QUEUE_FLUSH, null, "mutter-${System.nanoTime()}")
        done.await(20, java.util.concurrent.TimeUnit.SECONDS)
    }

    /** Tells Mutter (the bubble) whether the agent is talking. Both are signed with one key; the broadcast is permission-protected. */
    private fun setSpeaking(now: Boolean) {
        if (speaking == now) return
        speaking = now
        for (pkg in listOf("com.rewine.mutter", "com.anonymous.mobile")) {
            context.sendBroadcast(Intent("com.rewine.mutter.AGENT_SPEAKING").setPackage(pkg).putExtra("speaking", now),
                "com.rewine.mutter.permission.RUN_AGENT")
        }
    }
}
