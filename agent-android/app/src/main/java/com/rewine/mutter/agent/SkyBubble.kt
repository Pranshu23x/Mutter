package com.rewine.mutter.agent

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.CornerPathEffect
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.Shader
import android.graphics.drawable.GradientDrawable
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import android.widget.LinearLayout
import android.widget.TextView

/**
 * The agent's status at the top centre of the screen, drawn like Skydive's: a soft sky-blue cloud with the
 * agent's arrow inside, and under it a small dark pill that says what is happening ("Listening", "Tapping
 * “Send”") with a round stop button. The cloud breathes while listening and turns slowly while working.
 */
class SkyBubble(private val context: Context, private val onStop: () -> Unit) {
    enum class Mood { Listening, Working, Still }

    private val wm = context.getSystemService(WindowManager::class.java)
    private val density = context.resources.displayMetrics.density
    private fun dp(v: Float) = v * density

    private var root: LinearLayout? = null
    private var cloud: Cloud? = null
    private var text: TextView? = null
    private var spin: ValueAnimator? = null
    var mood = Mood.Still
        private set

    val isShowing get() = root != null

    /** Six soft lobes around a centre, sky blue with a white rim, and the agent's arrow inside. */
    private inner class Cloud : View(context) {
        var turn = 0f   // degrees
        var breath = 0f // 0..1
        private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xEEFFFFFF.toInt() }
        private val shade = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0x33000000 }
        private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
        private val arrow = Paint(Paint.ANTI_ALIAS_FLAG).apply { pathEffect = CornerPathEffect(dp(2.5f)) }

        private fun lobes(c: Canvas, cx: Float, cy: Float, r: Float, paint: Paint) {
            val lobe = r * 0.5f
            for (k in 0 until 6) {
                val a = Math.toRadians((k * 60 + turn).toDouble())
                c.drawCircle(cx + (r - lobe) * Math.cos(a).toFloat(), cy + (r - lobe) * Math.sin(a).toFloat(), lobe, paint)
            }
            c.drawCircle(cx, cy, r * 0.62f, paint)
        }

        override fun onDraw(c: Canvas) {
            val cx = width / 2f; val cy = height / 2f
            val r = width / 2f * (0.86f + 0.06f * breath)
            lobes(c, cx, cy + dp(1.2f), r + dp(1f), shade)
            lobes(c, cx, cy, r + dp(1.5f), rim)
            fill.shader = RadialGradient(cx, cy, r, intArrayOf(0xFFEAF8FF.toInt(), 0xFF9AD8FA.toInt(), 0xFF5FB2EC.toInt()),
                floatArrayOf(0f, 0.55f, 1f), Shader.TileMode.CLAMP)
            lobes(c, cx, cy, r, fill)
            // The arrow, pointing up-left, centred in the cloud.
            val s = r * 0.055f
            val ox = cx - 7f * s; val oy = cy - 7f * s
            val glyph = Path().apply {
                moveTo(ox, oy); lineTo(ox + 15f * s, oy + 5.5f * s); lineTo(ox + 8f * s, oy + 8f * s); lineTo(ox + 5.5f * s, oy + 15f * s); close()
            }
            arrow.shader = LinearGradient(ox, oy, ox + 12f * s, oy + 12f * s, Cursor.NAVY, Cursor.TEAL, Shader.TileMode.CLAMP)
            c.drawPath(glyph, arrow)
        }
    }

    private fun create(): Boolean {
        val c = Cloud()
        val label = TextView(context).apply {
            setTextColor(Color.WHITE); textSize = 13f; typeface = android.graphics.Typeface.DEFAULT_BOLD
            maxLines = 2; ellipsize = TextUtils.TruncateAt.END
            maxWidth = (context.resources.displayMetrics.widthPixels - dp(110f)).toInt()
        }
        // The round stop button: a white disc with a dark core.
        val stop = object : View(context) {
            private val disc = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE }
            private val core = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Cursor.NAVY }
            override fun onDraw(canvas: Canvas) {
                val r = width / 2f
                canvas.drawCircle(r, r, r, disc)
                canvas.drawRoundRect(r - dp(4f), r - dp(4f), r + dp(4f), r + dp(4f), dp(1.5f), dp(1.5f), core)
            }
        }.apply { setOnClickListener { onStop() }; contentDescription = "Stop" }
        val pill = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14f).toInt(), dp(7f).toInt(), dp(7f).toInt(), dp(7f).toInt())
            background = GradientDrawable().apply { setColor(0xF01B1D22.toInt()); cornerRadius = dp(18f); setStroke(dp(1f).toInt(), 0x33FFFFFF) }
            addView(label)
            addView(stop, LinearLayout.LayoutParams(dp(24f).toInt(), dp(24f).toInt()).apply { marginStart = dp(10f).toInt() })
        }
        val column = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            addView(c, LinearLayout.LayoutParams(dp(46f).toInt(), dp(46f).toInt()))
            addView(pill, LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
                .apply { topMargin = -dp(5f).toInt() })
        }
        val lp = WindowManager.LayoutParams(WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE, PixelFormat.TRANSLUCENT)
            .apply { gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL; y = dp(6f).toInt() }
        // A window the system refuses (service being rebound) must not crash the agent.
        if (runCatching { wm.addView(column, lp) }.isFailure) return false
        root = column; cloud = c; text = label
        column.alpha = 0f; column.translationY = -dp(16f)
        column.animate().alpha(1f).translationY(0f).setDuration(220).start()
        spin = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 3000; repeatCount = ValueAnimator.INFINITE; interpolator = LinearInterpolator()
            addUpdateListener {
                val f = it.animatedValue as Float
                val cl = cloud ?: return@addUpdateListener
                when (mood) {
                    Mood.Listening -> { cl.breath = (0.5f - 0.5f * Math.cos(f * 2 * Math.PI).toFloat()) }
                    Mood.Working -> { cl.turn = (cl.turn + 1.2f) % 360f; cl.breath = 0.3f }
                    Mood.Still -> cl.breath = 0f
                }
                cl.invalidate()
            }
            start()
        }
        return true
    }

    /** Shows (or updates) the bubble with this text. */
    fun show(message: String, mood: Mood) {
        if (root == null && !create()) return
        this.mood = mood
        say(message)
    }

    /** Changes only the pill's text, when the bubble is up. */
    fun say(message: String) {
        val label = text ?: return
        if (label.text.toString() == message) return
        label.text = message
    }

    fun setVisible(visible: Boolean) { root?.visibility = if (visible) View.VISIBLE else View.GONE }

    fun hide() {
        spin?.cancel(); spin = null
        root?.let { runCatching { wm.removeView(it) } }
        root = null; cloud = null; text = null
    }
}
