package com.rewine.mutter.agent

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Setup screen: turn on the accessibility service, and run a typed command (for testing
 * without the Mutter app). Also takes a command from an intent extra, for adb:
 *   adb shell am start -n com.rewine.mutter.agent/.MainActivity --es command "turn on dark theme" --es baseUrl http://10.0.2.2:4321
 */
class MainActivity : Activity() {
    private lateinit var state: TextView
    private lateinit var command: EditText
    private lateinit var server: EditText
    /** The button at the top: starts the session (the agent listens until stopped), or stops it. */
    private val talk by lazy {
        Button(this).apply {
            textSize = 18f
            setOnClickListener { if (TalkService.running) TalkService.stop(this@MainActivity) else startSession(); postDelayed({ showTalk() }, 400) }
        }
    }

    private fun showTalk() {
        talk.text = if (TalkService.running) "Stop agent" else "Start agent"
        talk.background = android.graphics.drawable.GradientDrawable().apply {
            setColor(if (TalkService.running) 0xFF3A3A3C.toInt() else 0xFF0A84FF.toInt()); cornerRadius = 18 * resources.displayMetrics.density
        }
        talk.setTextColor(android.graphics.Color.WHITE)
    }

    /**
     * Starts the session: needs the microphone, the accessibility switch (the agent's hands) and a login.
     * With the switch off, its page opens; turning it on brings the user back here and the session starts.
     */
    private fun startSession() {
        if (checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(android.Manifest.permission.RECORD_AUDIO, android.Manifest.permission.POST_NOTIFICATIONS), 1)
            return
        }
        if (Store.token(this).isNullOrBlank()) {
            state.text = TalkService.SIGN_IN_NEEDED
            return
        }
        if (AgentService.instance == null) {
            Store.setStartPending(this)
            state.text = "Turn on Mutter Agent here; the session starts as soon as it's on."
            val details = Intent("android.settings.ACCESSIBILITY_DETAILS_SETTINGS")
                .putExtra(Intent.EXTRA_COMPONENT_NAME, android.content.ComponentName(this, AgentService::class.java).flattenToString())
            if (runCatching { startActivity(details) }.isFailure) startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            return
        }
        TalkService.start(this)
        state.text = "On. Say what to do; stop it here or with the Stop on the cloud at the top."
        moveTaskToBack(true) // back to what the user was doing
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, results)
        if (requestCode == 1 && checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == android.content.pm.PackageManager.PERMISSION_GRANTED) startSession()
        talk.postDelayed({ showTalk() }, 400)
    }

    private val update by lazy {
        Button(this).apply {
            text = "Update Mutter Agent"
            visibility = android.view.View.GONE
            setOnClickListener { Store.updateUrl(this@MainActivity)?.let { startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(it))) } }
        }
    }

    private fun showUpdate() {
        update.visibility = if (Store.updateUrl(this) != null) android.view.View.VISIBLE else android.view.View.GONE
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = (20 * resources.displayMetrics.density).toInt()
        state = TextView(this).apply { textSize = 16f }
        command = EditText(this).apply { hint = "What should the agent do?" }
        server = EditText(this).apply { hint = "Agent server"; setText(Store.serverUrl(this@MainActivity)) }
        actionBar?.hide() // the screen has its own title; the system bar would cover the Start button (edge to edge)
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setOnApplyWindowInsetsListener { v, insets ->
                val bars = insets.getInsets(android.view.WindowInsets.Type.systemBars())
                v.setPadding(pad, bars.top + pad, pad, bars.bottom + pad); insets
            }
            addView(TextView(this@MainActivity).apply { text = "Mutter Agent"; textSize = 24f })
            addView(talk, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, (56 * resources.displayMetrics.density).toInt())
                .apply { topMargin = pad; bottomMargin = pad / 2 })
            addView(state)
            addView(Button(this@MainActivity).apply {
                text = "Open accessibility settings"
                setOnClickListener { startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) }
            })
            addView(command)
            addView(server)
            addView(Button(this@MainActivity).apply { text = "Run"; setOnClickListener { start(command.text.toString(), server.text.toString()) } })
            addView(update)
        })
        // Ask the server whether a newer agent exists; the button installs it over this one (permissions stay).
        Thread { Store.fetchConfig(this); runOnUiThread { showUpdate() } }.start()
        // Contacts let the agent open the right chat directly when you ask it to message someone.
        if (checkSelfPermission(android.Manifest.permission.READ_CONTACTS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(android.Manifest.permission.READ_CONTACTS), 2)
        }
        if (savedInstanceState == null) handle(intent) // a recreated screen (e.g. after a theme change) must not rerun the old command
    }

    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); handle(intent) }

    override fun onResume() {
        super.onResume()
        showUpdate()
        showTalk()
        state.text = when {
            TalkService.running -> "On: listening. Say what to do; stop it here or with the Stop on the cloud at the top."
            AgentService.instance != null -> "Ready. Tap Start: the agent listens until you stop it."
            else -> "Tap Start. You'll be asked to turn on Mutter Agent in Accessibility settings."
        }
    }

    private fun handle(intent: Intent?) {
        // Mutter's Start button (mutteragent://start), or the accessibility switch just came on after Start.
        if (intent?.data?.scheme == "mutteragent" || intent?.getBooleanExtra("startSession", false) == true) {
            intent.data = null; intent.removeExtra("startSession")
            if (!TalkService.running) talk.post { startSession(); showTalk() }
            return
        }
        // Test hook (adb --es speak "..."): plays a sentence into the agent word by word, as speech would arrive.
        intent?.getStringExtra("speak")?.let { sentence ->
            intent.removeExtra("speak")
            intent.getStringExtra("token")?.let { Store.setToken(this, it) }
            intent.getStringExtra("baseUrl")?.let { Store.setServerUrl(this, it) }
            val service = AgentService.instance ?: return
            moveTaskToBack(true)
            Thread {
                Thread.sleep(600)
                val words = sentence.split(" ")
                for (n in 1..words.size) { service.partial(words.take(n).joinToString(" ")); Thread.sleep(350) }
                Thread.sleep(500)
                service.submit(sentence, "voice")
            }.start()
            finish()
            return
        }
        val cmd = intent?.getStringExtra("command") ?: return
        val url = intent.getStringExtra("baseUrl") ?: server.text.toString()
        intent.getStringExtra("token")?.let { Store.setToken(this, it) } // for testing over adb
        intent.removeExtra("command") // each command runs once
        start(cmd, url)
    }

    /** Steps out of the way (back to the app the user was in), then the agent starts. */
    private fun start(cmd: String, baseUrl: String) {
        val service = AgentService.instance
        if (cmd.isBlank()) return
        if (service == null) { state.text = "The agent service is off: turn it on first."; return }
        Store.setServerUrl(this, baseUrl)
        service.submit(cmd.trim(), "app")
        moveTaskToBack(true)
        finish() // the next command then always arrives in a fresh screen
    }
}
